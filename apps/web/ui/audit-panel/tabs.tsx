// The five tabs. Each control is a direct StackLens tool call; no helper text, the layout carries the meaning.
import { useMemo, useState, type DragEvent } from 'react';
import { call, type Handoff, type Question, type Roadmap, type RoadmapItem, type Source, type Tool } from './api';
import { SchemaForm, cleanValue, initialValue } from './SchemaForm';
import { hasSources, type Ctx } from './Panel';

const money = (n: number, cur = 'USD') => `${cur === 'USD' ? '$' : `${cur} `}${Math.round(n).toLocaleString('en-US')}`;

// ---------------- Sources & Team ----------------
export function SourcesTab({ ctx }: { ctx: Ctx }) {
  const { state } = ctx;
  const groups: { kind: Source['kind']; title: string }[] = [{ kind: 'tools', title: 'Tools' }, { kind: 'processes', title: 'Processes' }, { kind: 'automations', title: 'Automations' }];
  return (
    <div className="stack-v">
      <div className="groups">
        {groups.map((g) => ({ ...g, sources: (state.sources ?? []).filter((s) => s.kind === g.kind && (s.configured || s.connected)) })).filter((g) => g.sources.length).map((g) => (
          <section key={g.kind} className="group">
            <h3>{g.title}</h3>
            <div className="cards">
              {g.sources.map((s) => <SourceCard key={`${s.provider}:${s.level}`} ctx={ctx} s={s} />)}
            </div>
          </section>
        ))}
      </div>
      {hasSources(state) && <DropZone ctx={ctx} />}
      <Team ctx={ctx} />
    </div>
  );
}

function SourceCard({ ctx, s }: { ctx: Ctx; s: Source }) {
  const id = `${s.provider}${s.level === 'admin' ? ' admin' : ''}`;
  const scan = () => ctx.run(`Scanning ${s.name}`, async () => {
    const r = await call<{ pending_connections?: { connect_url: string }[] }>(ctx.app, 'start_connector_scan', { audit_run_id: ctx.state.audit_run_id, providers: [s.provider], scan_level: s.level });
    const link = r.pending_connections?.[0]?.connect_url;
    if (link) await ctx.app.openLink({ url: link });
    await ctx.refresh();
  });
  return (
    <div className={`card source ${s.connected ? 'connected' : ''} ${s.configured ? '' : 'off'}`} data-source={id}>
      <div className="source-name">{s.name}{s.level === 'admin' && <span className="tag-admin">Org admin</span>}</div>
      {s.connected
        ? <button className={s.last_scanned_at ? 'secondary' : 'primary small'} disabled={!!ctx.busy || !s.configured} onClick={scan}>✓ Connected · Scan</button>
        : <button className="primary small" disabled={!!ctx.busy || !s.configured} onClick={scan}>Connect</button>}
    </div>
  );
}

function DropZone({ ctx }: { ctx: Ctx }) {
  const [over, setOver] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const send = (file: File) => ctx.run('Uploading', async () => {
    const link = await call<{ upload_url: string }>(ctx.app, 'get_export_upload_link', { audit_run_id: ctx.state.audit_run_id });
    try {
      const res = await fetch(link.upload_url, { method: 'POST', body: file });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Upload failed (${res.status})`);
      setDone(file.name);
      await ctx.refresh();
    } catch (e) {
      if (e instanceof TypeError) await ctx.app.openLink({ url: link.upload_url }); // host blocked direct upload: use the upload page
      else throw e;
    }
  });
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) send(f); };
  return (
    <label className={`drop ${over ? 'over' : ''} ${done ? 'done' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <input type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f); }} />
      <strong>{done ? `✓ ${done}` : 'Drop automation history (.csv)'}</strong>
    </label>
  );
}

