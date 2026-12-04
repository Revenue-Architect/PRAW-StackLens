// Drizzle mirror of docs/DATABASE-SCHEMA.sql.
// The SQL file is the source of truth (it carries CHECK constraints and triggers);
// tests/db/schema-drift.test.ts fails if this file and the live database disagree.
import {
  pgTable, text, uuid, timestamp, jsonb, integer, numeric, boolean, char, customType, unique,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();
const updated = () => ts('updated_at').notNull().defaultNow();

export type ConfidenceScores = {
  software: number; workflows: number; impact: number; governance: number; deployment: number;
};

// ---- Authorization server ----------------------------------------------------
export const users = pgTable('users', {
  sub: text('sub').primaryKey(),
  upstreamIssuer: text('upstream_issuer').notNull(),
  upstreamSubject: text('upstream_subject').notNull(),
  email: text('email'),
  displayName: text('display_name'),
  createdAt: created(),
}, (t) => [unique().on(t.upstreamIssuer, t.upstreamSubject)]);

export const loginSessions = pgTable('login_sessions', {
  sessionHash: text('session_hash').primaryKey(),
  userSub: text('user_sub').notNull().references(() => users.sub, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  createdAt: created(),
});

export const oauthClients = pgTable('oauth_clients', {
  clientId: text('client_id').primaryKey(),
  registrationType: text('registration_type').$type<'dcr' | 'cimd'>().notNull(),
  clientName: text('client_name'),
  redirectUris: text('redirect_uris').array().notNull(),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  metadataFetchedAt: ts('metadata_fetched_at'),
  createdAt: created(),
});

export const oauthAuthorizationCodes = pgTable('oauth_authorization_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClients.clientId, { onDelete: 'cascade' }),
  userSub: text('user_sub').notNull().references(() => users.sub, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  scope: text('scope').notNull().default(''),
  resource: text('resource').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: created(),
});

export const oauthRefreshTokens = pgTable('oauth_refresh_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClients.clientId, { onDelete: 'cascade' }),
  userSub: text('user_sub').notNull().references(() => users.sub, { onDelete: 'cascade' }),
  scope: text('scope').notNull().default(''),
  resource: text('resource').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  replacedByHash: text('replaced_by_hash'),
  createdAt: created(),
});

// ---- Workspace graph -----------------------------------------------------------
export const workspaces = pgTable('workspaces', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerSub: text('owner_sub').notNull().unique(),
  displayName: text('display_name'),
  defaultHourlyRate: numeric('default_hourly_rate', { precision: 8, scale: 2 }),
  currency: char('currency', { length: 3 }).notNull().default('USD'),
  primaryHost: text('primary_host').$type<'chatgpt' | 'claude' | 'hermes'>().notNull().default('chatgpt'),
  createdAt: created(),
});

export type MemberRole = 'owner' | 'admin' | 'member';
export const workspaceMembers = pgTable('workspace_members', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  memberSub: text('member_sub'),
  inviteTokenHash: text('invite_token_hash').unique(),
  displayName: text('display_name'),
  role: text('role').$type<MemberRole>().notNull().default('member'),
  department: text('department'),
  hourlyRate: numeric('hourly_rate', { precision: 8, scale: 2 }),
  invitedAt: ts('invited_at').notNull().defaultNow(),
  joinedAt: ts('joined_at'),
}, (t) => [unique().on(t.workspaceId, t.memberSub)]);

export type AuditStatus = 'initialized' | 'scanning' | 'interviewing' | 'completed' | 'failed';
export const auditRuns = pgTable('audit_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  status: text('status').$type<AuditStatus>().notNull().default('initialized'),
  scope: text('scope').$type<'personal' | 'business'>().notNull().default('business'),
  confidenceScores: jsonb('confidence_scores').$type<ConfidenceScores>().notNull()
    .default({ software: 0, workflows: 0, impact: 0, governance: 0, deployment: 0 }),
  questionsAsked: integer('questions_asked').notNull().default(0),
  agentContextJson: jsonb('agent_context_json').$type<Record<string, unknown>>().notNull().default({}),
  governanceRulesJson: jsonb('governance_rules_json').$type<Record<string, unknown>>().notNull().default({}),
  deploymentPrefsJson: jsonb('deployment_prefs_json').$type<Record<string, unknown>>().notNull().default({}),
  roadmapJson: jsonb('roadmap_json').$type<Record<string, unknown>>(),
  summaryMarkdown: text('summary_markdown'),
  createdAt: created(),
  updatedAt: updated(),
});

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
export const mcpTasks = pgTable('mcp_tasks', {
  taskId: text('task_id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').notNull().references(() => workspaceMembers.id, { onDelete: 'cascade' }),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  toolName: text('tool_name').notNull(),
  status: text('status').$type<TaskStatus>().notNull(),
  statusMessage: text('status_message'),
  inputRequests: jsonb('input_requests').$type<Record<string, unknown>>(),
  resultPayload: jsonb('result_payload').$type<Record<string, unknown>>(),
  errorPayload: jsonb('error_payload').$type<{ code: number; message: string; data?: unknown }>(),
  pollIntervalMs: integer('poll_interval_ms').notNull().default(2500),
  expiresAt: ts('expires_at').notNull(),
  createdAt: created(),
  updatedAt: updated(),
});

