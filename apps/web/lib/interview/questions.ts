// The question bank. Each dimension has up to 3 questions; the planner allows 2 per dimension by default and
// rolls unused slots from dimensions already >= 0.80 to the weakest one, under the 10-question run cap.
import { z } from 'zod';
import type { Dimension } from '../db/schema';

export type PlannerView = {
  tools: { slug: string; name: string; riskTier: string; highRisk: boolean; verification: string }[];
  workflows: { key: string; title: string; hasEconomics: boolean; measuredPerMonth?: number }[];
  answeredKeys: Set<string>;
};

const RISK = z.enum(['read_only', 'human_approval', 'autonomous_safe']);
const FREQ = z.enum(['daily', 'weekly', 'biweekly', 'monthly', 'ad_hoc']);
const name = z.string().trim().min(1).max(120);

export const ANSWERS = {
  confirm_stack: z.object({
    in_use: z.array(z.string()).max(100).default([]),
    abandoned: z.array(z.string()).max(100).default([]),
    missing: z.array(name).max(30).default([]),
  }),
  missing_tools: z.object({ tools: z.array(name).max(30) }),
  seat_counts: z.object({ seats: z.record(z.string(), z.number().int().min(0).max(100000)) }),
  confirm_workflows: z.object({
    real: z.array(z.string()).max(50).default([]),
    not_real: z.array(z.string()).max(50).default([]),
  }),
  biggest_manual_work: z.object({
    items: z.array(z.object({ title: name, tools: z.array(name).max(10).default([]), frequency: FREQ.optional() })).min(1).max(3),
  }),
  handoffs: z.object({
    items: z.array(z.object({ from_tool: name, to_tool: name, what_moves: name, frequency: FREQ.optional() })).min(1).max(5),
  }),
  workflow_economics: z.object({
    items: z.array(z.object({
      workflow_key: z.string(),
      runs_per_week: z.number().min(0).max(10000).optional(),
      minutes_per_run: z.number().min(0).max(1440),
      pain: z.number().int().min(1).max(5),
    })).min(1).max(5),
  }),
  hourly_rate: z.object({ hourly_rate: z.number().min(1).max(2000), currency: z.string().length(3).optional() }),
  rework: z.object({
    items: z.array(z.object({ workflow_key: z.string(), fixes_per_month: z.number().min(0).max(10000), minutes_per_fix: z.number().min(0).max(1440) })).min(1).max(5),
  }),
  risk_tiers: z.object({ tiers: z.record(z.string(), RISK) }),
  data_rules: z.object({
    handles_personal_data: z.boolean(),
    regulations: z.array(z.enum(['gdpr', 'pipeda', 'hipaa', 'pci_dss', 'soc2', 'ccpa', 'none'])).default([]),
    never_send_to_ai: z.array(name).max(20).default([]),
  }),
  approvers: z.object({ approver: name, approval_needed_for: z.array(z.enum(['payments', 'customer_messages', 'contracts', 'record_deletes', 'pricing', 'hiring'])).default([]) }),
  delivery_surface: z.object({ surface: z.enum(['chatgpt', 'claude', 'hermes', 'inside_existing_tools']) }),
  first_domino: z.object({ workflow_key: z.string() }),
  success_metric: z.object({ metric: z.enum(['hours_saved', 'faster_response', 'fewer_errors', 'more_revenue']), target: z.string().max(120).optional() }),
} as const;

export type QuestionKey = keyof typeof ANSWERS;

export type QuestionDef = {
  key: QuestionKey;
  dimension: Dimension;
  adminOnly?: boolean;
  /** Whether this question can be asked now (dependencies and data available). */
  available: (v: PlannerView) => boolean;
  text: (v: PlannerView) => string;
  /** JSON Schema the host renders as a form; built from the run's own tools and workflows. */
  schema: (v: PlannerView) => Record<string, unknown>;
};

const list = (items: string[]) => items.slice(0, 12).join(', ');
const toolEnum = (v: PlannerView, filter: (t: PlannerView['tools'][number]) => boolean = () => true) =>
  v.tools.filter(filter).map((t) => t.slug);
