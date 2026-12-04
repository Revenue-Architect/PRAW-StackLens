// Helpdesk queues -> process maps (one per queue/team/project), plus native helpdesk automations.
import { ReadOnlyClient } from '../connectors/allowlist';
import type { Actor, ProcessItem, StageDef, StageVisit } from '../process/math';
import { emptyBusiness, type BusinessSignals, type ScanCtx } from './business-types';

const DAY = 86400000;
const MAX_TICKETS = 5000;
const MIN = 60000;

/** Support lifecycle shared by Zendesk and Intercom: assignment, first reply, resolution. */
export const SUPPORT_STAGES: StageDef[] = [
  { id: 'new', name: 'New, not assigned' },
  { id: 'awaiting_reply', name: 'Waiting for first reply' },
  { id: 'working', name: 'Being worked' },
  { id: 'solved', name: 'Solved', terminal: true },
];

export function supportVisits(created: Date, assigned: Date | null, firstReply: Date | null, solved: Date | null, assignedBy: Actor): StageVisit[] {
  const v: StageVisit[] = [{ stage: 'new', enteredAt: created, by: 'unknown' }];
  if (assigned && assigned >= created) v.push({ stage: 'awaiting_reply', enteredAt: assigned, by: assignedBy });
  if (firstReply && firstReply >= created) v.push({ stage: 'working', enteredAt: firstReply, by: 'person' });
  if (solved && solved >= created) v.push({ stage: 'solved', enteredAt: solved, by: 'person' });
  return v;
}

// ---------- Zendesk ----------
export function zendeskClient(token: string, subdomain: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(subdomain)) throw new Error('invalid Zendesk subdomain');
  return new ReadOnlyClient('zendesk', `https://${subdomain}.zendesk.com`, { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/api\/v2\/incremental\/tickets\/cursor\.json$/ },
    { method: 'GET', path: /^\/api\/v2\/groups\.json$/ },
    { method: 'GET', path: /^\/api\/v2\/(triggers|automations)\.json$/ },
  ]);
}

type ZdMetric = { created_at?: string; initially_assigned_at?: string | null; solved_at?: string | null; reply_time_in_minutes?: { calendar?: number | null } };
type ZdTicket = { id: number; group_id: number | null; status: string; created_at: string; via?: { channel?: string }; metric_set?: ZdMetric };

export async function scanZendesk(c: ScanCtx, client = zendeskClient(c.accessToken, c.extra.subdomain)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const groups = new Map(((await client.get<{ groups: { id: number; name: string }[] }>('/api/v2/groups.json')).groups ?? []).map((g) => [g.id, g.name]));
  const tickets: ZdTicket[] = [];
  let cursor: string | undefined;
  const start = Math.floor((c.now.getTime() - 90 * DAY) / 1000);
  while (tickets.length < MAX_TICKETS) {
    const r = await client.get<{ tickets: ZdTicket[]; after_cursor?: string; end_of_stream?: boolean }>('/api/v2/incremental/tickets/cursor.json',
      cursor ? { cursor, include: 'metric_sets' } : { start_time: start, include: 'metric_sets' });
    tickets.push(...(r.tickets ?? []));
    if (r.end_of_stream || !r.after_cursor || (c.deadline && Date.now() > c.deadline)) break;
    cursor = r.after_cursor;
  }
  const byGroup = new Map<string, ProcessItem[]>();
  for (const t of tickets) {
    if (t.status === 'deleted') continue;
    const m = t.metric_set ?? {};
    const created = new Date(t.created_at);
    const assigned = m.initially_assigned_at ? new Date(m.initially_assigned_at) : null;
    const reply = m.reply_time_in_minutes?.calendar != null ? new Date(created.getTime() + m.reply_time_in_minutes.calendar * MIN) : null;
    const solved = m.solved_at && (t.status === 'solved' || t.status === 'closed') ? new Date(m.solved_at) : null;
    const key = String(t.group_id ?? 'none');
    const list = byGroup.get(key) ?? [];
    list.push({ id: String(t.id), visits: supportVisits(created, assigned, reply, solved, 'unknown'), closedAt: solved });
    byGroup.set(key, list);
  }
  for (const [g, items] of byGroup) {
    out.maps.push({ kind: 'ticket_queue', sourceToolSlug: 'zendesk', externalId: `group:${g}`, name: g === 'none' ? 'Unassigned queue' : groups.get(Number(g)) ?? `Group ${g}`, stages: SUPPORT_STAGES, items });
  }
  for (const kind of ['triggers', 'automations'] as const) {
    const r = await client.get<Record<string, { id: number; title: string; active: boolean }[]>>(`/api/v2/${kind}.json`);
    for (const a of r[kind] ?? []) out.automations.push({ platformSlug: 'zendesk', externalId: `${kind}:${a.id}`, name: a.title, status: a.active ? 'active' : 'paused', apps: ['zendesk'], runs30d: null, failedRuns30d: null, lastRunAt: null });
  }
  if (tickets.length >= MAX_TICKETS) out.warnings.push(`Zendesk: measured the first ${MAX_TICKETS.toLocaleString('en-US')} tickets of the last 90 days.`);
  return out;
}

