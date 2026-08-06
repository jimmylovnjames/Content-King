import type { CommentClassification } from '../../../shared/types';

/**
 * Cheap deterministic comment triage. Anything spammy, hostile or self-authored
 * is skipped — we never engage with bait. LLM only writes the reply text for
 * comments that pass this gate, so classification costs nothing.
 */

const SPAM_RE =
  /(free followers|check my (profile|page|bio)|dm me|whats ?app|telegram|crypto|forex|binary options|earn \$|https?:\/\/|www\.)/i;
const HOSTILE_RE = /(scam|fraud|idiot|stupid|trash|garbage|hate (this|you)|worst)/i;
const QUESTION_RE = /\?|^(how|what|why|when|where|which|does|can|could|do|is|are|will|would)\b/i;

export function classifyComment(text: string, isOwn: boolean): CommentClassification {
  if (isOwn) return 'skip';
  const t = text.trim();
  if (t.length < 2) return 'skip';
  if (SPAM_RE.test(t)) return 'skip';
  if (HOSTILE_RE.test(t)) return 'skip'; // never argue in public, never feed trolls
  if (QUESTION_RE.test(t)) return 'question';
  return 'appreciation';
}
