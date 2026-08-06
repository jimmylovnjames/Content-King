/**
 * Structured JSON logging: one line per event.
 * Shape: { lvl, stage, entity_id, ms, err, ...extra }
 */
export type Lvl = 'debug' | 'info' | 'warn' | 'error';

export interface LogEvent {
  lvl: Lvl;
  stage: string;
  entity_id?: string;
  ms?: number;
  err?: string;
  [k: string]: unknown;
}

export function log(ev: LogEvent): void {
  const line = JSON.stringify({ ts: Date.now(), ...ev });
  if (ev.lvl === 'error') console.error(line);
  else if (ev.lvl === 'warn') console.warn(line);
  else console.log(line);
}

/** Times an operation and logs one structured line on completion/failure. */
export async function timed<T>(stage: string, entityId: string | undefined, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    const out = await fn();
    log({ lvl: 'info', stage, entity_id: entityId, ms: Date.now() - start });
    return out;
  } catch (e) {
    log({ lvl: 'error', stage, entity_id: entityId, ms: Date.now() - start, err: String(e) });
    throw e;
  }
}

export function healthResponse(version: string | undefined): Response {
  return Response.json({ ok: true, version: version ?? 'dev', ts: Date.now() });
}
