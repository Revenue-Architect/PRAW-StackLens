import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isValidChallenge, verifyPkceS256 } from '../../lib/auth/pkce';

const b64url = (b: Buffer) => b.toString('base64url');
const pair = () => { const v = b64url(randomBytes(32)); return { v, c: b64url(createHash('sha256').update(v).digest()) }; };

describe('PKCE S256', () => {
  it('accepts the matching verifier', () => { const { v, c } = pair(); expect(verifyPkceS256(v, c)).toBe(true); });
  it('rejects a different verifier', () => { const a = pair(); const b = pair(); expect(verifyPkceS256(b.v, a.c)).toBe(false); });
  it('rejects a plain challenge (verifier sent as challenge)', () => { const { v } = pair(); expect(verifyPkceS256(v, v)).toBe(false); });
  it('rejects missing or too-short verifiers', () => {
    const { c } = pair();
    expect(verifyPkceS256(null, c)).toBe(false);
    expect(verifyPkceS256('short', c)).toBe(false);
  });
  it('validates challenge format', () => {
    expect(isValidChallenge(pair().c)).toBe(true);
    expect(isValidChallenge('not a challenge!')).toBe(false);
    expect(isValidChallenge('')).toBe(false);
  });
});