/** Tool keys plus their display names, for record-shaped answers (one row per tool). */
const toolKeys = (v: PlannerView, filter: (t: PlannerView['tools'][number]) => boolean) => {
  const ts = v.tools.filter(filter);
  return { 'x-keys': ts.map((t) => t.slug), 'x-key-labels': ts.map((t) => t.name) };
};
const wfEnum = (v: PlannerView) => v.workflows.map((w) => w.key);
// Stored as jsonb, which reorders object keys, so each object level carries its field order in x-order.
const withOrder = (n: any): any => {
  if (!n || typeof n !== 'object') return n;
  if (Array.isArray(n)) return n.map(withOrder);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) out[k] = withOrder(v);
  if (n.properties && typeof n.properties === 'object') out['x-order'] = Object.keys(n.properties);
  return out;
};
const json = (s: z.ZodType) => withOrder(z.toJSONSchema(s, { io: 'input' })) as Record<string, unknown>;
const withEnum = (schema: Record<string, unknown>, path: string[], values: string[], labels?: string[]) => {
  let node = schema as Record<string, any>;
  for (const p of path) node = node[p];
  if (values.length) { node.enum = values; if (labels) node['x-labels'] = labels; }
  return schema;
};

export const BANK: QuestionDef[] = [
  {
    key: 'confirm_stack', dimension: 'software',
    // Only tools nobody has confirmed or dropped yet are worth a question; the enum stays full so panel edits validate.
    available: (v) => v.tools.some((t) => t.verification === 'unverified'),
    text: (v) => `I found these tools: ${list(v.tools.filter((t) => t.verification === 'unverified').map((t) => t.name))}. Which does the business use today, which were dropped, and what's missing?`,
    schema: (v) => {
      const s = withEnum(withEnum(json(ANSWERS.confirm_stack), ['properties', 'in_use', 'items'], toolEnum(v), v.tools.map((t) => t.name)),
        ['properties', 'abandoned', 'items'], toolEnum(v), v.tools.map((t) => t.name));
      // The panel offers only the undecided tools as chips; x-show narrows the controls, not what validates.
      const open = toolEnum(v, (t) => t.verification === 'unverified');
      for (const k of ['in_use', 'abandoned']) (s.properties as Record<string, Record<string, unknown>>)[k]['x-show'] = open;
      return s;
    },
  },
  {
    key: 'missing_tools', dimension: 'software',
    available: () => true,
    text: () => 'Which other tools does the team rely on, including spreadsheets, shared inboxes and anything only one person uses?',
    schema: () => json(ANSWERS.missing_tools),
  },
  {
    key: 'seat_counts', dimension: 'software',
    available: (v) => v.tools.some((t) => t.verification !== 'abandoned'),
    text: () => 'Roughly how many people use each of these tools?',
    schema: (v) => ({ ...json(ANSWERS.seat_counts), ...toolKeys(v, (t) => t.verification !== 'abandoned') }),
  },
  {
    key: 'confirm_workflows', dimension: 'workflows',
    available: (v) => v.workflows.length > 0,
    text: (v) => `These look like recurring work: ${list(v.workflows.map((w) => w.title))}. Which are real and frequent?`,
    schema: (v) => withEnum(withEnum(json(ANSWERS.confirm_workflows), ['properties', 'real', 'items'], wfEnum(v), v.workflows.map((w) => w.title)),
      ['properties', 'not_real', 'items'], wfEnum(v), v.workflows.map((w) => w.title)),
  },
  {
    key: 'biggest_manual_work', dimension: 'workflows',
    available: () => true,
    text: () => 'What repetitive work eats the most team time each week? Name up to 3, with the tools involved.',
    schema: () => json(ANSWERS.biggest_manual_work),
  },
  {
    key: 'handoffs', dimension: 'workflows',
    available: () => true,
    text: () => 'Where does someone copy information from one tool into another by hand?',
    schema: () => json(ANSWERS.handoffs),
  },
  {
    key: 'workflow_economics', dimension: 'impact',
    available: (v) => v.workflows.length > 0,
    text: (v) => {
      const top = v.workflows.slice(0, 3);
      const measured = top.filter((w) => w.measuredPerMonth);
      const asked = top.filter((w) => !w.measuredPerMonth);
      return [
        measured.length ? `We counted ${list(measured.map((w) => `${w.title} (${w.measuredPerMonth} a month)`))}: how many minutes does each one take a person, and how painful is it (1-5)?` : '',
        asked.length ? `For ${list(asked.map((w) => w.title))}: how many times a week does each happen, how many minutes does each take, and how painful is it (1-5)?` : '',
      ].filter(Boolean).join(' ');
    },
    schema: (v) => ({
      ...withEnum(json(ANSWERS.workflow_economics), ['properties', 'items', 'items', 'properties', 'workflow_key'],
        v.workflows.slice(0, 5).map((w) => w.key), v.workflows.slice(0, 5).map((w) => w.title)),
      // Workflows whose runs were counted by a scan: the form asks only for minutes and pain.
      'x-measured': v.workflows.slice(0, 5).filter((w) => w.measuredPerMonth).map((w) => w.key),
    }),
  },
  {
    key: 'hourly_rate', dimension: 'impact', adminOnly: true,
    available: () => true,
    text: () => 'What does an hour of staff time cost the business, fully loaded (wages plus overhead)?',
    schema: () => json(ANSWERS.hourly_rate),
  },
  {
    key: 'rework', dimension: 'impact',
    available: (v) => v.workflows.length > 0,
    text: () => 'How often do mistakes in these workflows need fixing, and how long does each fix take?',
    schema: (v) => withEnum(json(ANSWERS.rework), ['properties', 'items', 'items', 'properties', 'workflow_key'],
      v.workflows.slice(0, 5).map((w) => w.key), v.workflows.slice(0, 5).map((w) => w.title)),
  },
  {
    key: 'risk_tiers', dimension: 'governance', adminOnly: true,
    available: (v) => v.tools.some((t) => t.highRisk && t.verification !== 'abandoned'),
    text: (v) => `How much may an AI do in ${list(v.tools.filter((t) => t.highRisk && t.verification !== 'abandoned').map((t) => t.name))}? Read only, write after a person approves, or write on its own?`,
    schema: (v) => ({ ...json(ANSWERS.risk_tiers), ...toolKeys(v, (t) => t.highRisk && t.verification !== 'abandoned') }),
  },
  {
    key: 'data_rules', dimension: 'governance', adminOnly: true,
    available: () => true,
    text: () => 'Does the business handle personal or regulated data, and is there anything that must never be sent to an AI?',
    schema: () => json(ANSWERS.data_rules),
  },
  {
    key: 'approvers', dimension: 'governance', adminOnly: true,
    available: () => true,
    text: () => 'Who approves automated actions, and which actions always need approval?',
    schema: () => json(ANSWERS.approvers),
  },
  {
    key: 'delivery_surface', dimension: 'deployment',
    available: () => true,
    text: () => 'Where should the team use the first automation: in ChatGPT, Claude, Hermes, or running quietly inside the tools you already use?',
    schema: () => json(ANSWERS.delivery_surface),
  },
  {
    key: 'first_domino', dimension: 'deployment',
    available: (v) => v.workflows.some((w) => w.hasEconomics) || (v.answeredKeys.has('workflow_economics') && v.workflows.length > 0),
    text: () => 'Which workflow should we automate first?',
    schema: (v) => withEnum(json(ANSWERS.first_domino), ['properties', 'workflow_key'], wfEnum(v), v.workflows.map((w) => w.title)),
  },
  {
    key: 'success_metric', dimension: 'deployment',
    available: () => true,
    text: () => 'How will you know the first automation worked?',
    schema: () => json(ANSWERS.success_metric),
  },
];

export const byKey = new Map(BANK.map((q) => [q.key, q]));
export const ADMIN_ONLY_KEYS = new Set(BANK.filter((q) => q.adminOnly).map((q) => q.key));
