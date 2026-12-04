-- StackLens Auditor — PostgreSQL 16 Host-Agnostic Workspace Graph Schema
-- Supports Phase 1 (ChatGPT), Phase 2 (Claude Cowork/Code), and Phase 3 (Hermes Agent)
-- v2: a workspace is a business; members join it with roles; process discovery, cost model and handoffs added.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- MCP authorization server state (OAuth 2.1 + PKCE, CIMD primary, DCR fallback)
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  sub TEXT PRIMARY KEY,                     -- StackLens-issued subject (usr_<uuid>), used as owner_sub/member_sub
  upstream_issuer TEXT NOT NULL,            -- Identity provider that authenticated the person ('dev' in local dev)
  upstream_subject TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (upstream_issuer, upstream_subject)
);

CREATE TABLE login_sessions (
  session_hash TEXT PRIMARY KEY,            -- SHA-256 of the browser session cookie value
  user_sub TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE oauth_clients (
  client_id TEXT PRIMARY KEY,               -- DCR: random id; CIMD: the https URL of the metadata document
  registration_type TEXT NOT NULL
    CHECK (registration_type IN ('dcr', 'cimd')),
  client_name TEXT,
  redirect_uris TEXT[] NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  metadata_fetched_at TIMESTAMPTZ,          -- CIMD cache timestamp
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE oauth_authorization_codes (
  code_hash TEXT PRIMARY KEY,               -- SHA-256 of the single-use authorization code
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_sub TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,             -- PKCE S256 only
  scope TEXT NOT NULL DEFAULT '',
  resource TEXT NOT NULL,                   -- RFC 8707 resource the token is bound to
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,              -- SHA-256 of the refresh token
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_sub TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT '',
  resource TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_hash TEXT,                    -- Rotation chain; reuse of a rotated token revokes the chain
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_sub TEXT NOT NULL UNIQUE,           -- Verified MCP OAuth JWT sub claim of the creator
  display_name TEXT,
  default_hourly_rate NUMERIC(8,2),         -- Loaded cost per staff hour used by the cost model (set in interview)
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  primary_host TEXT NOT NULL DEFAULT 'chatgpt'
    CHECK (primary_host IN ('chatgpt', 'claude', 'hermes')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_sub TEXT,                          -- NULL until the invite is accepted
  invite_token_hash TEXT UNIQUE,            -- SHA-256 of single-use invite token
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member'
    CHECK (role IN ('owner', 'admin', 'member')),
  department TEXT,
  hourly_rate NUMERIC(8,2),                 -- Optional per-member override for the cost model
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  joined_at TIMESTAMPTZ,
  UNIQUE (workspace_id, member_sub)
);

CREATE TABLE audit_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'initialized'
    CHECK (status IN ('initialized', 'scanning', 'interviewing', 'completed', 'failed')),
  scope TEXT NOT NULL DEFAULT 'business'
    CHECK (scope IN ('personal', 'business')),
  confidence_scores JSONB NOT NULL
    DEFAULT '{"software":0,"workflows":0,"impact":0,"governance":0,"deployment":0}',
  questions_asked INT NOT NULL DEFAULT 0
    CHECK (questions_asked >= 0 AND questions_asked <= 10),
  agent_context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  governance_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  deployment_prefs_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  roadmap_json JSONB,
  summary_markdown TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_runs_workspace_updated
  ON audit_runs (workspace_id, updated_at DESC);

CREATE TABLE mcp_tasks (
  task_id TEXT PRIMARY KEY,                 -- 256-bit cryptographically random base64url token
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('working', 'input_required', 'completed', 'failed', 'cancelled')),
  status_message TEXT,
  input_requests JSONB,                     -- Active URL-mode or Form-mode elicitation payloads
  result_payload JSONB,
  error_payload JSONB,
  poll_interval_ms INT NOT NULL DEFAULT 2500,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_mcp_tasks_workspace_status
  ON mcp_tasks (workspace_id, status);

CREATE TABLE connector_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL
    CHECK (provider IN (
      'google_workspace', 'microsoft_365', 'slack', 'notion', 'quickbooks', 'xero',
      'hubspot', 'salesforce', 'pipedrive', 'zendesk', 'intercom', 'jira', 'asana', 'docusign',
      'zapier', 'make', 'n8n'
    )),
  granted_by_member_id UUID NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  scan_level TEXT NOT NULL DEFAULT 'personal'
    CHECK (scan_level IN ('personal', 'admin')), -- 'admin' = org-wide inventories (Google Admin SDK, Entra, CRM/helpdesk admin)
  auth_method TEXT NOT NULL DEFAULT 'oauth'
    CHECK (auth_method IN ('oauth', 'api_key')), -- api_key only via StackLens web connect page, never chat
  scopes TEXT[] NOT NULL,
  read_only_enforced_by TEXT NOT NULL DEFAULT 'provider_scope'
    CHECK (read_only_enforced_by IN ('provider_scope', 'app_allowlist')), -- 'app_allowlist' for providers with no read-only scope (QuickBooks)
  access_token_enc BYTEA NOT NULL,          -- AES-256-GCM encrypted payload (iv || authTag || ciphertext)
  refresh_token_enc BYTEA,
  expires_at TIMESTAMPTZ,
  last_scanned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, granted_by_member_id, scan_level)
);

CREATE TABLE upload_tokens (
  token_hash TEXT PRIMARY KEY,              -- SHA-256 hex digest of single-use upload token
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL DEFAULT 'chatgpt_export'
    CHECK (purpose IN ('chatgpt_export', 'automation_history_csv')),
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE integration_catalog (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  vendor_domains TEXT[] NOT NULL,
  category TEXT NOT NULL
    CHECK (category IN (
      'productivity', 'comms', 'docs', 'pm', 'crm', 'accounting',
      'ecommerce', 'marketing', 'support', 'database', 'automation',
      'dev', 'field_service', 'hr', 'esign', 'other'
    )),
  official_mcp_url TEXT,
  chatgpt_connector_available BOOLEAN NOT NULL DEFAULT false,
  claude_connector_available BOOLEAN NOT NULL DEFAULT false,
  hermes_skill_or_mcp TEXT,
  managed_aggregator_options TEXT[] NOT NULL DEFAULT '{}',
  webhook_support BOOLEAN NOT NULL DEFAULT false,
  api_auth_type TEXT NOT NULL
    CHECK (api_auth_type IN ('oauth2', 'api_key', 'bearer', 'none')),
  read_capabilities TEXT[] NOT NULL DEFAULT '{}',
  write_capabilities TEXT[] NOT NULL DEFAULT '{}',
  recommended_guardrail TEXT NOT NULL,
  verified_at TIMESTAMPTZ,                  -- NULL = MCP URL / connector flags not yet verified against vendor docs
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE discovered_tools (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  canonical_slug TEXT NOT NULL,             -- Matches integration_catalog.slug when known, else normalized custom slug
  seat_count INT,                           -- Users of this tool across the business (admin scans), NULL if unknown
  observed_member_ids UUID[] NOT NULL DEFAULT '{}',
  display_name TEXT NOT NULL,
  category TEXT NOT NULL
    CHECK (category IN (
      'productivity', 'comms', 'docs', 'pm', 'crm', 'accounting',
      'ecommerce', 'marketing', 'support', 'database', 'automation',
      'dev', 'field_service', 'hr', 'esign', 'other'
    )),
  source_host TEXT NOT NULL
    CHECK (source_host IN ('chatgpt', 'cloud_oauth', 'admin_scan', 'automation_platform', 'chatgpt_export', 'claude', 'hermes', 'interview')),
  evidence_signals JSONB NOT NULL DEFAULT '{}'::jsonb, -- Masked metadata only (domain, receipt count, OAuth app ID)
  confidence NUMERIC(3,2) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'confirmed', 'abandoned')),
  risk_tier TEXT NOT NULL DEFAULT 'review_required'
    CHECK (risk_tier IN ('read_only', 'human_approval', 'autonomous_safe', 'review_required')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (audit_run_id, canonical_slug)
);

CREATE INDEX idx_discovered_tools_run_status
  ON discovered_tools (audit_run_id, verification_status);

CREATE TABLE discovered_workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  workflow_key TEXT NOT NULL,               -- Deterministic dedup key per audit run
  process_map_id UUID,                      -- FK added below; the pipeline/queue/approval chain this workflow lives in
  owner_member_id UUID REFERENCES workspace_members(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  trigger_pattern TEXT NOT NULL,
  involved_tool_slugs TEXT[] NOT NULL DEFAULT '{}',
  estimated_frequency TEXT
    CHECK (estimated_frequency IN ('daily', 'weekly', 'biweekly', 'monthly', 'ad_hoc')),
  weekly_hours_est NUMERIC(5,2),
  pain_score INT CHECK (pain_score BETWEEN 1 AND 5),
  risk_tier TEXT NOT NULL DEFAULT 'review_required'
    CHECK (risk_tier IN ('read_only', 'human_approval', 'autonomous_safe', 'review_required')),
  source_host TEXT NOT NULL
    CHECK (source_host IN ('chatgpt', 'cloud_oauth', 'admin_scan', 'automation_platform', 'chatgpt_export', 'claude', 'hermes', 'interview')),
  evidence_summary TEXT NOT NULL,
  signal_count INT NOT NULL DEFAULT 1,
  confidence NUMERIC(3,2) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (audit_run_id, workflow_key)
);

-- Existing automations and how they actually run (Zapier, Make, n8n, CRM/helpdesk native workflows)
CREATE TABLE automation_inventory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  platform_slug TEXT NOT NULL,              -- integration_catalog.slug (zapier, make, n8n, hubspot, salesforce, zendesk, slack...)
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  trigger_tool_slug TEXT,
  action_tool_slugs TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL
    CHECK (status IN ('active', 'paused', 'erroring', 'unknown')),
  runs_30d INT,
  failed_runs_30d INT,
  last_run_at TIMESTAMPTZ,
  owner_member_id UUID REFERENCES workspace_members(id) ON DELETE SET NULL,
  source TEXT NOT NULL
    CHECK (source IN ('api', 'history_upload', 'interview')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (audit_run_id, platform_slug, external_id)
);

-- Stage-based processes: CRM pipelines, ticket queues, approval chains, project boards
CREATE TABLE process_maps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL
    CHECK (kind IN ('crm_pipeline', 'ticket_queue', 'approval_chain', 'project_board')),
  source_tool_slug TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  items_entered_30d INT,
  items_completed_30d INT,
  median_cycle_hours NUMERIC(8,2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (audit_run_id, source_tool_slug, external_id)
);

CREATE TABLE process_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  process_map_id UUID NOT NULL REFERENCES process_maps(id) ON DELETE CASCADE,
  position INT NOT NULL CHECK (position >= 0),
  name TEXT NOT NULL,
  items_open INT,
  items_stuck INT,                          -- Open longer than the step's p90 dwell time
  median_dwell_hours NUMERIC(8,2),
  manual_touch BOOLEAN,                     -- True when movement is by a person, not an automation (from audit/history fields)
  automated_by UUID REFERENCES automation_inventory(id) ON DELETE SET NULL,
  handoff_role TEXT,                        -- Role or department that owns the step
  UNIQUE (process_map_id, position)
);

ALTER TABLE discovered_workflows
  ADD CONSTRAINT fk_discovered_workflows_process
  FOREIGN KEY (process_map_id) REFERENCES process_maps(id) ON DELETE SET NULL;

-- Cost of each workflow, with the inputs kept so the number can be explained
CREATE TABLE workflow_cost_estimates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL UNIQUE REFERENCES discovered_workflows(id) ON DELETE CASCADE,
  method TEXT NOT NULL
    CHECK (method IN ('measured_volume', 'self_reported', 'blended')),
  runs_per_month NUMERIC(10,2) NOT NULL CHECK (runs_per_month >= 0),
  minutes_per_run NUMERIC(8,2) NOT NULL CHECK (minutes_per_run >= 0),
  minutes_source TEXT NOT NULL
    CHECK (minutes_source IN ('interview', 'category_default', 'measured')),
  hourly_rate NUMERIC(8,2) NOT NULL CHECK (hourly_rate >= 0),
  failure_rework_hours_month NUMERIC(10,2) NOT NULL DEFAULT 0,
  monthly_hours NUMERIC(10,2) NOT NULL,
  monthly_cost NUMERIC(12,2) NOT NULL,
  confidence NUMERIC(3,2) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  inputs_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Build specs handed off for the first (and later) automations
CREATE TABLE automation_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES discovered_workflows(id) ON DELETE CASCADE,
  build_target TEXT NOT NULL
    CHECK (build_target IN ('native_connector', 'zapier', 'make', 'n8n', 'custom_code')),
  build_spec_json JSONB NOT NULL,
  export_format TEXT
    CHECK (export_format IN ('n8n_workflow_json', 'make_blueprint_json', 'zapier_steps_md', 'codex_prompt_md')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'exported', 'shadow_testing', 'live', 'abandoned')),
  shadow_runs_required INT NOT NULL DEFAULT 10,
  shadow_runs_passed INT NOT NULL DEFAULT 0,
  created_by_member_id UUID REFERENCES workspace_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE interview_turns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id UUID NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  question_number INT NOT NULL CHECK (question_number BETWEEN 1 AND 10),
  dimension TEXT NOT NULL
    CHECK (dimension IN ('software', 'workflows', 'impact', 'governance', 'deployment')),
  question_key TEXT NOT NULL,
  question_text TEXT NOT NULL,
  input_schema_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  answer_json JSONB,
  answered_by_member_id UUID REFERENCES workspace_members(id) ON DELETE SET NULL,
  answered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (audit_run_id, question_number),
  UNIQUE (audit_run_id, question_key)
);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_runs_updated BEFORE UPDATE ON audit_runs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_mcp_tasks_updated BEFORE UPDATE ON mcp_tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_connector_grants_updated BEFORE UPDATE ON connector_grants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_discovered_tools_updated BEFORE UPDATE ON discovered_tools
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_discovered_workflows_updated BEFORE UPDATE ON discovered_workflows
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_automation_inventory_updated BEFORE UPDATE ON automation_inventory
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_process_maps_updated BEFORE UPDATE ON process_maps
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_workflow_cost_estimates_updated BEFORE UPDATE ON workflow_cost_estimates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_automation_handoffs_updated BEFORE UPDATE ON automation_handoffs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
