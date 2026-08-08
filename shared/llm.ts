import { BRAND } from './brand';
import { addSpend } from './budget';
import { log } from './log';
import { seedFromString, seededRng } from './util';
import { isMock, type Env, type Platform } from './types';

/** Bump when the prompt changes so results are attributable. */
export const PROMPT_VER = 'v2-jimmyjames';

export interface ProductPitch {
  name: string;
  tagline: string;
  description: string;
  price: string;
  /** UTM-tagged landing link; empty string when the product has no URL. */
  link: string;
}

export interface VariantSpec {
  platform: Platform;
  topic: string;
  title: string;
  dimension: string;
  arm: string;
  lockedArms: Record<string, string>; // arms chosen for non-varied dimensions
  /** When set, this draft actively markets the product (Jimmy James mode). */
  product?: ProductPitch;
}

export interface GeneratedCopy {
  hook: string;
  body: string;
  cta: string;
  model: string;
}

// ASSUMPTION: gpt-4o-mini class pricing; adjust LLM_MODEL var + this constant together.
const COST_PER_CALL_USD = 0.002;

const CTA_TEXT: Record<string, Record<Platform, string>> = {
  comment_prompt: { facebook: 'What would you do? Tell me below.', tiktok: 'Drop your take in the comments.' },
  follow: { facebook: 'Follow Jimmy James for the next one.', tiktok: 'Follow Jimmy for part 2.' },
  share: { facebook: 'Share this with someone who needs it.', tiktok: 'Send this to a mate who needs it.' },
  save: { facebook: 'Save this post for later.', tiktok: 'Save this before it gets buried.' },
};

function mockCopy(spec: VariantSpec): GeneratedCopy {
  const rng = seededRng(seedFromString(`${spec.title}:${spec.dimension}:${spec.arm}:${spec.platform}`));
  const hookByStyle: Record<string, string> = {
    question: `What if ${spec.topic} changes everything this month?`,
    bold_claim: `${spec.topic} just made half the playbook obsolete.`,
    stat: `${Math.floor(rng() * 80 + 11)}% of people get ${spec.topic} completely wrong.`,
    story: `Last week ${spec.topic} cost someone I know a client.`,
  };
  const hookStyle = spec.dimension === 'hook_style' ? spec.arm : (spec.lockedArms['hook_style'] ?? 'question');
  const ctaArm = spec.dimension === 'cta' ? spec.arm : (spec.lockedArms['cta'] ?? 'comment_prompt');
  // Product pitch lives in the body so the hook/CTA experiment arms stay clean.
  const pitch = spec.product ? `\n\n${productPitchLine(spec.product)}` : '';
  return {
    hook: hookByStyle[hookStyle] ?? hookByStyle['question']!,
    body: `[MOCK ${BRAND.name} · ${spec.platform}] ${spec.title} — three things that actually matter: context, timing, execution. (${spec.dimension}=${spec.arm})${pitch}`,
    cta: CTA_TEXT[ctaArm]?.[spec.platform] ?? CTA_TEXT['comment_prompt']![spec.platform],
    model: 'mock',
  };
}

/** One natural plug: name, one-line pitch, price if set, then the UTM link. */
export function productPitchLine(p: ProductPitch): string {
  const price = p.price ? ` (${p.price})` : '';
  const link = p.link ? ` ${p.link}` : '';
  return `This is exactly what ${p.name}${price} is built for — ${p.tagline}${link}`;
}

// ---- automated engagement replies ----

export interface ReplySpec {
  platform: Platform;
  postHook: string;
  commentText: string;
  authorHandle: string;
  classification: 'question' | 'appreciation' | 'spam' | 'hostile';
  /**
   * Jimmy James mode: the product this post markets (or the flagship).
   * Only genuine questions ever get a product mention, by name and never with
   * a link — reply rules stay strict so comments don't turn into spam.
   */
  product?: { name: string; tagline: string };
}

const REPLY_COST_PER_CALL_USD = 0.001;

function mockReply(spec: ReplySpec): string {
  switch (spec.classification) {
    case 'question':
      if (spec.product) {
        return `Great question — short answer: yes. It's exactly the problem ${spec.product.name} was built to solve; all the details are on the page.`;
      }
      return `Great question — short answer: yes. We're putting together a follow-up on exactly this, keep an eye on the page.`;
    case 'appreciation':
      return `Appreciate that, ${spec.authorHandle}! More like this coming soon.`;
    case 'hostile':
      return `Fair to be skeptical — happy to hear what didn't land for you.`;
    case 'spam':
      return `Thanks for stopping by.`;
    default: {
      const exhaustive: never = spec.classification;
      throw new Error(`unknown classification ${String(exhaustive)}`);
    }
  }
}

