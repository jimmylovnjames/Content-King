import { sha256Hex } from './util';
import { isMock, type Env } from './types';

/**
 * Review-token check shared by the dispatch and engage review endpoints.
 * Compares digests rather than raw strings (constant-time after hashing).
 * With no token configured, access is only allowed in MOCK mode.
 */
export async function reviewTokenOk(env: Env, given: string | null): Promise<boolean> {
  if (!env.REVIEW_TOKEN) return isMock(env);
  if (!given) return false;
  return (await sha256Hex(given)) === (await sha256Hex(env.REVIEW_TOKEN));
}
