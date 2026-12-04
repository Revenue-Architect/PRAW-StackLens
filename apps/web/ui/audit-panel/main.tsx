import { createRoot } from 'react-dom/client';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import { Panel } from './Panel';
import { useState } from 'react';

function Root() {
  const [first, setFirst] = useState<unknown>(null);
  const { app, error } = useApp({
    appInfo: { name: 'StackLens Panel', version: '1.0.0' }, capabilities: {},
    onAppCreated: (a) => { a.ontoolresult = (r) => setFirst((r as { structuredContent?: unknown }).structuredContent ?? null); },
  });
  useHostStyles(app, app?.getHostContext());
  if (error) return <div className="shell"><div className="error">{error.message}</div></div>;
  if (!app) return <div className="shell"><div className="loading">Loading…</div></div>;
  return <Panel app={app} opening={first} />;
}

createRoot(document.getElementById('root')!).render(<Root />);
