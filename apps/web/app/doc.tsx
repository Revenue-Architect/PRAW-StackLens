// Shared frame for the public pages OpenAI's listing links to: support, privacy and terms.
import type { ReactNode } from 'react';

export const PUBLISHER = 'P & R Agentic Works';
export const SUPPORT_EMAIL = 'support@agenticworks.ca';
export const Mail = () => <a className="underline" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>;

export function FooterLinks() {
  return (
    <nav className="flex flex-wrap gap-4 text-sm font-semibold" style={{ color: 'var(--shell-ink)' }}>
      <a href="/">StackLens</a><a href="/support">Support</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a>
    </nav>
  );
}

export function Doc({ title, updated, children }: { title: string; updated?: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-5 px-4 py-10">
      <a href="/" className="brand">StackLens</a>
      <article className="panel doc">
        <h1>{title}</h1>
        {updated && <p className="updated">Last updated {updated}</p>}
        {children}
      </article>
      <FooterLinks />
    </main>
  );
}
