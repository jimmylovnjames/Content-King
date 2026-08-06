import { log } from './log';
import { isMock, type Env } from './types';

/**
 * Push notifications via ntfy.sh (or self-hosted ntfy).
 * NTFY_TOPIC secret holds the topic name; without it we log and move on —
 * notifications are best-effort and must never break the pipeline.
 */
export async function ntfy(env: Env, title: string, message: string, priority: 'default' | 'high' = 'default'): Promise<void> {
  if (isMock(env) || !env.NTFY_TOPIC) {
    log({ lvl: 'info', stage: 'ntfy', entity_id: title, mock: true, message });
    return;
  }
  try {
    await fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
      method: 'POST',
      headers: { Title: title, Priority: priority },
      body: message,
    });
  } catch (e) {
    log({ lvl: 'warn', stage: 'ntfy', err: String(e) });
  }
}
