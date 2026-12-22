-- v0.4: GitHub App installations, repo mappings, check runs and webhook deliveries.
create table if not exists github_installations (
  id uuid primary key default gen_random_uuid(),
  installation_id bigint not null unique,
  account_login text not null,
  account_type text,
  claimed_by uuid references users(id) on delete set null,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists github_repositories (
  id uuid primary key default gen_random_uuid(),
  installation_id uuid not null references github_installations(id) on delete cascade,
  project_id uuid not null unique references projects(id) on delete cascade,
  repo_full_name text not null,
  default_branch text,
  mapped_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (installation_id, repo_full_name)
);

create table if not exists github_check_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  repo_full_name text not null,
  pr_number integer not null,
  head_sha text not null,
  scan_id uuid references scans(id) on delete set null,
  check_run_id bigint,
  status text not null default 'queued' check (status in ('queued', 'in_progress', 'completed', 'failed')),
  conclusion text,
  annotations_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (repo_full_name, head_sha)
);

create index if not exists github_check_runs_project on github_check_runs (project_id, created_at desc);

create table if not exists github_webhook_deliveries (
  delivery_id text primary key,
  event text not null,
  received_at timestamptz not null default now()
);
