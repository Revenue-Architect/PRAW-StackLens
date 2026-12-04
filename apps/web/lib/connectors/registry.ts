// Third-party OAuth apps StackLens connects to for read-only scans.
import { env } from '../env';

export type ProviderId = 'google_workspace' | 'microsoft_365' | 'quickbooks';
export const SCANNABLE_NOW: ProviderId[] = ['google_workspace', 'microsoft_365', 'quickbooks'];

export type ProviderConfig = {
  id: ProviderId;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  readOnlyEnforcedBy: 'provider_scope' | 'app_allowlist';
  /** How the client authenticates at the token endpoint (Intuit requires HTTP Basic; Google and Microsoft take body params). */
  tokenAuth: 'basic' | 'body';
  extraAuthParams?: Record<string, string>;
  credentials: () => { clientId?: string; clientSecret?: string };
};

export function providerConfig(id: ProviderId): ProviderConfig {
  const e = env();
  switch (id) {
    case 'google_workspace':
      return {
        id, name: 'Google Workspace',
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
        scopes: ['https://www.googleapis.com/auth/gmail.metadata', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/drive.metadata.readonly'],
        readOnlyEnforcedBy: 'provider_scope', tokenAuth: 'body', extraAuthParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
        credentials: () => ({ clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET }),
      };
    case 'microsoft_365':
      return {
        id, name: 'Microsoft 365',
        authorizeUrl: `https://login.microsoftonline.com/${e.MICROSOFT_TENANT}/oauth2/v2.0/authorize`,
        tokenUrl: `https://login.microsoftonline.com/${e.MICROSOFT_TENANT}/oauth2/v2.0/token`,
        scopes: ['offline_access', 'User.Read', 'Mail.ReadBasic', 'Calendars.Read', 'Files.Read.All'],
        readOnlyEnforcedBy: 'provider_scope', tokenAuth: 'body',
        credentials: () => ({ clientId: e.MICROSOFT_CLIENT_ID, clientSecret: e.MICROSOFT_CLIENT_SECRET }),
      };
    case 'quickbooks':
      return {
        id, name: 'QuickBooks',
        authorizeUrl: 'https://appcenter.intuit.com/connect/oauth2', tokenUrl: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
        // Intuit has no read-only accounting scope; reads go through QuickBooksReadClient's allowlist.
        scopes: ['com.intuit.quickbooks.accounting'], readOnlyEnforcedBy: 'app_allowlist', tokenAuth: 'basic',
        credentials: () => ({ clientId: e.INTUIT_CLIENT_ID, clientSecret: e.INTUIT_CLIENT_SECRET }),
      };
  }
}

export const isConfigured = (id: ProviderId) => { const c = providerConfig(id).credentials(); return !!(c.clientId && c.clientSecret); };
export const callbackUrl = (id: ProviderId) => `${env().PUBLIC_BASE_URL}/api/oauth/connectors/${id}/callback`;

/** Token-endpoint request honouring the provider's client authentication method. */
export function tokenRequest(cfg: ProviderConfig, params: Record<string, string>): RequestInit {
  const { clientId = '', clientSecret = '' } = cfg.credentials();
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  const body = new URLSearchParams(params);
  if (cfg.tokenAuth === 'basic') headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  else { body.set('client_id', clientId); body.set('client_secret', clientSecret); }
  return { method: 'POST', headers, body };
}