export const connectorGrants = pgTable('connector_grants', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  grantedByMemberId: uuid('granted_by_member_id').notNull().references(() => workspaceMembers.id, { onDelete: 'cascade' }),
  scanLevel: text('scan_level').$type<'personal' | 'admin'>().notNull().default('personal'),
  authMethod: text('auth_method').$type<'oauth' | 'api_key'>().notNull().default('oauth'),
  scopes: text('scopes').array().notNull(),
  readOnlyEnforcedBy: text('read_only_enforced_by').$type<'provider_scope' | 'app_allowlist'>().notNull().default('provider_scope'),
  accessTokenEnc: bytea('access_token_enc').notNull(),
  refreshTokenEnc: bytea('refresh_token_enc'),
  expiresAt: ts('expires_at'),
  lastScannedAt: ts('last_scanned_at'),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [unique().on(t.workspaceId, t.provider, t.grantedByMemberId, t.scanLevel)]);

export const uploadTokens = pgTable('upload_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').notNull().references(() => workspaceMembers.id, { onDelete: 'cascade' }),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  purpose: text('purpose').$type<'chatgpt_export' | 'automation_history_csv'>().notNull().default('chatgpt_export'),
  usedAt: ts('used_at'),
  expiresAt: ts('expires_at').notNull(),
  createdAt: created(),
});

export const integrationCatalog = pgTable('integration_catalog', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  vendorDomains: text('vendor_domains').array().notNull(),
  category: text('category').notNull(),
  officialMcpUrl: text('official_mcp_url'),
  chatgptConnectorAvailable: boolean('chatgpt_connector_available').notNull().default(false),
  claudeConnectorAvailable: boolean('claude_connector_available').notNull().default(false),
  hermesSkillOrMcp: text('hermes_skill_or_mcp'),
  managedAggregatorOptions: text('managed_aggregator_options').array().notNull().default([]),
  webhookSupport: boolean('webhook_support').notNull().default(false),
  apiAuthType: text('api_auth_type').notNull(),
  readCapabilities: text('read_capabilities').array().notNull().default([]),
  writeCapabilities: text('write_capabilities').array().notNull().default([]),
  recommendedGuardrail: text('recommended_guardrail').notNull(),
  verifiedAt: ts('verified_at'),
  updatedAt: updated(),
});

export type RiskTier = 'read_only' | 'human_approval' | 'autonomous_safe' | 'review_required';
export type SourceHost = 'chatgpt' | 'cloud_oauth' | 'admin_scan' | 'automation_platform' | 'chatgpt_export' | 'claude' | 'hermes' | 'interview';

