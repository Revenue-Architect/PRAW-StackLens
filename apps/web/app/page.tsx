import { headers } from 'next/headers';

export default async function Home() {
  const h = await headers();
  const base = process.env.PUBLIC_BASE_URL ?? `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`;
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 px-4">
      <h1 className="text-3xl font-semibold tracking-tight">StackLens</h1>
      <p className="text-lg" style={{ color: 'var(--muted)' }}>See your business’s whole stack, what it costs to run by hand, and what to automate first.</p>
      <div className="rounded-2xl border border-slate-500/30 p-4">
        <div className="text-sm font-medium" style={{ color: 'var(--muted)' }}>MCP server URL</div>
        <code className="mt-1 block select-all break-all text-base font-semibold" style={{ color: 'var(--accent)' }}>{base.replace(/\/$/, '')}/mcp</code>
      </div>
    </main>
  );
}
