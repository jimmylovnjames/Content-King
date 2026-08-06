import type { CommentClassification } from '../../../shared/types';

/**
 * Cheap deterministic comment triage. Labels are always recorded; whether
 * spam/hostile comments get replies is a KV toggle (cfg:reply_filter,
 * default off = reply to everything). Our own comments are always 'own' —
 * replying to ourselves would loop forever, so that skip is structural.
 */

const SPAM_RE =
  /(free followers|check my (profile|page|bio)|dm me|whats ?app|telegram|crypto|forex|binary options|earn \$|https?:\/\/|www\.)/i;
const HOSTILE_RE = /(scam|fraud|idiot|stupid|trash|garbage|hate (this|you)|worst)/i;
const QUESTION_RE = /\?|^(how|what|why|when|where|which|does|can|could|do|is|are|will|would)\b/i;

export function classifyComment(text: string, isOwn: boolean): CommentClassification {
  if (isOwn) return 'own';
  const t = text.trim();
  if (t.length < 2) return 'spam';
  if (SPAM_RE.test(t)) return 'spam';
  if (HOSTILE_RE.test(t)) return 'hostile';
  if (QUESTION_RE.test(t)) return 'question';
  return 'appreciation';
}
