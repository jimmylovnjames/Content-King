import { sha256Hex } from '../../../shared/util';
import { isMock, type Env } from '../../../shared/types';

/** Studio write APIs + local LLM sync. In MOCK with no token, allow (local dry-run). */
export async function studioOk(env: Env, given: string | null): Promise<boolean> {
  const secret = env.STUDIO_TOKEN || env.REVIEW_TOKEN;
  if (!secret) return isMock(env);
  if (!given) return false;
  return (await sha256Hex(given)) === (await sha256Hex(secret));
}

export function tokenFrom(req: Request, url: URL): string | null {
  return url.searchParams.get('token') || req.headers.get('x-studio-token') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || null;
}
