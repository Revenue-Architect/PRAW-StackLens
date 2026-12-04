// After a provider connects: find the account/tenant/site the API calls need, and check API tokens work.
import { providerJson } from './http';
import type { ProviderId } from './registry';
import { env } from '../env';

export class ConnectSetupError extends Error {}

/** OAuth providers whose API base depends on the connected account. Returns the extras to store with the token. */
export async function oauthExtras(p: ProviderId, token: Record<string, any>, query: URLSearchParams, inputs: Record<string, string>): Promise<Record<string, string>> {
  const auth = { headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/json' } };
  switch (p) {
    case 'quickbooks': {
      const realm = query.get('realmId');
      if (!realm || !/^\d+$/.test(realm)) throw new ConnectSetupError('QuickBooks did not say which company to read.');
      return { realm_id: realm };
    }
    case 'salesforce': {
      const u = new URL(String(token.instance_url ?? ''));
      if (u.protocol !== 'https:' || !/\.(salesforce|force|my\.salesforce)\.com$/.test(u.hostname)) throw new ConnectSetupError('Salesforce returned an unexpected instance.');
      return { instance_url: u.origin };
    }
    case 'pipedrive': {
      const u = new URL(String(token.api_domain ?? ''));
      if (u.protocol !== 'https:' || !u.hostname.endsWith('.pipedrive.com')) throw new ConnectSetupError('Pipedrive returned an unexpected company domain.');
      return { api_domain: u.origin };
    }
    case 'zendesk': return { subdomain: inputs.subdomain };
    case 'jira': {
      const sites = await providerJson<{ id: string; url: string; scopes: string[] }[]>('jira', 'https://api.atlassian.com/oauth/token/accessible-resources', auth);
      const site = sites.find((s) => s.scopes.includes('read:jira-work')) ?? sites[0];
      if (!site) throw new ConnectSetupError('No Jira site was shared with StackLens.');
      return { cloud_id: site.id };
    }
    case 'docusign': {
      const host = env().DOCUSIGN_ENVIRONMENT === 'demo' ? 'account-d.docusign.com' : 'account.docusign.com';
      const info = await providerJson<{ accounts: { account_id: string; is_default: boolean; base_uri: string }[] }>('docusign', `https://${host}/oauth/userinfo`, auth);
      const acct = info.accounts.find((a) => a.is_default) ?? info.accounts[0];
      if (!acct) throw new ConnectSetupError('This DocuSign user has no account.');
      return { account_id: acct.account_id, base_uri: acct.base_uri };
    }
    case 'xero': {
      const conns = await providerJson<{ tenantId: string; tenantType: string }[]>('xero', 'https://api.xero.com/connections', auth);
      const org = conns.find((c) => c.tenantType === 'ORGANISATION') ?? conns[0];
      if (!org) throw new ConnectSetupError('No Xero organisation was shared with StackLens.');
      return { tenant_id: org.tenantId };
    }
    default: return {};
  }
}

/** API-token providers: one cheap read proves the token works before it is stored. */
export async function verifyApiKey(p: ProviderId, key: string, extras: Record<string, string>) {
  if (p === 'make') await providerJson('make', `https://${extras.zone}/api/v2/users/me`, { headers: { authorization: `Token ${key}`, accept: 'application/json' }, redirect: 'error' });
  if (p === 'n8n') await providerJson('n8n', `${extras.base_url}/api/v1/workflows?limit=1`, { headers: { 'x-n8n-api-key': key, accept: 'application/json' }, redirect: 'error' });
}
