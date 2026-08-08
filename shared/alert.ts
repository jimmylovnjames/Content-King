import { log } from './log';
import { ntfy } from './ntfy';
import { isMock, type Env } from './types';

/**
 * Multi-channel alerting. Every alert always goes to ntfy (best-effort, as
 * before) AND, when `ALERT_WEBHOOK_URL` is configured, to a Slack / Discord /
 * generic JSON webhook with a channel-appropriate payload. Alerts are strictly
 * best-effort: a webhook failure is logged and never breaks the pipeline, and
 * MOCK mode sends nothing (logs only) so tests stay hermetic.
 */

export type Priority = 'default' | 'high';

export interface AlertOptions {
  priority?: Priority;
  /** Structured key/value context rendered into the webhook payload. */
  fields?: Record<string, string | number>;
}

export type Channel = 'slack' | 'discord' | 'generic';

export function channelFor(url: string): Channel {
  if (/hooks\.slack\.com/i.test(url)) return 'slack';
  if (/discord(app)?\.com\/api\/webhooks/i.test(url)) return 'discord';
  return 'generic';
}

function fieldLines(fields?: Record<string, string | number>): string {
  if (!fields) return '';
  return Object.entries(fields)
    .map(([k, v]) => `• *${k}*: ${v}`)
    .join('\n');
}

export function payloadFor(channel: Channel, title: string, message: string, opts: AlertOptions = {}): unknown {
  const body = [message, fieldLines(opts.fields)].filter(Boolean).join('\n');
  switch (channel) {
    case 'slack':
      return { text: `*${title}*\n${body}` };
    case 'discord':
      return { content: `**${title}**\n${body}`.slice(0, 1900) };
    case 'generic':
      return { title, message, priority: opts.priority ?? 'default', fields: opts.fields ?? {}, ts: Date.now() };
    default: {
      const exhaustive: never = channel;
      throw new Error(`unknown channel ${String(exhaustive)}`);
    }
  }
}

export async function alert(env: Env, title: string, message: string, opts: AlertOptions = {}): Promise<void> {
  const priority = opts.priority ?? 'default';
  // Channel 1: ntfy (handles its own MOCK / missing-topic short-circuit + logging).
  await ntfy(env, title, message, priority);

  // Channel 2: webhook (Slack / Discord / generic).
  const url = env.ALERT_WEBHOOK_URL;
  if (isMock(env) || !url) {
    if (url) log({ lvl: 'info', stage: 'alert', entity_id: title, mock: true, message });
    return;
  }
  try {
    const channel = channelFor(url);
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payloadFor(channel, title, message, opts)),
    });
    log({ lvl: 'info', stage: 'alert', entity_id: title, channel });
  } catch (e) {
    log({ lvl: 'warn', stage: 'alert', entity_id: title, err: String(e) });
  }
}
