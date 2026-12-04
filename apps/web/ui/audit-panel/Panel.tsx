// StackLens Conversation Panel: a 5-tab cockpit. The next action is always the biggest button on screen.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { App } from '@modelcontextprotocol/ext-apps';
import { call, isHandoff, isPanelState, isProcessMap, isRoadmap, type Handoff, type PanelState, type Roadmap } from './api';
import { ProcessesTab, RoadmapTab, SourcesTab, StackTab, InterviewTab, download } from './tabs';

export type Tab = 'sources' | 'stack' | 'processes' | 'interview' | 'roadmap';
const TABS: { id: Tab; label: string }[] = [
  { id: 'sources', label: 'Team' }, { id: 'stack', label: 'Discovered Stack' }, { id: 'processes', label: 'Processes' },
  { id: 'interview', label: 'Interview' }, { id: 'roadmap', label: 'Roadmap' },
];
const PILLS: { key: keyof PanelState['confidence_scores']; label: string }[] = [
  { key: 'software', label: 'Software' }, { key: 'workflows', label: 'Workflows' }, { key: 'impact', label: 'Impact' },
  { key: 'governance', label: 'Governance' }, { key: 'deployment', label: 'Surface' },
];
export const READY = 0.75;

export type Ctx = {
  app: App; state: PanelState; busy: string | null; error: string | null;
  run: (label: string, fn: () => Promise<unknown>) => Promise<void>; refresh: () => Promise<void>;
  setTab: (t: Tab) => void; handoff: Handoff | null; setHandoff: (h: Handoff | null) => void; setRoadmap: (r: Roadmap) => void;
};