function Team({ ctx }: { ctx: Ctx }) {
  const [invite, setInvite] = useState<string | null>(null);
  return (
    <section className="team">
      <div className="members">
        {(ctx.state.members ?? []).map((m, i) => <span key={i} className={`member ${m.joined ? '' : 'pending'}`}><Avatar name={m.name} />{m.name}<small>{m.role}</small></span>)}
      </div>
      {ctx.state.me?.can_admin && (invite
        ? <button className="secondary" onClick={() => navigator.clipboard?.writeText(invite)}>Copy invite link</button>
        : <button className="secondary" disabled={!!ctx.busy} onClick={() => ctx.run('Inviting', async () => {
          setInvite((await call<{ invite_url: string }>(ctx.app, 'invite_workspace_member', { role: 'member' })).invite_url);
          await ctx.refresh();
        })}>+ Invite</button>)}
      {invite && <input className="invite" readOnly value={invite} onFocus={(e) => e.target.select()} />}
    </section>
  );
}

/** Initials on one of four tints picked from the name, so a person keeps theirs. */
function Avatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const t = ([...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 4) + 1;
  return <span className="av" data-t={t} aria-hidden>{initials}</span>;
}

// ---------------- Discovered Stack ----------------
export function StackTab({ ctx }: { ctx: Ctx }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string | null>(null);
  const [adding, setAdding] = useState('');
  const tools = ctx.state.tools ?? [];
  const cats = useMemo(() => [...new Set(tools.map((t) => t.category))].sort(), [tools]);
  const shown = tools.filter((t) => (!cat || t.category === cat) && (!q || t.name.toLowerCase().includes(q.toLowerCase())));
  const edit = (key: string, value: unknown) => ctx.run('Saving', async () => {
    await call(ctx.app, 'submit_interview_answers', { audit_run_id: ctx.state.audit_run_id, answers: [{ question_number: 0, question_key: key, value }] });
    await ctx.refresh();
  });
  return (
    <div className="stack-v">
      <div className="filters">
        <input className="search" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="chips">
          <button className={`chip ${!cat ? 'on' : ''}`} onClick={() => setCat(null)}>All {tools.length}</button>
          {cats.map((c) => <button key={c} className={`chip ${cat === c ? 'on' : ''}`} onClick={() => setCat(c)}>{c.replace(/_/g, ' ')}</button>)}
        </div>
      </div>
      <table className="grid">
        <thead><tr><th>Tool</th><th>Confidence</th><th>Seats</th><th>Found by</th><th /></tr></thead>
        <tbody>
          {shown.map((t) => (
            <tr key={t.slug} className={t.verification} data-tool={t.slug}>
              <td><b>{t.name}</b><small>{t.category.replace(/_/g, ' ')}</small></td>
              <td><Conf v={t.confidence} confirmed={t.verification === 'confirmed'} /></td>
              <td className="numcell">{t.seat_count ?? '—'}</td>
              <td><small>{t.source.replace(/_/g, ' ')}</small></td>
              <td>
                <div className="segmented tight">
                  <button aria-pressed={t.verification === 'confirmed'} className={t.verification === 'confirmed' ? 'on good' : ''} disabled={!!ctx.busy}
                    onClick={() => edit('confirm_stack', { in_use: [t.slug] })}>Confirm</button>
                  <button aria-pressed={t.verification === 'abandoned'} className={t.verification === 'abandoned' ? 'on bad' : ''} disabled={!!ctx.busy}
                    onClick={() => edit('confirm_stack', { abandoned: [t.slug] })}>Abandoned</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="add-tool" onSubmit={(e) => { e.preventDefault(); if (adding.trim()) { void edit('missing_tools', { tools: [adding.trim()] }); setAdding(''); } }}>
        <input placeholder="Tool name" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button className="secondary" disabled={!adding.trim() || !!ctx.busy}>+ Add Shadow Tool</button>
      </form>
    </div>
  );
}

function Conf({ v, confirmed }: { v: number; confirmed: boolean }) {
  const level = confirmed ? 'confirmed' : v >= 0.75 ? 'high' : v >= 0.5 ? 'mid' : 'low';
  const tone = confirmed || level === 'high' ? 'ok' : level === 'mid' ? 'warn' : '';
  return <span className={`conf sp ${tone} ${level}`}>{confirmed ? '✓ Confirmed' : `${Math.round(v * 100)}%`}</span>;
}

// ---------------- Processes ----------------
export function ProcessesTab({ ctx }: { ctx: Ctx }) {
  const maps = ctx.state.process_maps ?? [];
  const autos = ctx.state.automations ?? [];
  if (!maps.length && !autos.length && !hasSources(ctx.state)) return <div className="empty">Ask your assistant to count the work in an app or file</div>;
  if (!maps.length && !autos.length) return <EmptyGo ctx={ctx} label="Connect a CRM, help desk or automation tool" />;
  return (
    <div className="stack-v">
      {maps.map((m) => (
        <section key={m.id} className="lane" data-map={m.kind}>
          <header><b>{m.name}</b><small>{m.kind.replace(/_/g, ' ')} · {m.items_entered_30d ?? 0} / 30 days{m.median_cycle_hours !== null ? ` · ${m.median_cycle_hours} h cycle` : ''}</small></header>
          <ol className="stages">
            {m.steps.map((s, i) => (
              <li key={s.position} className={`stage ${s.manual_touch ? 'manual' : ''} ${s.items_stuck ? 'stuck' : ''}`} style={{ '--ramp': `var(--dl-ramp-${ramp(i, m.steps.length)})` } as React.CSSProperties}>
                <span className="stage-name">{s.name}</span>
                <span className="stage-nums"><b>{s.items_open ?? 0}</b> open{s.items_stuck ? <em>{s.items_stuck} stuck</em> : null}</span>
                {s.median_dwell_hours !== null && <small>{s.median_dwell_hours} h</small>}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {autos.length > 0 && (
        <section className="autos">
          <h3>Automations</h3>
          {autos.map((a) => (
            <div key={a.id} className={`auto ${a.status}`}>
              <span className={`status sp ${STATUS[a.status]?.[0] ?? ''} ${a.status}`}>{STATUS[a.status]?.[1] ?? '○'} {a.status}</span>
              <b>{a.name}</b><small>{toolLabel(a.platform_slug)}</small>
              <span className="numcell">{a.runs_30d ?? '—'} runs · <span className={a.failed_runs_30d ? 'badnum' : ''}>{a.failed_runs_30d ?? 0} failed</span></span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/** Stages step from light grey to full ink by position (Dayline ramp 1-4). */
const ramp = (i: number, n: number) => (n <= 1 ? 4 : 1 + Math.round((i / (n - 1)) * 3));
const STATUS: Record<string, [string, string]> = { active: ['ok', '✓'], erroring: ['danger', '✕'], paused: ['warn', 'Ⅱ'], off: ['', '○'] };

function EmptyGo({ ctx, label }: { ctx: Ctx; label: string }) {
  return <div className="empty"><button className="secondary" onClick={() => ctx.setTab('sources')}>{label}</button></div>;
}

// ---------------- Interview ----------------
export function InterviewTab({ ctx }: { ctx: Ctx }) {
  const qs = ctx.state.pending_questions ?? [];
  const [values, setValues] = useState<Record<number, unknown>>({});
  const val = (q: Question) => values[q.question_number] ?? initialValue(q.answer_schema);
  const submit = () => ctx.run('Saving answers', async () => {
    const answers = qs.map((q) => ({ question_number: q.question_number, question_key: q.question_key, value: cleanValue(q.answer_schema, val(q)) }));
    const r = await call<{ rejected?: { question_number: number; reason: string }[] }>(ctx.app, 'submit_interview_answers', { audit_run_id: ctx.state.audit_run_id, answers });
    setValues({});
    await ctx.refresh();
    if (r.rejected?.length) throw new Error(r.rejected.map((x) => `Q${x.question_number}: ${x.reason}`).join(' · '));
  });
  const more = () => ctx.run('Picking questions', async () => { await call(ctx.app, 'get_next_interview_batch', { audit_run_id: ctx.state.audit_run_id }); await ctx.refresh(); });
  if (!qs.length) {
    return (
      <div className="empty">
        {ctx.state.questions_remaining > 0
          ? <button className="secondary" disabled={!!ctx.busy} onClick={more}>Next questions</button>
          : <button className="secondary" onClick={() => ctx.setTab('roadmap')}>All 10 questions used · Roadmap</button>}
      </div>
    );
  }
  return (
    <form className="stack-v" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {qs.map((q) => (
        <section key={q.question_number} className="question" data-key={q.question_key}>
          <h3><span className="qn">{q.question_number}</span>{q.question_text}</h3>
          <SchemaForm schema={q.answer_schema} value={val(q)} onChange={(v) => setValues((s) => ({ ...s, [q.question_number]: v }))} />
        </section>
      ))}
      <button className="primary" type="submit" disabled={!!ctx.busy}>Save answers</button>
    </form>
  );
}

// ---------------- Roadmap ----------------
const TARGETS = [{ id: 'native_connector', label: 'AI assistant' }, { id: 'custom_code', label: 'Code' }, { id: 'n8n', label: 'n8n' }, { id: 'make', label: 'Make' }, { id: 'zapier', label: 'Zapier' }];

export function RoadmapTab({ ctx }: { ctx: Ctx }) {
  const r = ctx.state.roadmap;
  const cur = ctx.state.workspace?.currency ?? 'USD';
  const build = (workflow_id: string, build_target?: string) => ctx.run('Building handoff', async () => {
    ctx.setHandoff(await call<Handoff>(ctx.app, 'generate_automation_handoff', { audit_run_id: ctx.state.audit_run_id, workflow_id, ...(build_target ? { build_target } : {}) }));
    await ctx.refresh();
  });
  if (!r) {
    return <div className="empty"><button className="secondary" disabled={!!ctx.busy} onClick={() => ctx.run('Building roadmap', async () => {
      ctx.setRoadmap(await call<Roadmap>(ctx.app, 'build_integration_roadmap', { audit_run_id: ctx.state.audit_run_id })); await ctx.refresh();
    })}>Build roadmap</button></div>;
  }
  const fd = (r.first_domino as RoadmapItem).workflow_id ? (r.first_domino as RoadmapItem) : null;
  const h = ctx.handoff;
  const hasHandoff = fd && (h?.workflow_id === fd.workflow_id || ctx.state.handoffs?.some((item) => item.workflow_id === fd.workflow_id));
  const rest = (xs: RoadmapItem[]) => xs.filter((i) => i.workflow_id !== fd?.workflow_id);
  return (
    <div className="stack-v">
      {fd && (
        <section className="domino" data-workflow={fd.workflow_id}>
          <div className="cost-lead"><b key={fd.monthly_cost} className="rise">{money(fd.monthly_cost, cur)}</b><small>/month</small></div>
          <div className="domino-body">
            <span className="eyebrow">First Domino</span>
            <h2>{fd.title}</h2>
            <small>{fd.cost_basis}</small>
            <div className="path">{fd.tools.map((t) => <span key={t.slug} className="chip">{t.name}</span>)}<span className="chip pattern">{fd.pattern.replace(/_/g, ' ')}</span></div>
          </div>
          <button className={hasHandoff ? 'secondary' : 'primary build'} disabled={!!ctx.busy} onClick={() => build(fd.workflow_id)}>
            {hasHandoff ? 'Rebuild handoff' : 'Build this'}
          </button>
        </section>
      )}
      {h && <HandoffView ctx={ctx} h={h} onTarget={(t) => build(h.workflow_id, t)} />}
      {!!r.broken_automations?.length && (
        <Group title="Fix first" cls="fix">
          {r.broken_automations.map((b) => (
            <div key={b.automation_id} className="item fix">
              <div className="cost-lead small"><b>{b.monthly_cost > 0 ? money(b.monthly_cost, cur) : b.status}</b>{b.monthly_cost > 0 && <small>/mo</small>}</div>
              <div><b>{b.name}</b><small>{toolLabel(b.platform)} · {b.cost_basis ?? `${b.failed_runs_30d} failed runs`}</small></div>
            </div>
          ))}
        </Group>
      )}
      {([['ready_today', 'Ready today'], ['orchestrated', 'Needs an export or a link'], ['custom_or_local_agent', 'No direct connection yet']] as const).map(([k, title]) =>
        rest(r[k]).length ? (
          <Group key={k} title={title} cls={k}>
            {rest(r[k]).map((i) => (
              <div key={i.workflow_id} className="item">
                <div className="cost-lead small">{i.cost_method === 'unpriced' ? <b className="unpriced">—</b> : <><b>{money(i.monthly_cost, cur)}</b><small>/mo</small></>}</div>
                <div className="item-body">
                  <b>{i.title}</b>
                  {i.cost_method !== 'unpriced' && <small>{i.cost_basis}</small>}
                  <small>{i.tools.map((t) => t.name).join(' + ') || 'custom'} · {i.pattern.replace(/_/g, ' ')}</small>
                </div>
                <button className="secondary small" disabled={!!ctx.busy} onClick={() => build(i.workflow_id)}>Build</button>
              </div>
            ))}
          </Group>
        ) : null)}
      <div className="exports">
        <button className="ghost" onClick={() => download(ctx, 'stacklens-roadmap.md', 'text/markdown', r.summary_markdown)}>Download .md</button>
        <button className="ghost" onClick={() => download(ctx, 'stacklens-roadmap.json', 'application/json', JSON.stringify(r, null, 2))}>Download .json</button>
      </div>
    </div>
  );
}

/** Custom tools are stored as "custom:studio_os". */
const toolLabel = (slug: string) => slug.startsWith('custom:') ? slug.slice(7).replace(/_/g, ' ') : slug;

function Group({ title, cls, children }: { title: string; cls: string; children: React.ReactNode }) {
  return <section className={`rgroup ${cls}`}><h3>{title}</h3>{children}</section>;
}

function HandoffView({ ctx, h, onTarget }: { ctx: Ctx; h: Handoff; onTarget: (t: string) => void }) {
  const [checked, setChecked] = useState<boolean[]>([]);
  const ext = h.export_format.endsWith('_json') ? 'json' : 'md';
  return (
    <section className="handoff" data-handoff={h.handoff_id}>
      <header>
        <b>{h.workflow_title}</b>
        <div className="segmented tight">
          {TARGETS.map((t) => <button key={t.id} className={h.build_target === t.id ? 'on' : ''} disabled={!!ctx.busy} onClick={() => onTarget(t.id)}>{t.label}</button>)}
        </div>
      </header>
      <div className="savings"><b key={h.expected_monthly_hours_saved} className="rise">{h.expected_monthly_hours_saved} h</b><small>/mo back</small></div>
      <ol className="shadow">
        <li className="shadow-head">{h.build_target === 'native_connector' ? `Test on ${h.shadow_test.runs_required} finished items` : `Shadow test · ${h.shadow_test.runs_required} runs · ${h.shadow_test.time_limit_hours} h`}</li>
        {h.shadow_test.checklist.map((c, i) => (
          <li key={i}><label><input type="checkbox" checked={!!checked[i]} onChange={(e) => setChecked((s) => { const n = [...s]; n[i] = e.target.checked; return n; })} />{c}</label></li>
        ))}
      </ol>
      <pre className="export"><code>{h.export_payload}</code></pre>
      <div className="exports">
        <button className="primary small" onClick={() => navigator.clipboard?.writeText(h.export_payload)}>Copy {h.build_target === 'native_connector' ? 'instructions' : h.export_format.replace(/_/g, ' ')}</button>
        <button className="ghost" onClick={() => download(ctx, `stacklens-${h.build_target}.${ext}`, ext === 'json' ? 'application/json' : 'text/markdown', h.export_payload)}>Download</button>
      </div>
    </section>
  );
}

export async function download(ctx: Ctx, name: string, mimeType: string, text: string) {
  if (ctx.app.getHostCapabilities()?.downloadFile) {
    await ctx.app.downloadFile({ contents: [{ type: 'resource', resource: { uri: `file:///${name}`, mimeType, text } }] });
    return;
  }
  await navigator.clipboard?.writeText(text);
}

export type { Tool };
