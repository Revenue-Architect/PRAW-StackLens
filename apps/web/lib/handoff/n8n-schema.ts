// The parts of n8n's workflow JSON that its importer checks (n8n packages/workflow: IWorkflowBase, INode, IConnections).
import { z } from 'zod';

const node = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  type: z.string().regex(/^(n8n-nodes-base|@n8n\/n8n-nodes-langchain)\.[A-Za-z0-9]+$/),
  typeVersion: z.number().positive(),
  position: z.tuple([z.number(), z.number()]),
  parameters: z.record(z.string(), z.unknown()),
  credentials: z.record(z.string(), z.object({ id: z.string().nullable().optional(), name: z.string() })).optional(),
  disabled: z.boolean().optional(),
  notes: z.string().optional(),
  notesInFlow: z.boolean().optional(),
  webhookId: z.string().optional(),
});
const target = z.object({ node: z.string(), type: z.literal('main'), index: z.number().int().min(0) });

export const n8nWorkflowSchema = z.object({
  name: z.string().min(1),
  nodes: z.array(node).min(1),
  connections: z.record(z.string(), z.object({ main: z.array(z.array(target)) })),
  settings: z.object({ executionOrder: z.enum(['v0', 'v1']) }).loose(),
  active: z.boolean(),
  pinData: z.record(z.string(), z.unknown()).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
}).superRefine((wf, ctx) => {
  const names = new Set<string>();
  for (const n of wf.nodes) {
    if (names.has(n.name)) ctx.addIssue({ code: 'custom', message: `Duplicate node name ${n.name}` });
    names.add(n.name);
  }
  if (new Set(wf.nodes.map((n) => n.id)).size !== wf.nodes.length) ctx.addIssue({ code: 'custom', message: 'Duplicate node id' });
  for (const [from, c] of Object.entries(wf.connections)) {
    if (!names.has(from)) ctx.addIssue({ code: 'custom', message: `Connection from unknown node ${from}` });
    for (const out of c.main) for (const t of out) if (!names.has(t.node)) ctx.addIssue({ code: 'custom', message: `Connection to unknown node ${t.node}` });
  }
  if (!wf.nodes.some((n) => /Trigger$|\.webhook$/.test(n.type))) ctx.addIssue({ code: 'custom', message: 'No trigger node' });
});
export type N8nWorkflow = z.infer<typeof n8nWorkflowSchema>;
