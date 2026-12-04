// SSRF guard for user-supplied server URLs (self-hosted n8n): https only, no credentials, no private/loopback/link-local hosts.
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';

export class UnsafeUrlError extends Error {}
type Lookup = (host: string) => Promise<{ address: string }[]>;
let resolver: Lookup = (h) => dnsLookup(h, { all: true, verbatim: true });
/** Test hook. */
export function setHostResolver(r: Lookup | null) { resolver = r ?? ((h) => dnsLookup(h, { all: true, verbatim: true })); }

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

export async function assertPublicHttpsUrl(raw: string): Promise<string> {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new UnsafeUrlError('That is not a valid URL.'); }
  if (u.protocol !== 'https:') throw new UnsafeUrlError('Use the https:// address of your n8n.');
  if (u.username || u.password) throw new UnsafeUrlError('Leave the username and password out of the URL.');
  if (u.port && u.port !== '443') throw new UnsafeUrlError('Use the standard https port.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (isPrivateAddress(host)) throw new UnsafeUrlError('That address is not reachable from StackLens.'); }
  else {
    if (!host.includes('.') || /\.(local|internal|localhost|lan|home|corp)$/i.test(host)) throw new UnsafeUrlError('That address is not reachable from StackLens.');
    const addrs = await resolver(host).catch(() => { throw new UnsafeUrlError('That address could not be found.'); });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new UnsafeUrlError('That address is not reachable from StackLens.');
  }
  return `${u.origin}${u.pathname.replace(/\/(api\/v1\/?)?$/, '')}`;
}
