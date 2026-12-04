import { afterEach, expect, it, vi } from 'vitest';
import { env, resetEnvCache } from '../../lib/env';

afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

it('loads the example environment for dev auth with the OIDC issuer left blank', () => {
  vi.stubEnv('AUTH_MODE', 'dev');
  vi.stubEnv('OIDC_ISSUER', '');
  resetEnvCache();
  expect(env()).toMatchObject({ AUTH_MODE: 'dev', OIDC_ISSUER: undefined });
});
