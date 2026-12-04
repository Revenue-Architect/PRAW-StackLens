// Read-only guard for every business-source API call. Providers whose OAuth scopes are not read-only
// (QuickBooks, Salesforce, DocuSign, HubSpot `automation`) depend on it; the rest get it as defence in depth.
import { providerJson } from './http';

export class AllowlistViolation extends Error {}

export type Rule = {
  method: 'GET' | 'POST';
  path: RegExp;
  /** Extra check on the full URL (and JSON body for POST read endpoints such as search). */
  check?: (url: URL, body?: unknown) => boolean;
};

export class ReadOnlyClient {
  private origin: string;
  constructor(readonly provider: string, private base: string, private headers: Record<string, string>, private rules: Rule[]) {
    const u = new URL(base);
    if (u.protocol !== 'https:') throw new AllowlistViolation(`${provider}: base URL must be https`);
    this.origin = u.origin;
  }

  private resolve(path: string, query?: Record<string, string | number | boolean | undefined>): URL {
    if (path.includes('..') || path.includes('//') || /[\\\s]/.test(path)) throw new AllowlistViolation(`${this.provider}: bad path ${path}`);
    const u = new URL(this.base.replace(/\/$/, '') + path);
    if (u.origin !== this.origin) throw new AllowlistViolation(`${this.provider}: off-origin request`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    return u;
  }

  private allowed(method: 'GET' | 'POST', u: URL, body?: unknown) {
    const basePath = new URL(this.base).pathname.replace(/\/$/, '');
    const rel = u.pathname.startsWith(basePath) ? u.pathname.slice(basePath.length) : u.pathname;
    return this.rules.some((r) => r.method === method && r.path.test(rel) && (!r.check || r.check(u, body)));
  }

  /** Exposed for tests: would this call be allowed? */
  permits(method: 'GET' | 'POST', path: string, query?: Record<string, string>, body?: unknown) {
    try { return this.allowed(method, this.resolve(path, query), body); } catch { return false; }
  }

  async get<T = any>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const u = this.resolve(path, query);
    if (!this.allowed('GET', u)) throw new AllowlistViolation(`${this.provider}: GET ${u.pathname} is not on the read-only allowlist`);
    return providerJson<T>(this.provider, u.toString(), { headers: { accept: 'application/json', ...this.headers }, redirect: 'error' });
  }

  /** POST is allowed only for read endpoints that take a JSON query body (search, batch read). */
  async post<T = any>(path: string, body: unknown): Promise<T> {
    const u = this.resolve(path);
    if (!this.allowed('POST', u, body)) throw new AllowlistViolation(`${this.provider}: POST ${u.pathname} is not on the read-only allowlist`);
    return providerJson<T>(this.provider, u.toString(), {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', ...this.headers }, body: JSON.stringify(body), redirect: 'error',
    });
  }
}
