import { describe, expect, it, afterEach } from 'vitest';
import { isOriginAllowed } from '../../lib/mcp/http';
import { resetEnvCache } from '../../lib/env';

describe('Origin validation', () => {
  afterEach(() => { (process.env as any).NODE_ENV = 'test'; resetEnvCache(); });

  it('allows requests with no Origin (server-to-server)', () => expect(isOriginAllowed(null)).toBe(true));
  it('allows ChatGPT origins', () => {
    expect(isOriginAllowed('https://chatgpt.com')).toBe(true);
    expect(isOriginAllowed('https://chat.openai.com')).toBe(true);
  });
  it('allows its own origin', () => expect(isOriginAllowed('http://localhost:3000')).toBe(true));
  it('rejects untrusted origins', () => {
    expect(isOriginAllowed('https://evil.example')).toBe(false);
    expect(isOriginAllowed('https://chatgpt.com.evil.example')).toBe(false);
    expect(isOriginAllowed('null')).toBe(false);
  });
  it('allows other localhost ports only outside production', () => {
    expect(isOriginAllowed('http://localhost:6274')).toBe(true);
    (process.env as any).NODE_ENV = 'production';
    process.env.ALLOW_DEV_AUTH_IN_PRODUCTION = '1';
    resetEnvCache();
    expect(isOriginAllowed('http://localhost:6274')).toBe(false);
    delete process.env.ALLOW_DEV_AUTH_IN_PRODUCTION;
  });
});