// ---------- Intercom ----------
export function intercomClient(token: string) {
  return new ReadOnlyClient('intercom', 'https://api.intercom.io', { authorization: `Bearer ${token}`, 'intercom-version': '2.11' }, [
    { method: 'POST', path: /^\/conversations\/search$/ },
    { method: 'GET', path: /^\/teams$/ },
  ]);
}

type IcConv = { id: string; created_at: number; state: string; team_assignee_id?: string | number | null;
  statistics?: { first_assignment_at?: number | null; first_admin_reply_at?: number | null; last_close_at?: number | null } };

export async function scanIntercom(c: ScanCtx, client = intercomClient(c.accessToken)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const teams = new Map(((await client.get<{ teams: { id: string; name: string }[] }>('/teams')).teams ?? []).map((t) => [String(t.id), t.name]));
  const convs: IcConv[] = [];
  let starting_after: string | undefined;
  while (convs.length < MAX_TICKETS) {
    const r = await client.post<{ conversations: IcConv[]; pages?: { next?: { starting_after?: string } } }>('/conversations/search', {
      query: { field: 'updated_at', operator: '>', value: Math.floor((c.now.getTime() - 90 * DAY) / 1000) },
      pagination: { per_page: 150, ...(starting_after ? { starting_after } : {}) },
    });
    convs.push(...(r.conversations ?? []));
    starting_after = r.pages?.next?.starting_after;
    if (!starting_after || (c.deadline && Date.now() > c.deadline)) break;
  }
  const s = (n?: number | null) => (n ? new Date(n * 1000) : null);
  const byTeam = new Map<string, ProcessItem[]>();
  for (const cv of convs) {
    const st = cv.statistics ?? {};
    const closed = cv.state === 'closed' ? s(st.last_close_at) : null;
    const key = String(cv.team_assignee_id ?? 'none');
    const list = byTeam.get(key) ?? [];
    list.push({ id: cv.id, visits: supportVisits(new Date(cv.created_at * 1000), s(st.first_assignment_at), s(st.first_admin_reply_at), closed, 'unknown'), closedAt: closed });
    byTeam.set(key, list);
  }
  for (const [t, items] of byTeam) out.maps.push({ kind: 'ticket_queue', sourceToolSlug: 'intercom', externalId: `team:${t}`, name: t === 'none' ? 'Unassigned inbox' : teams.get(t) ?? `Team ${t}`, stages: SUPPORT_STAGES, items });
  return out;
}

// ---------- Jira ----------
export function jiraClient(token: string, cloudId: string) {
  if (!/^[a-f0-9-]{36}$/i.test(cloudId)) throw new Error('invalid Jira cloud id');
  return new ReadOnlyClient('jira', `https://api.atlassian.com/ex/jira/${cloudId}`, { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/rest\/api\/3\/search\/jql$/ },
  ]);
}

