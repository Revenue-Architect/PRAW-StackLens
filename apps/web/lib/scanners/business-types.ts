import type { MapMetrics, ProcessItem, StageDef } from '../process/math';

export type ProcessKind = 'crm_pipeline' | 'ticket_queue' | 'approval_chain' | 'project_board';
export type ProcessMapInput = { kind: ProcessKind; sourceToolSlug: string; externalId: string; name: string; stages: StageDef[]; items: ProcessItem[];
  /** Already counted by the host agent; skips measuring items. */ metrics?: MapMetrics };
export type AutomationInput = {
  platformSlug: string; externalId: string; name: string; status: 'active' | 'paused' | 'erroring' | 'unknown';
  /** App names or slugs from the automation's steps; mapped to catalog slugs by the writer. */ apps: string[];
  runs30d: number | null; failedRuns30d: number | null; lastRunAt: Date | null;
};
/** One third-party app seen in an admin inventory (Google token grants, Entra enterprise apps). */
export type AppGrantInput = { name: string; key: string; userEmails: string[]; departments: string[]; lastUsed: Date | null; source: string };
export type BusinessSignals = { maps: ProcessMapInput[]; automations: AutomationInput[]; apps: AppGrantInput[]; vendorNames: string[]; warnings: string[] };
export const emptyBusiness = (): BusinessSignals => ({ maps: [], automations: [], apps: [], vendorNames: [], warnings: [] });
export type ScanCtx = { accessToken: string; extra: Record<string, string>; now: Date; lookbackDays: number; deadline?: number };
