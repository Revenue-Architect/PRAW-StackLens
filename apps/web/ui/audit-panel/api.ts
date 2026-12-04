// Panel ↔ server. Every action is a StackLens tool call proxied by the host (callServerTool).
import type { App } from '@modelcontextprotocol/ext-apps';

export type Scores = { software: number; workflows: number; impact: number; governance: number; deployment: number };
export type Source = { provider: string; name: string; kind: 'tools' | 'processes' | 'automations'; level: 'personal' | 'admin'; reach: string; configured: boolean; connected: boolean; last_scanned_at: string | null };
export type Tool = { slug: string; name: string; category: string; confidence: number; verification: 'unverified' | 'confirmed' | 'abandoned'; seat_count: number | null; source: string; risk_tier: string; members_seen: number };
export type Question = { question_number: number; dimension: string; question_key: string; question_text: string; answer_schema: Record<string, any> };
export type Step = { position: number; name: string; items_open: number | null; items_stuck: number | null; median_dwell_hours: number | null; manual_touch: boolean | null };
export type ProcessMap = { id: string; kind: string; name: string; source_tool_slug: string; items_entered_30d: number | null; median_cycle_hours: number | null; steps: Step[] };
export type Automation = { id: string; platform_slug: string; name: string; status: 'active' | 'paused' | 'erroring' | 'unknown'; runs_30d: number | null; failed_runs_30d: number | null };
export type RoadmapItem = {
  workflow_id: string; workflow_key: string; title: string; tier: 'ready_today' | 'orchestrated' | 'custom_or_local_agent'; monthly_cost: number; monthly_hours: number;
  cost_method: string; cost_confidence: number; cost_basis: string; pattern: string; tools: { slug: string; name: string; path: string; via?: string }[];
};
export type Roadmap = {
  audit_run_id: string; first_domino: RoadmapItem | Record<string, never>; ready_today: RoadmapItem[]; orchestrated: RoadmapItem[]; custom_or_local_agent: RoadmapItem[];
  broken_automations?: { automation_id: string; name: string; platform: string; status: string; failed_runs_30d: number; monthly_cost: number; cost_basis?: string }[];
  summary_markdown: string;
};
export type Handoff = {
  handoff_id: string; workflow_id: string; workflow_title: string; build_target: string; export_format: string; export_payload: string; summary_markdown: string;
  expected_monthly_hours_saved: number; expected_monthly_cost_saved: number;
  shadow_test: { runs_required: number; time_limit_hours: number; pass_criteria: string; checklist: string[] };
};
export type PanelState = {
  audit_run_id: string | null; status: string; confidence_scores: Scores; questions_asked: number; questions_remaining: number; initial_tab?: string;
  workspace?: { name: string; currency: string; rate_set: boolean }; me?: { role: string; can_admin: boolean };
  members?: { name: string; role: string; joined: boolean }[]; sources?: Source[]; tools?: Tool[]; pending_questions?: Question[];
  process_maps?: ProcessMap[]; automations?: Automation[]; roadmap?: Roadmap | null;
  handoffs?: { handoff_id: string; workflow_id: string; build_target: string; status: string }[];
};

export class ToolError extends Error {}

export async function call<T = any>(app: App, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await app.callServerTool({ name, arguments: args });
  if (r.isError) throw new ToolError((r.content?.find((c: any) => c.type === 'text') as any)?.text ?? `${name} failed`);
  return (r.structuredContent ?? {}) as T;
}

export const isPanelState = (x: any): x is PanelState => !!x && typeof x === 'object' && 'questions_remaining' in x && 'confidence_scores' in x && ('sources' in x || x.status === 'no_audit');
export const isRoadmap = (x: any): x is Roadmap => !!x && typeof x === 'object' && 'ready_today' in x && 'orchestrated' in x;
export const isProcessMap = (x: any): boolean => !!x && typeof x === 'object' && 'process_maps' in x && !('confidence_scores' in x);
export const isHandoff = (x: any): x is Handoff => !!x && typeof x === 'object' && 'handoff_id' in x && 'export_payload' in x;
