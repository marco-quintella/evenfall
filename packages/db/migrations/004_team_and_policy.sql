-- v0.3: workspace roles, invitations, access audit, gate policy and exception ownership.
alter table users add column if not exists name text;
alter table users add column if not exists role text not null default 'owner';
alter table users drop constraint if exists users_role_check;
alter table users add constraint users_role_check check (role in ('owner', 'maintainer', 'viewer'));

create table if not exists invitations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  role text not null check (role in ('maintainer', 'viewer')),
  email_label text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references users(id) on delete set null,
  revoked_at timestamptz
);

create index if not exists invitations_created on invitations (created_at desc);

create table if not exists audit_events (
  id bigserial primary key,
  actor_user_id uuid references users(id) on delete set null,
  action text not null,
  subject_user_id uuid references users(id) on delete set null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_events_created on audit_events (created_at desc);

alter table projects add column if not exists gate_fail_on text not null default 'new:high';
alter table projects drop constraint if exists projects_gate_fail_on_check;
alter table projects add constraint projects_gate_fail_on_check
  check (gate_fail_on in ('none', 'new:critical', 'new:high', 'new:medium', 'new:low'));

alter table finding_ignores add column if not exists owner_user_id uuid references users(id) on delete set null;
alter table finding_ignores add column if not exists created_by uuid references users(id) on delete set null;

update finding_ignores i
set owner_user_id = coalesce(i.owner_user_id, (select id from users order by created_at asc limit 1)),
    created_by = coalesce(i.created_by, (select id from users order by created_at asc limit 1))
where i.owner_user_id is null or i.created_by is null;

create index if not exists finding_ignores_owner on finding_ignores (owner_user_id);