/**
 * Generate a public reply to a comment on OUR OWN post. Brand-safe rules are
 * enforced in the prompt: no links, no arguments, no promises, no DMs-first,
 * no medical/financial/legal advice, <= 250 chars.
 */
export async function generateReply(env: Env, spec: ReplySpec): Promise<{ text: string; model: string }> {
  if (isMock(env)) return { text: mockReply(spec), model: 'mock' };
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY missing and MOCK!=1');

  const model = env.LLM_MODEL ?? 'gpt-4o-mini';
  const sys = `You reply to comments on ${BRAND.name}'s own ${spec.platform} post, as Jimmy. Return strict JSON: {"text": string}.
Voice: ${BRAND.voice[spec.platform]}
Rules (hard):
- <= 250 characters, warm and specific, match the commenter's energy.
- Questions: answer honestly in one or two sentences; if we genuinely can't answer, say we'll cover it in a future post.
- Hostile comments: stay calm and generous, acknowledge the criticism, never get defensive.
- Spam comments: one short neutral acknowledgement, give the spam no oxygen.
- Never include links, hashtags, or emojis. Never argue, never make promises or claims we can't back.
- No medical, financial or legal advice. Never ask users to DM us and never mention DMing them.
- Do not repeat the commenter's words back verbatim.${
    spec.product
      ? `\n- If (and only if) the comment is a genuine question the product answers, you may mention "${spec.product.name}" (${spec.product.tagline}) by name once, naturally. Never pushy, never a link, never on appreciation/spam/hostile comments.`
      : ''
  }`;
  const user = `Post hook: ${spec.postHook}\nComment by @${spec.authorHandle} (${spec.classification}): ${spec.commentText}`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: user },
      ],
    }),
  });
  await addSpend(env, REPLY_COST_PER_CALL_USD, 'llm_reply');
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`llm reply http ${res.status}: ${errBody.slice(0, 300)}`);
  }
  const data = (await res.json()) as { choices: { message: { content: string } }[] };
  let text = '';
  try {
    text = (JSON.parse(data.choices[0]?.message.content ?? '{}') as { text?: string }).text ?? '';
  } catch {
    text = (data.choices[0]?.message.content ?? '').slice(0, 250);
  }
  return { text: text.slice(0, 250), model };
}

/**
 * Generate hook/body/cta for one variant. MOCK=1 returns deterministic copy
 * with zero external calls; real mode uses the OpenAI-compatible chat API.
 */
export async function generateCopy(env: Env, spec: VariantSpec): Promise<GeneratedCopy> {
  if (isMock(env)) return mockCopy(spec);
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY missing and MOCK!=1');

  const model = env.LLM_MODEL ?? 'gpt-4o-mini';
  const sys = `You write high-performing organic social content for ${BRAND.name}. ${BRAND.voice[spec.platform]}
Brand tagline: ${BRAND.tagline}
Return strict JSON: {"hook": string, "body": string, "cta": string}.
The variant must express ${spec.dimension}=${spec.arm}. Locked choices: ${JSON.stringify(spec.lockedArms)}.
Rules: hook <= 8 words or 3 spoken seconds; body must earn the hook (deliver the promise, no bait); platform-native, never generic cross-post copy.${
    spec.product
      ? `\nThis post also markets Jimmy's product "${spec.product.name}"${spec.product.price ? ` (${spec.product.price})` : ''}: ${spec.product.tagline}. ${spec.product.description}
Weave the product into the body as the natural payoff of the post — value first, pitch second, never an ad read. Include this exact link once at the end of the body: ${spec.product.link}`
      : ''
  }`;
  const user = `Topic: ${spec.topic}\nSource signal: ${spec.title}\nCTA style: ${spec.dimension === 'cta' ? spec.arm : spec.lockedArms['cta']}`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: user },
      ],
    }),
  });
  await addSpend(env, COST_PER_CALL_USD, 'llm');
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`llm http ${res.status}: ${errBody.slice(0, 300)}`);
  }
  const data = (await res.json()) as { choices: { message: { content: string } }[] };
  const content = data.choices[0]?.message.content ?? '{}';
  let parsed: { hook?: string; body?: string; cta?: string };
  try {
    parsed = JSON.parse(content);
  } catch {
    log({ lvl: 'warn', stage: 'forge.llm', err: 'non-json response, using raw text' });
    parsed = { hook: content.slice(0, 60), body: content, cta: '' };
  }
  return {
    hook: parsed.hook ?? '',
    body: parsed.body ?? '',
    cta: parsed.cta ?? '',
    model,
  };
}
