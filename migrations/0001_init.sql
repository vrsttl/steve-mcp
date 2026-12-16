-- steve-mcp schema v1. Times are Unix milliseconds unless the column says day.
-- Secrets are never stored in clear: Steve credentials are AES-GCM ciphertext
-- (per-tenant key derived from MASTER_KEY), links and API keys are SHA-256 hashes.

-- One tenant per Steve account owner. v1 creates one user per tenant at first sign-in.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  -- Manual override of the 14-day order count that raises the Steve request cap.
  orders_override INTEGER CHECK (orders_override IS NULL OR orders_override >= 0)
);

-- Users belong to exactly one tenant. Several users per tenant need only more
-- rows here (role decides who may change credentials); nothing else changes.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'member')),
  created_at INTEGER NOT NULL
);
CREATE INDEX users_tenant ON users (tenant_id);

-- Steve credentials per environment: AES-GCM ciphertext of {clientId, clientSecret, shopCode}.
CREATE TABLE tenant_credentials (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  env TEXT NOT NULL CHECK (env IN ('sandbox', 'prod')),
  ciphertext TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, env)
);

-- Sign-in links: single use, 15 minutes, stored as hashes. The nonce hash binds
-- a link to the browser that asked for it (signed cookie). For an MCP client
-- sign-in, auth_request holds the approved OAuth request until the link is used.
CREATE TABLE magic_link_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('oauth', 'settings')),
  nonce_hash TEXT NOT NULL,
  auth_request TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX magic_link_tokens_email ON magic_link_tokens (email, created_at);

-- REST API keys, shown once at creation and stored as hashes.
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX api_keys_tenant ON api_keys (tenant_id);

-- Phase 4 (write tools): a preview the user confirms before a write runs. Empty in v1.
CREATE TABLE preview_tokens (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  env TEXT NOT NULL CHECK (env IN ('sandbox', 'prod')),
  input_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

-- Phase 4: one row per write attempt. Empty in v1.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id TEXT,
  at INTEGER NOT NULL,
  tool TEXT NOT NULL,
  env TEXT CHECK (env IS NULL OR env IN ('sandbox', 'prod')),
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  code TEXT,
  detail TEXT
);
CREATE INDEX audit_log_tenant ON audit_log (tenant_id, at);

-- Steve requests per tenant, environment, endpoint and UTC day; the budget
-- window is the sum of the last 14 days.
CREATE TABLE budget_counts (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  env TEXT NOT NULL CHECK (env IN ('sandbox', 'prod')),
  endpoint TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, env, endpoint, day)
);

-- Orders in the last 14 days as Steve counts them, refreshed at most once per
-- tenant, environment and UTC day (day = the day of the last attempt).
-- status: pending while a refresh runs, ok, failed. count and counted_at keep
-- the last successful count; counted_at is NULL until one succeeds.
CREATE TABLE order_count_cache (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  env TEXT NOT NULL CHECK (env IN ('sandbox', 'prod')),
  day TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  attempted_at INTEGER NOT NULL,
  count INTEGER,
  counted_at INTEGER,
  PRIMARY KEY (tenant_id, env)
);
