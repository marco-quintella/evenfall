-- v0.4: project-scoped access mode and grants.
alter table projects add column if not exists access_mode text not null default 'workspace';
alter table projects drop constraint if exists projects_access_mode_check;
alter table projects add constraint projects_access_mode_check
  check (access_mode in ('workspace', 'restricted'));

create table if not exists project_members (
  project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('viewer', 'maintainer')),
  granted_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create index if not exists project_members_user on project_members (user_id);
create index if not exists project_members_project on project_members (project_id);
