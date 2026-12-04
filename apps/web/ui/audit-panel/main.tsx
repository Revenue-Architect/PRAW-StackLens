import { createRoot } from 'react-dom/client';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import { Panel } from './Panel';
import { isPanelState, type PanelState } from './api';
import { useState } from 'react';

function Root() {
  const [first, setFirst] = useState<PanelState | null>(null);
  const { app, error } = useApp({
    appInfo: { name: 'StackLens Panel', version: '1.0.0' }, capabilities: {},
    onAppCreated: (a) => { a.ontoolresult = (r) => { const sc = (r as { structuredContent?: unknown }).structuredContent; if (isPanelState(sc)) setFirst(sc); }; },
  });
  useHostStyles(app, app?.getHostContext());
  if (error) return <div className="shell"><div className="error">{error.message}</div></div>;
  if (!app) return <div className="shell"><div className="loading">Loading…</div></div>;
  return <Panel app={app} initial={first} />;
}

createRoot(document.getElementById('root')!).render(<Root />);
