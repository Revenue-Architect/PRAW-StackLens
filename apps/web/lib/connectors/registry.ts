// Every provider StackLens can connect to, with read-only scopes checked against vendor docs on 2026-12-04.
// Changes from the original spec are listed in docs/ARCHITECTURE-SPEC.md §3 "Scope re-check (Milestone 4)".
import { env } from '../env';

export type ProviderId =
  | 'google_workspace' | 'microsoft_365' | 'quickbooks' | 'xero'
  | 'hubspot' | 'salesforce' | 'pipedrive' | 'zendesk' | 'intercom' | 'jira' | 'asana' | 'docusign'
  | 'zapier' | 'make' | 'n8n';
export const SCANNABLE_NOW: ProviderId[] = [
  'google_workspace', 'microsoft_365', 'quickbooks', 'xero', 'hubspot', 'salesforce', 'pipedrive',
  'zendesk', 'intercom', 'jira', 'asana', 'docusign', 'zapier', 'make', 'n8n',
];
/** Inputs collected on the StackLens connect page before OAuth (or instead of it, for API-token providers). */
export type ConnectInput = 'subdomain' | 'zone' | 'base_url' | 'api_key';
export type ProviderGroup = 'mailbox' | 'accounting' | 'crm' | 'tickets' | 'approvals' | 'automations';

export type ProviderConfig = {
  id: ProviderId;
  name: string;
  group: ProviderGroup;
  /** 'business' sources hold company data (CRM, helpdesk, approvals, automations): one connection serves the whole workspace. */
  reach: 'personal' | 'business';
  auth: 'oauth' | 'api_key';
  inputs?: ConnectInput[];
  authorizeUrl: (p: Record<string, string>) => string;
  tokenUrl: (p: Record<string, string>) => string;
  scopes: string[];
  adminScopes?: string[];
  readOnlyEnforcedBy: 'provider_scope' | 'app_allowlist';
  tokenAuth: 'basic' | 'body' | 'json';
  /** Some vendors take scopes from the app registration, not the authorize URL. */
  scopeInUrl?: boolean;
  pkce?: boolean;
  extraAuthParams?: Record<string, string>;
  credentials: () => { clientId?: string; clientSecret?: string };
};

const fixed = (u: string) => () => u;

