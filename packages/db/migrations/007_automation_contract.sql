-- v0.6: Slack/Discord alert config, versioned outbound event catalog, replay idempotency and token expiry.
alter table alerts add column if not exists config jsonb not null default '{}'::jsonb;

alter table api_tokens add column if not exists expires_at timestamptz;

create table if not exists outbound_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete set null,
  event_type text not null,
  version integer not null default 1,
  subject text not null,
  body jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists event_replays (
  event_id uuid not null references outbound_events(id) on delete cascade,
  idempotency_key text not null,
  alert_count integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (event_id, idempotency_key)
);

alter table alert_deliveries add column if not exists event_id uuid references outbound_events(id) on delete set null;
alter table alert_deliveries add column if not exists replay_of bigint references alert_deliveries(id) on delete set null;

create index if not exists outbound_events_created on outbound_events (created_at desc);
create index if not exists api_tokens_expires on api_tokens (expires_at);
create index if not exists alert_deliveries_event on alert_deliveries (event_id);
