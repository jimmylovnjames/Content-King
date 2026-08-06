import sourcesConfig from '../../../config/sources.json';
import { getVelocityFloor } from '../../../shared/kvconfig';
import { log } from '../../../shared/log';
import { detId, normalizeTitle, sha256Hex } from '../../../shared/util';
import { isMock, type Env } from '../../../shared/types';

/**
 * scout: pull signals from configured sources, score by VELOCITY (delta in
 * mentions per hour, not raw volume), hash-dedupe on normalised title, store
 * to D1.signals and enqueue accepted signals to Q:ideate.
 */

export interface RawItem {
  source: string;
  url: string;
  title: string;
  raw: unknown;
}

interface SourceDef {
  type: string;
  name: string;
  url: string;
  limit?: number;
}

const STOPWORDS = new Set(
  'a an the is are was were be been of for and or to in on at by with from as it its this that these those how what why your you we our new just'.split(' ')
);

export function topicOf(title: string): string {
  const words = normalizeTitle(title)
    .split(' ')
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  return words.slice(0, 3).join(' ') || normalizeTitle(title).slice(0, 30);
}

// ---------- fetchers (official/public endpoints only) ----------

async function fetchHn(src: SourceDef): Promise<RawItem[]> {
  const ids = (await (await fetch(src.url)).json()) as number[];
  const top = ids.slice(0, src.limit ?? 15);
  const items = await Promise.all(
    top.map(async (id): Promise<RawItem | null> => {
      const it = (await (await fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)).json()) as {
        title?: string;
        url?: string;
      } | null;
      if (!it?.title) return null;
      return { source: src.name, url: it.url ?? `https://news.ycombinator.com/item?id=${id}`, title: it.title, raw: it };
    })
  );
  return items.filter((x): x is RawItem => x !== null);
}

async function fetchReddit(src: SourceDef): Promise<RawItem[]> {
  const res = await fetch(src.url, { headers: { 'user-agent': 'content-engine/0.1 (signal scout)' } });
  const data = (await res.json()) as { data?: { children?: { data: { title: string; permalink: string } }[] } };
  return (data.data?.children ?? []).map((c) => ({
    source: src.name,
    url: `https://www.reddit.com${c.data.permalink}`,
    title: c.data.title,
    raw: { title: c.data.title },
  }));
}

async function fetchRss(src: SourceDef): Promise<RawItem[]> {
  const xml = await (await fetch(src.url, { headers: { 'user-agent': 'content-engine/0.1' } })).text();
  const items: RawItem[] = [];
  // Minimal RSS parse (title + link inside <item>), fine for well-formed feeds.
  const itemRe = /<item[\s\S]*?<\/item>/g;
  const pick = (block: string, tag: string) => {
    const m = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`).exec(block);
    return m?.[1]?.trim() ?? '';
  };
  for (const block of xml.match(itemRe) ?? []) {
    const title = pick(block, 'title');
    if (!title) continue;
    items.push({ source: src.name, url: pick(block, 'link') || src.url, title, raw: { title } });
    if (items.length >= (src.limit ?? 20)) break;
  }
  return items;
}

function mockItems(now: number): RawItem[] {
  // Deterministic within a run; two items share a topic so velocity > 1 is exercised.
  return [
    { source: 'mock_feed', url: 'https://mock.local/a', title: 'AI captions are doubling short-form watch time', raw: { mock: true } },
    { source: 'mock_feed_2', url: 'https://mock.local/b', title: 'AI captions doubling watch time on short form video', raw: { mock: true } },
    { source: 'mock_feed', url: 'https://mock.local/c', title: `Small pages winning reach with native replies (${new Date(now).toISOString().slice(0, 13)})`, raw: { mock: true } },
  ];
}

async function collect(env: Env, now: number): Promise<RawItem[]> {
  if (isMock(env)) return mockItems(now);
  const defs = (sourcesConfig as { sources: SourceDef[] }).sources;
  const all: RawItem[] = [];
  for (const src of defs) {
    try {
      let items: RawItem[] = [];
      if (src.type === 'hn') items = await fetchHn(src);
      else if (src.type === 'reddit') items = await fetchReddit(src);
      else if (src.type === 'rss' || src.type === 'google_trends_csv') items = await fetchRss(src);
      else log({ lvl: 'warn', stage: 'scout', entity_id: src.name, err: `source type ${src.type} needs an API key or is unsupported; skipped` });
      all.push(...items);
      log({ lvl: 'info', stage: 'scout.fetch', entity_id: src.name, count: items.length });
    } catch (e) {
      log({ lvl: 'error', stage: 'scout.fetch', entity_id: src.name, err: String(e) });
    }
  }
  return all;
}

// ---------- velocity ----------

interface VelocityState {
  count: number;
  ts: number;
}

async function velocityFor(env: Env, topic: string, batchCount: number, now: number): Promise<number> {
  const key = `velocity:${await sha256Hex(topic)}`;
  const prev = (await env.CONFIG.get(key, 'json')) as VelocityState | null;
  let velocity: number;
  if (prev && now > prev.ts) {
    const hours = Math.max((now - prev.ts) / 3_600_000, 0.5);
    velocity = Math.max(0, batchCount - prev.count) / hours;
  } else {
    velocity = batchCount; // first observation: treat the batch count as the hourly delta
  }
  await env.CONFIG.put(key, JSON.stringify({ count: batchCount, ts: now } satisfies VelocityState), { expirationTtl: 86400 * 7 });
  return velocity;
}

export interface ScoutResult {
  fetched: number;
  accepted: number;
  deduped: number;
  belowFloor: number;
}

export async function runScout(env: Env, now = Date.now()): Promise<ScoutResult> {
  const items = await collect(env, now);
  const floor = await getVelocityFloor(env);

  // mentions per topic within this batch
  const counts = new Map<string, number>();
  for (const it of items) {
    const t = topicOf(it.title);
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const velocities = new Map<string, number>();
  for (const [topic, count] of counts) {
    velocities.set(topic, await velocityFor(env, topic, count, now));
  }

  let accepted = 0;
  let deduped = 0;
  let belowFloor = 0;
  for (const it of items) {
    const topic = topicOf(it.title);
    const velocity = velocities.get(topic) ?? 0;
    if (velocity < floor) {
      belowFloor++;
      log({ lvl: 'debug', stage: 'scout.floor', entity_id: it.title.slice(0, 60), velocity, floor });
      continue;
    }
    const hash = await sha256Hex(normalizeTitle(it.title));
    const id = await detId('s', hash);
    const res = await env.DB.prepare(
      'INSERT OR IGNORE INTO signals (id, source, url, title, raw, topic, velocity, first_seen, hash) VALUES (?,?,?,?,?,?,?,?,?)'
    )
      .bind(id, it.source, it.url, it.title, JSON.stringify(it.raw), topic, velocity, now, hash)
      .run();
    if (res.meta.changes > 0) {
      accepted++;
      await env.Q_IDEATE.send({ signalId: id });
      log({ lvl: 'info', stage: 'scout.accept', entity_id: id, topic, velocity });
    } else {
      deduped++;
    }
  }
  const out = { fetched: items.length, accepted, deduped, belowFloor };
  log({ lvl: 'info', stage: 'scout.done', ...out });
  return out;
}
