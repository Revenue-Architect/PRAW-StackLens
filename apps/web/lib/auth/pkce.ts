import { createHash } from 'node:crypto';
import { safeEqual } from '../db/crypto';

const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/;

export const isValidChallenge = (c: string | null | undefined): c is string => !!c && CHALLENGE_RE.test(c);

/** RFC 7636 S256 check. Plain is not supported (OAuth 2.1). */
export function verifyPkceS256(verifier: string | null | undefined, challenge: string): boolean {
  if (!verifier || !VERIFIER_RE.test(verifier)) return false;
  const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return safeEqual(computed, challenge);
}
