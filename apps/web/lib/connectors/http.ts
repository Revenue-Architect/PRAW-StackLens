// Outbound calls to provider APIs. One injectable fetch so tests replay recorded responses, never live calls.
export type ProviderFetch = (url: string, init?: RequestInit) => Promise<Response>;

let impl: ProviderFetch = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20000) });
/** Test hook. */
export function setProviderFetch(f: ProviderFetch | null) { impl = f ?? ((url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20000) })); }

export class ProviderError extends Error {
  constructor(public provider: string, public status: number, message: string) { super(message); }
}

/** GET/POST JSON with bounded retries on 429/5xx (honours Retry-After up to 10s). */
export async function providerJson<T = any>(provider: string, url: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await impl(url, init);
    if (res.ok) return (await res.json()) as T;
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const wait = Math.min(10, Number(res.headers.get('retry-after')) || 2 ** attempt) * 1000;
      await new Promise((r) => setTimeout(r, process.env.VITEST ? 1 : wait));
      continue;
    }
    const body = (await res.text()).slice(0, 300);
    throw new ProviderError(provider, res.status, `${provider} returned HTTP ${res.status}: ${body}`);
  }
}

export const providerFetch = (url: string, init?: RequestInit) => impl(url, init);

/** Runs fn over items with at most `limit` in flight. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}
