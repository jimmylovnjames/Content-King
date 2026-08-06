import type { Env as AppEnv } from '../shared/types';

declare global {
  namespace Cloudflare {
    // `env` from cloudflare:test is typed as Cloudflare.Env — merge our bindings in.
    interface Env extends AppEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

export {};
