#!/usr/bin/env node
/**
 * Local Jimmy LLM sidecar.
 * 1) Pulls open comments + voice samples from ce-studio
 * 2) Builds a prompt from corpus/jimmy.md + campaign brief + samples
 * 3) Calls Ollama (default jimmy or qwen2.5:0.5b)
 * 4) Pushes suggested replies back for the studio copy inbox
 *
 * Usage:
 *   STUDIO_URL=https://ce-studio....workers.dev STUDIO_TOKEN=... npm run llm:sync
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_URL = (process.env.STUDIO_URL || '').replace(/\/$/, '');
const STUDIO_TOKEN = process.env.STUDIO_TOKEN || process.env.REVIEW_TOKEN || '';
const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const MODEL = process.env.JIMMY_MODEL || 'jimmy';

if (!STUDIO_URL) {
  console.error('Set STUDIO_URL to your ce-studio worker URL');
  process.exit(1);
}

const headers = {
  'content-type': 'application/json',
  ...(STUDIO_TOKEN ? { 'x-studio-token': STUDIO_TOKEN } : {}),
};

function loadCorpus() {
  const p = resolve(__dirname, 'corpus/jimmy.md');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

async function ollama(prompt) {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, prompt, stream: false, options: { temperature: 0.7, num_predict: 120 } }),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Ollama ${res.status}: ${t.slice(0, 300)}\nTip: ollama create jimmy -f local/Modelfile`);
  }
  const data = await res.json();
  return String(data.response || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .slice(0, 250);
}

const pull = await fetch(`${STUDIO_URL}/api/sync/pull`, { headers });
if (!pull.ok) throw new Error(`studio pull ${pull.status}: ${await pull.text()}`);
const pack = await pull.json();
const comments = pack.comments || [];
console.log(`pulled ${comments.length} open comments`);

const corpus = loadCorpus();
const samples = (pack.voice_samples || [])
  .slice(0, 8)
  .map((s) => `POST: ${s.hook}\n${s.body?.slice(0, 180) || ''}\nREPLY: ${s.reply_text || '(none yet)'}`)
  .join('\n---\n');
const brief = pack.campaign?.brief || '';

const suggestions = [];
for (const c of comments) {
  if (c.classification === 'own') continue;
  const prompt = `CORPUS:\n${corpus.slice(0, 3500)}\n\nCAMPAIGN BRIEF:\n${brief}\n\nVOICE SAMPLES:\n${samples}\n\nPost hook: ${c.post_hook}\nComment (@${c.author_handle}, ${c.classification}): ${c.text}\n\nWrite Jimmy's reply:`;
  process.stdout.write(`→ ${c.author_handle} (${c.classification})... `);
  try {
    const text = await ollama(prompt);
    console.log(text.slice(0, 80));
    suggestions.push({ commentId: c.comment_id, text, model: MODEL });
  } catch (e) {
    console.error(String(e));
  }
}

if (!suggestions.length) {
  console.log('nothing to push');
  process.exit(0);
}

const push = await fetch(`${STUDIO_URL}/api/sync/push`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ suggestions }),
});
if (!push.ok) throw new Error(`studio push ${push.status}: ${await push.text()}`);
console.log('pushed', await push.json());
