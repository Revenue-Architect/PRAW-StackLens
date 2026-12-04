import { importJWK, exportJWK, type JWK, type CryptoKey } from 'jose';
import { env } from '../env';

type KeySet = { privateKey: CryptoKey; publicKey: CryptoKey; publicJwk: JWK; kid: string };
let cached: Promise<KeySet> | undefined;
let cachedFor: string | undefined;

export function signingKeys(): Promise<KeySet> {
  const raw = env().JWT_SIGNING_KEY;
  if (!cached || cachedFor !== raw) {
    cachedFor = raw;
    cached = (async () => {
      const jwk = JSON.parse(raw) as JWK;
      if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d) throw new Error('JWT_SIGNING_KEY must be a private EC P-256 JWK');
      const kid = jwk.kid ?? 'stacklens-1';
      const privateKey = (await importJWK({ ...jwk, alg: 'ES256' }, 'ES256', { extractable: true })) as CryptoKey;
      const { d: _d, ...pub } = jwk;
      void _d;
      const publicKey = (await importJWK({ ...pub, alg: 'ES256' }, 'ES256')) as CryptoKey;
      const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
      return { privateKey, publicKey, publicJwk, kid };
    })();
  }
  return cached;
}
