import { facebookAdapter } from './facebook';
import { mockAdapter } from './mock';
import { tiktokAdapter } from './tiktok';
import { isMock, type Env, type Platform } from '../types';
import type { PlatformAdapter } from './adapter';

export type { PlatformAdapter, PublishResult, RawEngager } from './adapter';
export { caption } from './adapter';

export function getAdapter(env: Env, platform: Platform): PlatformAdapter {
  if (isMock(env)) return mockAdapter(platform);
  switch (platform) {
    case 'facebook':
      return facebookAdapter;
    case 'tiktok':
      return tiktokAdapter;
    default: {
      const exhaustive: never = platform;
      throw new Error(`unknown platform ${String(exhaustive)}`);
    }
  }
}