export const discoveredTools = pgTable('discovered_tools', {
  id: uuid('id').primaryKey().defaultRandom(),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  canonicalSlug: text('canonical_slug').notNull(),
  seatCount: integer('seat_count'),
  observedMemberIds: uuid('observed_member_ids').array().notNull().default([]),
  displayName: text('display_name').notNull(),
  category: text('category').notNull(),
  sourceHost: text('source_host').$type<SourceHost>().notNull(),
  evidenceSignals: jsonb('evidence_signals').$type<Record<string, unknown>>().notNull().default({}),
  confidence: numeric('confidence', { precision: 3, scale: 2 }).notNull(),
  verificationStatus: text('verification_status').$type<'unverified' | 'confirmed' | 'abandoned'>().notNull().default('unverified'),
  riskTier: text('risk_tier').$type<RiskTier>().notNull().default('review_required'),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [unique().on(t.auditRunId, t.canonicalSlug)]);

export const discoveredWorkflows = pgTable('discovered_workflows', {
  id: uuid('id').primaryKey().defaultRandom(),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  workflowKey: text('workflow_key').notNull(),
  processMapId: uuid('process_map_id'),
  ownerMemberId: uuid('owner_member_id').references(() => workspaceMembers.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  triggerPattern: text('trigger_pattern').notNull(),
  involvedToolSlugs: text('involved_tool_slugs').array().notNull().default([]),
  estimatedFrequency: text('estimated_frequency').$type<'daily' | 'weekly' | 'biweekly' | 'monthly' | 'ad_hoc'>(),
  weeklyHoursEst: numeric('weekly_hours_est', { precision: 5, scale: 2 }),
  painScore: integer('pain_score'),
  riskTier: text('risk_tier').$type<RiskTier>().notNull().default('review_required'),
  sourceHost: text('source_host').$type<SourceHost>().notNull(),
  evidenceSummary: text('evidence_summary').notNull(),
  signalCount: integer('signal_count').notNull().default(1),
  confidence: numeric('confidence', { precision: 3, scale: 2 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [unique().on(t.auditRunId, t.workflowKey)]);

export const automationInventory = pgTable('automation_inventory', {
  id: uuid('id').primaryKey().defaultRandom(),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  platformSlug: text('platform_slug').notNull(),
  externalId: text('external_id').notNull(),
  name: text('name').notNull(),
  triggerToolSlug: text('trigger_tool_slug'),
  actionToolSlugs: text('action_tool_slugs').array().notNull().default([]),
  status: text('status').$type<'active' | 'paused' | 'erroring' | 'unknown'>().notNull(),
  runs30d: integer('runs_30d'),
  failedRuns30d: integer('failed_runs_30d'),
  lastRunAt: ts('last_run_at'),
  ownerMemberId: uuid('owner_member_id').references(() => workspaceMembers.id, { onDelete: 'set null' }),
  source: text('source').$type<'api' | 'history_upload' | 'interview'>().notNull(),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [unique().on(t.auditRunId, t.platformSlug, t.externalId)]);

export const processMaps = pgTable('process_maps', {
  id: uuid('id').primaryKey().defaultRandom(),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'crm_pipeline' | 'ticket_queue' | 'approval_chain' | 'project_board'>().notNull(),
  sourceToolSlug: text('source_tool_slug').notNull(),
  externalId: text('external_id').notNull(),
  name: text('name').notNull(),
  itemsEntered30d: integer('items_entered_30d'),
  itemsCompleted30d: integer('items_completed_30d'),
  medianCycleHours: numeric('median_cycle_hours', { precision: 8, scale: 2 }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => [unique().on(t.auditRunId, t.sourceToolSlug, t.externalId)]);

export const processSteps = pgTable('process_steps', {
  id: uuid('id').primaryKey().defaultRandom(),
  processMapId: uuid('process_map_id').notNull().references(() => processMaps.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  name: text('name').notNull(),
  itemsOpen: integer('items_open'),
  itemsStuck: integer('items_stuck'),
  medianDwellHours: numeric('median_dwell_hours', { precision: 8, scale: 2 }),
  manualTouch: boolean('manual_touch'),
  automatedBy: uuid('automated_by').references(() => automationInventory.id, { onDelete: 'set null' }),
  handoffRole: text('handoff_role'),
}, (t) => [unique().on(t.processMapId, t.position)]);

export const workflowCostEstimates = pgTable('workflow_cost_estimates', {
  id: uuid('id').primaryKey().defaultRandom(),
  workflowId: uuid('workflow_id').notNull().unique().references(() => discoveredWorkflows.id, { onDelete: 'cascade' }),
  method: text('method').$type<'measured_volume' | 'self_reported' | 'blended'>().notNull(),
  runsPerMonth: numeric('runs_per_month', { precision: 10, scale: 2 }).notNull(),
  minutesPerRun: numeric('minutes_per_run', { precision: 8, scale: 2 }).notNull(),
  minutesSource: text('minutes_source').$type<'interview' | 'category_default' | 'measured'>().notNull(),
  hourlyRate: numeric('hourly_rate', { precision: 8, scale: 2 }).notNull(),
  failureReworkHoursMonth: numeric('failure_rework_hours_month', { precision: 10, scale: 2 }).notNull().default('0'),
  monthlyHours: numeric('monthly_hours', { precision: 10, scale: 2 }).notNull(),
  monthlyCost: numeric('monthly_cost', { precision: 12, scale: 2 }).notNull(),
  confidence: numeric('confidence', { precision: 3, scale: 2 }).notNull(),
  inputsJson: jsonb('inputs_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: created(),
  updatedAt: updated(),
});

export const automationHandoffs = pgTable('automation_handoffs', {
  id: uuid('id').primaryKey().defaultRandom(),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  workflowId: uuid('workflow_id').notNull().references(() => discoveredWorkflows.id, { onDelete: 'cascade' }),
  buildTarget: text('build_target').notNull(),
  buildSpecJson: jsonb('build_spec_json').$type<Record<string, unknown>>().notNull(),
  exportFormat: text('export_format'),
  status: text('status').notNull().default('draft'),
  shadowRunsRequired: integer('shadow_runs_required').notNull().default(10),
  shadowRunsPassed: integer('shadow_runs_passed').notNull().default(0),
  createdByMemberId: uuid('created_by_member_id').references(() => workspaceMembers.id, { onDelete: 'set null' }),
  createdAt: created(),
  updatedAt: updated(),
});

export type Dimension = 'software' | 'workflows' | 'impact' | 'governance' | 'deployment';
export const interviewTurns = pgTable('interview_turns', {
  id: uuid('id').primaryKey().defaultRandom(),
  auditRunId: uuid('audit_run_id').notNull().references(() => auditRuns.id, { onDelete: 'cascade' }),
  questionNumber: integer('question_number').notNull(),
  dimension: text('dimension').$type<Dimension>().notNull(),
  questionKey: text('question_key').notNull(),
  questionText: text('question_text').notNull(),
  inputSchemaJson: jsonb('input_schema_json').$type<Record<string, unknown>>().notNull().default({}),
  answerJson: jsonb('answer_json'),
  answeredByMemberId: uuid('answered_by_member_id').references(() => workspaceMembers.id, { onDelete: 'set null' }),
  answeredAt: ts('answered_at'),
  createdAt: created(),
}, (t) => [unique().on(t.auditRunId, t.questionNumber), unique().on(t.auditRunId, t.questionKey)]);

