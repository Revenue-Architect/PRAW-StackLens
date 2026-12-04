// Prints a fresh TOKEN_ENCRYPTION_KEY and JWT_SIGNING_KEY for a .env file.
import { generateKeyPair, exportJWK } from 'jose';
import { randomBytes, randomUUID } from 'node:crypto';

const { privateKey } = await generateKeyPair('ES256', { extractable: true });
const jwk = { ...(await exportJWK(privateKey)), alg: 'ES256', kid: randomUUID() };
console.log(`TOKEN_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`);
console.log(`JWT_SIGNING_KEY='${JSON.stringify(jwk)}'`);