type JiraIssue = { id: string; fields: { created: string; resolutiondate?: string | null; status: { id: string; name: string; statusCategory: { key: string } };
  project: { id: string; key: string; name: string; projectTypeKey?: string } };
  changelog?: { histories: { created: string; author?: { accountType?: string }; items: { field: string; from?: string; fromString?: string; to?: string; toString?: string }[] }[] } };

const CAT_ORDER: Record<string, number> = { new: 0, indeterminate: 1, done: 2 };

export async function scanJira(c: ScanCtx, client = jiraClient(c.accessToken, c.extra.cloud_id)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const issues: JiraIssue[] = [];
  let nextPageToken: string | undefined;
  while (issues.length < MAX_TICKETS) {
    const r = await client.get<{ issues: JiraIssue[]; nextPageToken?: string }>('/rest/api/3/search/jql', {
      jql: 'updated >= -90d ORDER BY updated DESC', expand: 'changelog', fields: 'status,project,created,resolutiondate', maxResults: 100, nextPageToken,
    });
    issues.push(...(r.issues ?? []));
    nextPageToken = r.nextPageToken;
    if (!nextPageToken || (c.deadline && Date.now() > c.deadline)) break;
  }
  const projects = new Map<string, { p: JiraIssue['fields']['project']; statuses: Map<string, { name: string; cat: string; first: number }>; items: ProcessItem[] }>();
  for (const is of issues) {
    const pr = projects.get(is.fields.project.id) ?? { p: is.fields.project, statuses: new Map(), items: [] as ProcessItem[] };
    const st = is.fields.status;
    const hist = (is.changelog?.histories ?? []).flatMap((h) => h.items.filter((i) => i.field === 'status').map((i) => ({ h, i })))
      .sort((a, b) => Date.parse(a.h.created) - Date.parse(b.h.created));
    const visits: StageVisit[] = [];
    const firstStatus = hist[0]?.i.from ?? st.id;
    visits.push({ stage: firstStatus, enteredAt: new Date(is.fields.created), by: 'unknown' });
    if (!pr.statuses.has(firstStatus)) pr.statuses.set(firstStatus, { name: hist[0]?.i.fromString ?? st.name, cat: hist[0] ? 'new' : st.statusCategory.key, first: 0 });
    for (const { h, i } of hist) {
      visits.push({ stage: i.to!, enteredAt: new Date(h.created), by: h.author?.accountType === 'app' ? 'automation' : h.author?.accountType === 'atlassian' ? 'person' : 'unknown' });
      if (!pr.statuses.has(i.to!)) pr.statuses.set(i.to!, { name: i.toString ?? i.to!, cat: i.to === st.id ? st.statusCategory.key : 'indeterminate', first: pr.statuses.size });
    }
    const cur = pr.statuses.get(st.id);
    if (cur) cur.cat = st.statusCategory.key; else pr.statuses.set(st.id, { name: st.name, cat: st.statusCategory.key, first: pr.statuses.size });
    pr.items.push({ id: is.id, visits, closedAt: st.statusCategory.key === 'done' ? new Date(is.fields.resolutiondate ?? hist[hist.length - 1]?.h.created ?? is.fields.created) : null });
    projects.set(is.fields.project.id, pr);
  }
  for (const [, pr] of projects) {
    const stages = [...pr.statuses.entries()].sort((a, b) => (CAT_ORDER[a[1].cat] ?? 1) - (CAT_ORDER[b[1].cat] ?? 1) || a[1].first - b[1].first)
      .map(([id, s]) => ({ id, name: s.name, terminal: s.cat === 'done' }));
    out.maps.push({ kind: pr.p.projectTypeKey === 'service_desk' ? 'ticket_queue' : 'project_board', sourceToolSlug: 'jira', externalId: pr.p.id, name: `${pr.p.name} (${pr.p.key})`, stages, items: pr.items });
  }
  return out;
}
