import { headers } from 'next/headers';
import { FooterLinks } from './doc';

export default async function Home() {
  const h = await headers();
  const base = process.env.PUBLIC_BASE_URL ?? `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`;
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-5 px-4">
      <span className="brand">StackLens</span>
      <section className="panel flex flex-col gap-5">
        <h1 className="text-3xl font-bold leading-tight tracking-tight">See the whole stack, what it costs by hand, and what to automate first.</h1>
        <div className="well">
          <div className="text-sm font-semibold" style={{ color: 'var(--muted)' }}>MCP server URL</div>
          <code className="mt-1 block select-all break-all text-base font-semibold">{base.replace(/\/$/, '')}/mcp</code>
        </div>
      </section>
      <FooterLinks />
    </main>
  );
}
