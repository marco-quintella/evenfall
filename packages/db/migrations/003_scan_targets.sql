-- v0.2: first-class scan targets for git repositories and container images.
create table if not exists scan_targets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  kind text not null check (kind in ('git', 'image')),
  name text not null,
  repo_url text,
  branch text,
  repo_token text,
  image_ref text,
  selector_kind text check (selector_kind in ('tag', 'digest')),
  selector_value text,
  registry_username text,
  registry_token text,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);

create unique index if not exists scan_targets_default_git
  on scan_targets (project_id) where kind = 'git' and is_default;

insert into scan_targets (project_id, kind, name, repo_url, branch, repo_token, is_default)
select id, 'git', 'repository', repo_url, branch, repo_token, true from projects;

alter table scans add column if not exists target_id uuid references scan_targets(id) on delete cascade;
alter table scans add column if not exists image_digest text;
alter table scans add column if not exists gate jsonb;
alter table scans add column if not exists fail_on text;

update scans s
set target_id = (
  select t.id from scan_targets t
  where t.project_id = s.project_id and t.kind = 'git' and t.is_default
  limit 1
)
where s.target_id is null;

alter table scans alter column target_id set not null;

alter table findings add column if not exists target_id uuid references scan_targets(id) on delete cascade;

update findings f
set target_id = (
  select t.id from scan_targets t
  where t.project_id = f.project_id and t.kind = 'git' and t.is_default
  limit 1
)
where f.target_id is null;

alter table findings alter column target_id set not null;

alter table findings drop constraint if exists findings_project_id_fingerprint_key;
alter table findings add constraint findings_target_fingerprint_key unique (target_id, fingerprint);

create index if not exists findings_target_status on findings (target_id, status, severity);
create index if not exists scans_target_created on scans (target_id, created_at desc);

alter table projects drop column if exists repo_url;
alter table projects drop column if exists repo_token;
alter table projects drop column if exists branch;
