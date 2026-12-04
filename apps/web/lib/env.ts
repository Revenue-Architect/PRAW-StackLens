// Central, validated environment access. Fails fast on misconfiguration.
import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  // Public origin of this deployment, e.g. https://api.example.com (no trailing slash).
  PUBLIC_BASE_URL: z.string().url().transform((u) => u.replace(/\/$/, '')),
  // 32-byte key, base64. Encrypts third-party OAuth tokens at rest (AES-256-GCM).
  TOKEN_ENCRYPTION_KEY: z.string().min(1),
  // Private JWK (ES256) used to sign access tokens. JSON string.
  JWT_SIGNING_KEY: z.string().min(1),
  // Browser origins allowed to call /mcp (comma-separated). Requests with no Origin header are allowed.
  MCP_ALLOWED_ORIGINS: z.string().default('https://chatgpt.com,https://chat.openai.com'),
  OPENAI_APPS_CHALLENGE_TOKEN: z.string().optional(),
  // 'dev' enables the local email sign-in form. 'oidc' delegates sign-in to an upstream OpenID provider.
  AUTH_MODE: z.enum(['dev', 'oidc']).default('dev'),
  OIDC_ISSUER: z.preprocess((v) => v === '' ? undefined : v, z.string().url().optional()),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  // Third-party connector apps (read-only scans). A provider without credentials shows as "not configured".
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_TENANT: z.string().default('common'),
  INTUIT_CLIENT_ID: z.string().optional(),
  INTUIT_CLIENT_SECRET: z.string().optional(),
  INTUIT_ENVIRONMENT: z.enum(['sandbox', 'production']).default('production'),
  // Max upload size for automation history files, in MB.
  UPLOAD_MAX_MB: z.coerce.number().int().positive().default(512),
  // 'off' disables in-process pg-boss workers (e.g. when a separate worker process runs them).
  HUBSPOT_CLIENT_ID: z.string().optional(), HUBSPOT_CLIENT_SECRET: z.string().optional(),
  SALESFORCE_CLIENT_ID: z.string().optional(), SALESFORCE_CLIENT_SECRET: z.string().optional(),
  SALESFORCE_LOGIN_URL: z.string().url().default('https://login.salesforce.com'),
  PIPEDRIVE_CLIENT_ID: z.string().optional(), PIPEDRIVE_CLIENT_SECRET: z.string().optional(),
  ZENDESK_CLIENT_ID: z.string().optional(), ZENDESK_CLIENT_SECRET: z.string().optional(),
  INTERCOM_CLIENT_ID: z.string().optional(), INTERCOM_CLIENT_SECRET: z.string().optional(),
  ATLASSIAN_CLIENT_ID: z.string().optional(), ATLASSIAN_CLIENT_SECRET: z.string().optional(),
  ASANA_CLIENT_ID: z.string().optional(), ASANA_CLIENT_SECRET: z.string().optional(),
  DOCUSIGN_CLIENT_ID: z.string().optional(), DOCUSIGN_CLIENT_SECRET: z.string().optional(),
  DOCUSIGN_ENVIRONMENT: z.enum(['demo', 'production']).default('production'),
  XERO_CLIENT_ID: z.string().optional(), XERO_CLIENT_SECRET: z.string().optional(),
  ZAPIER_CLIENT_ID: z.string().optional(), ZAPIER_CLIENT_SECRET: z.string().optional(),
  /** Make and n8n connect with API tokens typed on the StackLens connect page; on by default. */
  API_KEY_CONNECTORS: z.enum(['on', 'off']).default('on'),
  JOBS_IN_PROCESS: z.enum(['on', 'off']).default('on'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 30),
});

export type Env = z.infer<typeof EnvSchema>;
let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = EnvSchema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    if (parsed.data.AUTH_MODE === 'oidc' && !(parsed.data.OIDC_ISSUER && parsed.data.OIDC_CLIENT_ID)) {
      throw new Error('AUTH_MODE=oidc requires OIDC_ISSUER and OIDC_CLIENT_ID');
    }
    if (parsed.data.AUTH_MODE === 'dev' && process.env.NODE_ENV === 'production' && process.env.ALLOW_DEV_AUTH_IN_PRODUCTION !== '1') {
      throw new Error('AUTH_MODE=dev is refused in production');
    }
    cached = parsed.data;
  }
  return cached;
}

/** Test hook: drop the cached env after mutating process.env. */
export function resetEnvCache() { cached = undefined; }

export const MCP_PATH = '/mcp';
export const mcpResourceUrl = () => `${env().PUBLIC_BASE_URL}${MCP_PATH}`;