export function Panel({ app, opening }: { app: App; opening: unknown }) {
  const initial = isPanelState(opening) ? opening : null;
  const [state, setState] = useState<PanelState | null>(initial);
  const [picked, setTab] = useState<Tab | null>(null);
  const tab = picked ?? (state?.initial_tab as Tab | undefined) ?? 'stack';
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);

  const turn = useRef(0); // Answers to an older request are dropped.
  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    const s = await call<PanelState>(app, 'open_audit_panel', state?.audit_run_id ? { audit_run_id: state.audit_run_id } : {});
    if (mine === turn.current) setState((p) => ({ ...s, initial_tab: p?.initial_tab ?? s.initial_tab })); // Stay on the tab it opened on.
  }, [app, state?.audit_run_id]);

  const run = useCallback(async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }, []);

  // A panel opened by a roadmap, handoff or process map starts on that tab.
  const opened = useRef(false);
  const openOn = useCallback((sc: unknown) => {
    if (opened.current) return;
    opened.current = true;
    if (isHandoff(sc)) setHandoff(sc);
    if (isHandoff(sc) || isRoadmap(sc)) setTab('roadmap');
    else if (isProcessMap(sc)) setTab('processes');
  }, []);

  // Live updates: any StackLens tool the model calls lands here.
  useEffect(() => {
    app.ontoolresult = (r) => {
      const sc = (r as { structuredContent?: unknown }).structuredContent;
      openOn(sc);
      if (isPanelState(sc)) { setState(sc); if (sc.initial_tab) setTab(sc.initial_tab as Tab); return; }
      if (isHandoff(sc)) { setHandoff(sc); setTab('roadmap'); }
      if (isRoadmap(sc)) setState((s) => (s ? { ...s, roadmap: sc } : s));
      void refresh().catch(() => undefined);
    };
    return () => { app.ontoolresult = undefined; };
  }, [app, refresh, openOn]);

  // The opening result can land just after the panel has started loading by itself.
  useEffect(() => { if (opening) openOn(opening); if (initial) { turn.current++; setState(initial); } }, [opening]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!state) void run('Loading', refresh); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ChatGPT sends a panel only the result it opened with, so it catches up while the assistant is still working,
  // and whenever someone comes back to it.
  const sync = useRef(() => {});
  sync.current = () => { if (!busy) void refresh().catch(() => undefined); };
  useEffect(() => {
    const timers = [4_000, 10_000, 20_000, 40_000, 80_000, 160_000].map((ms) => setTimeout(() => sync.current(), ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  const back = () => sync.current();

  const setRoadmap = useCallback((r: Roadmap) => setState((s) => (s ? { ...s, roadmap: r } : s)), []);

  if (!state) return <div className="shell"><div className="loading">{error ?? 'Loading…'}</div></div>;
  const ctx: Ctx = { app, state, busy, error, run, refresh, setTab, handoff, setHandoff, setRoadmap };

  if (state.status === 'no_audit') {
    return (
      <div className="shell center" onPointerEnter={back}>
        <span className="mark hero-mark">StackLens</span>
        <button className="primary hero" disabled={!!busy} onClick={() => run('Starting', async () => {
          await call(app, 'start_or_resume_audit', { host_agent: 'chatgpt' });
          await refresh();
        })}>{busy ?? 'Start audit'}</button>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="shell" onPointerEnter={back}>
      <header className="top">
        <div className="bar">
          <span className="mark">StackLens</span>
          <div className="pills">
            {PILLS.map((p) => {
              const v = state.confidence_scores[p.key] ?? 0;
              return <span key={p.key} className={`pill ${v >= READY ? 'ready' : v >= 0.4 ? 'mid' : 'low'}`}>{p.label} <b>{Math.round(v * 100)}%</b></span>;
            })}
          </div>
          <span className="count"><b>{state.questions_asked}</b> / 10 questions used</span>
        </div>
        <NextAction ctx={ctx} />
        <Tabs tab={tab} setTab={setTab} state={state} />
      </header>
      {error && <div className="error" role="alert">{error}</div>}
      <main>
        {tab === 'sources' && <SourcesTab ctx={ctx} />}
        {tab === 'stack' && <StackTab ctx={ctx} />}
        {tab === 'processes' && <ProcessesTab ctx={ctx} />}
        {tab === 'interview' && <InterviewTab ctx={ctx} />}
        {tab === 'roadmap' && <RoadmapTab ctx={ctx} />}
      </main>
    </div>
  );
}

/** Pill tabs on the frame; one indicator slides to the active tab. */
function Tabs({ tab, setTab, state }: { tab: Tab; setTab: (t: Tab) => void; state: PanelState }) {
  const nav = useRef<HTMLElement>(null);
  const [ind, setInd] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => { const b = nav.current?.querySelector<HTMLElement>('button.on'); if (b) setInd({ x: b.offsetLeft, w: b.offsetWidth }); };
    place();
    const ro = new ResizeObserver(place);
    if (nav.current) ro.observe(nav.current);
    return () => ro.disconnect();
  }, [tab, state]);
  return (
    <nav className="tabs" role="tablist" ref={nav}>
      {ind && <span className="tab-ind" aria-hidden style={{ transform: `translateX(${ind.x}px)`, width: ind.w }} />}
      {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>{t.id === 'sources' && hasSources(state) ? 'Sources & Team' : t.label}{badge(state, t.id)}</button>)}
    </nav>
  );
}

/** False when the assistant does all the reading through its own connections. */
export const hasSources = (s: PanelState) => (s.sources ?? []).some((x) => x.configured || x.connected);

function badge(s: PanelState, t: Tab) {
  const n = t === 'interview' ? s.pending_questions?.length ?? 0 : t === 'processes' ? (s.automations ?? []).filter((a) => a.status === 'erroring').length : 0;
  return n ? <span className={`badge ${t === 'processes' ? 'bad' : ''}`}>{n}</span> : null;
}

/** The one thing to do next, worked out from the audit's state. */
export function nextAction(s: PanelState): { id: string; label: string; tab: Tab } {
  const scores = Object.values(s.confidence_scores);
  if (s.pending_questions?.length) return { id: 'answer', label: `Answer ${s.pending_questions.length} question${s.pending_questions.length > 1 ? 's' : ''}`, tab: 'interview' };
  const sources = s.sources ?? [];
  if (sources.some((x) => x.configured) && !sources.some((x) => x.connected) && !(s.tools ?? []).length) {
    return { id: 'connect', label: 'Connect your first source', tab: 'sources' };
  }
  if (s.questions_remaining > 0 && scores.some((v) => v < READY) && !s.roadmap) return { id: 'ask', label: 'Next questions', tab: 'interview' };
  if (!s.roadmap) return { id: 'roadmap', label: 'Build roadmap', tab: 'roadmap' };
  const fd = s.roadmap.first_domino as { workflow_id?: string; title?: string };
  if (fd.workflow_id && !(s.handoffs ?? []).some((h) => h.workflow_id === fd.workflow_id)) return { id: 'build', label: `Build this: ${fd.title}`, tab: 'roadmap' };
  return { id: 'export', label: 'Export roadmap', tab: 'roadmap' };
}

function NextAction({ ctx }: { ctx: Ctx }) {
  const a = useMemo(() => nextAction(ctx.state), [ctx.state]);
  const go = () => {
    ctx.setTab(a.tab);
    if (a.id === 'ask') return ctx.run('Picking questions', async () => { await call(ctx.app, 'get_next_interview_batch', { audit_run_id: ctx.state.audit_run_id }); await ctx.refresh(); });
    if (a.id === 'roadmap') return ctx.run('Building roadmap', async () => { ctx.setRoadmap(await call<Roadmap>(ctx.app, 'build_integration_roadmap', { audit_run_id: ctx.state.audit_run_id })); await ctx.refresh(); });
    if (a.id === 'export' && ctx.state.roadmap) return ctx.run('Exporting', () => download(ctx, 'stacklens-roadmap.md', 'text/markdown', ctx.state.roadmap!.summary_markdown));
    if (a.id === 'build') return ctx.run('Building handoff', async () => {
      ctx.setHandoff(await call<Handoff>(ctx.app, 'generate_automation_handoff', { audit_run_id: ctx.state.audit_run_id })); await ctx.refresh();
    });
  };
  return <button className="primary next" data-action={a.id} disabled={!!ctx.busy} onClick={go}>{ctx.busy ? `${ctx.busy}…` : a.label}</button>;
}