export function providerConfig(id: ProviderId): ProviderConfig {
  const e = env();
  const base = { scopeInUrl: true, pkce: true, tokenAuth: 'body' as const, readOnlyEnforcedBy: 'provider_scope' as const, auth: 'oauth' as const };
  switch (id) {
    case 'google_workspace':
      return { ...base, id, name: 'Google Workspace', group: 'mailbox', reach: 'personal',
        authorizeUrl: fixed('https://accounts.google.com/o/oauth2/v2/auth'), tokenUrl: fixed('https://oauth2.googleapis.com/token'),
        scopes: ['https://www.googleapis.com/auth/gmail.metadata', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/drive.metadata.readonly'],
        adminScopes: ['https://www.googleapis.com/auth/admin.directory.user.readonly', 'https://www.googleapis.com/auth/admin.directory.user.security', 'https://www.googleapis.com/auth/admin.reports.audit.readonly'],
        extraAuthParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
        credentials: () => ({ clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET }) };
    case 'microsoft_365':
      return { ...base, id, name: 'Microsoft 365', group: 'mailbox', reach: 'personal',
        authorizeUrl: fixed(`https://login.microsoftonline.com/${e.MICROSOFT_TENANT}/oauth2/v2.0/authorize`),
        tokenUrl: fixed(`https://login.microsoftonline.com/${e.MICROSOFT_TENANT}/oauth2/v2.0/token`),
        scopes: ['offline_access', 'User.Read', 'Mail.ReadBasic', 'Calendars.Read', 'Files.Read.All'],
        adminScopes: ['offline_access', 'User.Read', 'Directory.Read.All', 'Application.Read.All', 'AuditLog.Read.All'],
        credentials: () => ({ clientId: e.MICROSOFT_CLIENT_ID, clientSecret: e.MICROSOFT_CLIENT_SECRET }) };
    case 'quickbooks':
      return { ...base, id, name: 'QuickBooks', group: 'accounting', reach: 'business',
        authorizeUrl: fixed('https://appcenter.intuit.com/connect/oauth2'), tokenUrl: fixed('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer'),
        // Intuit has no read-only accounting scope; reads go through QuickBooksReadClient's allowlist.
        scopes: ['com.intuit.quickbooks.accounting'], readOnlyEnforcedBy: 'app_allowlist', tokenAuth: 'basic',
        credentials: () => ({ clientId: e.INTUIT_CLIENT_ID, clientSecret: e.INTUIT_CLIENT_SECRET }) };
    case 'xero':
      // Apps created after 2026-03-02 must use granular scopes: accounting.invoices.read replaces accounting.transactions.read.
      return { ...base, id, name: 'Xero', group: 'accounting', reach: 'business', tokenAuth: 'basic',
        authorizeUrl: fixed('https://login.xero.com/identity/connect/authorize'), tokenUrl: fixed('https://identity.xero.com/connect/token'),
        scopes: ['offline_access', 'accounting.invoices.read', 'accounting.contacts.read'],
        credentials: () => ({ clientId: e.XERO_CLIENT_ID, clientSecret: e.XERO_CLIENT_SECRET }) };
    case 'hubspot':
      // Workflows exist only on Professional and Enterprise. HubSpot refuses the whole install when a required scope is
      // missing from the plan, so that scope is optional and HubSpot drops it where it does not apply.
      return { ...base, id, name: 'HubSpot', group: 'crm', reach: 'business',
        authorizeUrl: fixed('https://app.hubspot.com/oauth/authorize'), tokenUrl: fixed('https://api.hubapi.com/oauth/2026-03/token'),
        scopes: ['oauth', 'crm.objects.deals.read', 'crm.schemas.deals.read'], extraAuthParams: { optional_scope: 'workflows.all.read' },
        credentials: () => ({ clientId: e.HUBSPOT_CLIENT_ID, clientSecret: e.HUBSPOT_CLIENT_SECRET }) };
    case 'salesforce':
      return { ...base, id, name: 'Salesforce', group: 'crm', reach: 'business', readOnlyEnforcedBy: 'app_allowlist',
        authorizeUrl: fixed(`${e.SALESFORCE_LOGIN_URL}/services/oauth2/authorize`), tokenUrl: fixed(`${e.SALESFORCE_LOGIN_URL}/services/oauth2/token`),
        scopes: ['api', 'refresh_token'],
        credentials: () => ({ clientId: e.SALESFORCE_CLIENT_ID, clientSecret: e.SALESFORCE_CLIENT_SECRET }) };
    case 'pipedrive':
      // Scopes are set on the app registration. Deal history (flow/changelog) needs recents:read, not deals:read.
      return { ...base, id, name: 'Pipedrive', group: 'crm', reach: 'business', tokenAuth: 'basic', scopeInUrl: false, pkce: false,
        authorizeUrl: fixed('https://oauth.pipedrive.com/oauth/authorize'), tokenUrl: fixed('https://oauth.pipedrive.com/oauth/token'),
        scopes: ['deals:read', 'recents:read', 'users:read'],
        credentials: () => ({ clientId: e.PIPEDRIVE_CLIENT_ID, clientSecret: e.PIPEDRIVE_CLIENT_SECRET }) };
    case 'zendesk':
      return { ...base, id, name: 'Zendesk', group: 'tickets', reach: 'business', inputs: ['subdomain'],
        authorizeUrl: (p) => `https://${p.subdomain}.zendesk.com/oauth/authorizations/new`, tokenUrl: (p) => `https://${p.subdomain}.zendesk.com/oauth/tokens`,
        scopes: ['read'],
        credentials: () => ({ clientId: e.ZENDESK_CLIENT_ID, clientSecret: e.ZENDESK_CLIENT_SECRET }) };
    case 'intercom':
      // Intercom permissions ("Read conversations", "Read admins") are set on the app; tokens do not expire.
      return { ...base, id, name: 'Intercom', group: 'tickets', reach: 'business', scopeInUrl: false, pkce: false,
        authorizeUrl: fixed('https://app.intercom.com/oauth'), tokenUrl: fixed('https://api.intercom.io/auth/eagle/token'),
        scopes: ['read_conversations', 'read_admins'],
        credentials: () => ({ clientId: e.INTERCOM_CLIENT_ID, clientSecret: e.INTERCOM_CLIENT_SECRET }) };
    case 'jira':
      return { ...base, id, name: 'Jira', group: 'tickets', reach: 'business', pkce: false, tokenAuth: 'json',
        authorizeUrl: fixed('https://auth.atlassian.com/authorize'), tokenUrl: fixed('https://auth.atlassian.com/oauth/token'),
        scopes: ['read:jira-work', 'offline_access'], extraAuthParams: { audience: 'api.atlassian.com', prompt: 'consent' },
        credentials: () => ({ clientId: e.ATLASSIAN_CLIENT_ID, clientSecret: e.ATLASSIAN_CLIENT_SECRET }) };
    case 'asana':
      return { ...base, id, name: 'Asana', group: 'approvals', reach: 'business',
        authorizeUrl: fixed('https://app.asana.com/-/oauth_authorize'), tokenUrl: fixed('https://app.asana.com/-/oauth_token'),
        scopes: ['tasks:read', 'projects:read', 'workspaces:read'],
        credentials: () => ({ clientId: e.ASANA_CLIENT_ID, clientSecret: e.ASANA_CLIENT_SECRET }) };
    case 'docusign': {
      const host = e.DOCUSIGN_ENVIRONMENT === 'demo' ? 'account-d.docusign.com' : 'account.docusign.com';
      // `signature` is the only eSignature scope, so the client allowlists envelope list/status reads.
      return { ...base, id, name: 'DocuSign', group: 'approvals', reach: 'business', readOnlyEnforcedBy: 'app_allowlist', tokenAuth: 'basic',
        authorizeUrl: fixed(`https://${host}/oauth/auth`), tokenUrl: fixed(`https://${host}/oauth/token`),
        scopes: ['signature', 'extended'],
        credentials: () => ({ clientId: e.DOCUSIGN_CLIENT_ID, clientSecret: e.DOCUSIGN_CLIENT_SECRET }) };
    }
    case 'zapier':
      // zap:account:all lists every Zap the user can see, with steps and status. Run history comes from the CSV upload.
      return { ...base, id, name: 'Zapier', group: 'automations', reach: 'business', pkce: false,
        authorizeUrl: fixed('https://zapier.com/oauth/authorize/'), tokenUrl: fixed('https://zapier.com/oauth/token/'),
        scopes: ['zap:account:all'],
        credentials: () => ({ clientId: e.ZAPIER_CLIENT_ID, clientSecret: e.ZAPIER_CLIENT_SECRET }) };
    case 'make':
      return { ...base, id, name: 'Make', group: 'automations', reach: 'business', auth: 'api_key', inputs: ['zone', 'api_key'],
        authorizeUrl: fixed(''), tokenUrl: fixed(''), scopes: ['scenarios:read', 'organizations:read', 'teams:read'],
        credentials: () => ({ clientId: e.API_KEY_CONNECTORS === 'on' ? 'api_key' : undefined, clientSecret: 'n/a' }) };
    case 'n8n':
      return { ...base, id, name: 'n8n', group: 'automations', reach: 'business', auth: 'api_key', inputs: ['base_url', 'api_key'],
        authorizeUrl: fixed(''), tokenUrl: fixed(''), scopes: ['workflow:list', 'execution:list'],
        credentials: () => ({ clientId: e.API_KEY_CONNECTORS === 'on' ? 'api_key' : undefined, clientSecret: 'n/a' }) };
  }
}

export const isProvider = (p: string): p is ProviderId => (SCANNABLE_NOW as string[]).includes(p);
/** With none set up, the assistant reads apps through its own connections and StackLens offers no scan or upload of its own. */
export const hasConnectors = () => SCANNABLE_NOW.some(isConfigured);
export const isConfigured = (id: ProviderId) => { const c = providerConfig(id).credentials(); return !!(c.clientId && c.clientSecret); };
export const callbackUrl = (id: ProviderId) => `${env().PUBLIC_BASE_URL}/api/oauth/connectors/${id}/callback`;
export const scopesFor = (cfg: ProviderConfig, level: 'personal' | 'admin') => (level === 'admin' && cfg.adminScopes ? cfg.adminScopes : cfg.scopes);
/** Admin (org-wide) scans exist only for providers with an admin scope set. */
export const supportsAdmin = (id: ProviderId) => !!providerConfig(id).adminScopes;

/** Token-endpoint request honouring the provider's client authentication method. */
export function tokenRequest(cfg: ProviderConfig, params: Record<string, string>): RequestInit {
  const { clientId = '', clientSecret = '' } = cfg.credentials();
  if (cfg.tokenAuth === 'json') {
    return { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ...params, client_id: clientId, client_secret: clientSecret }) };
  }
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  const body = new URLSearchParams(params);
  if (cfg.tokenAuth === 'basic') headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  else { body.set('client_id', clientId); body.set('client_secret', clientSecret); }
  return { method: 'POST', redirect: 'error', headers, body };
}
