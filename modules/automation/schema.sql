create table if not exists au_controls (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 project_id uuid, paused boolean not null, reason text not null,
 unique nulls not distinct (workspace_id,project_id)
);
create table if not exists au_runners (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), name text not null, capacity int not null, stopped boolean not null default false,
 unique(workspace_id,id)
);
create table if not exists au_bindings (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), runner_id uuid not null, agent_id uuid not null, project_id uuid not null,
 adapter text not null, requirements text[] not null, environment text[] not null default '{}', slots int not null default 0,
 pair_hash text, expires_at timestamptz not null default now()+interval '15 minutes', key_hash text,
 status text not null default 'pending', last_seen timestamptz,
 foreign key(workspace_id,runner_id) references au_runners(workspace_id,id), unique(workspace_id,id)
);
create table if not exists au_jobs (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), issue_id uuid not null, project_id uuid not null, agent_id uuid not null,
 requirements text[] not null, status text not null default 'queued', binding_id uuid, run_id uuid,
 revision int, until_at timestamptz, created_at timestamptz not null default now(), error text,
 foreign key(workspace_id,binding_id) references au_bindings(workspace_id,id)
);
create unique index if not exists au_one_job on au_jobs(workspace_id,issue_id) where status in ('queued','leased','running');
create index if not exists au_queue on au_jobs(workspace_id,agent_id,status,created_at);
create table if not exists au_rules (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), creator_id uuid not null, project_id uuid not null, name text not null,
 trigger text not null, action text not null, target_id uuid, value text, condition jsonb not null,
 version int not null default 1, enabled boolean not null default true, created_at timestamptz not null default now(),
 unique(workspace_id,id)
);
create table if not exists au_seen (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 event_id uuid not null, primary key(workspace_id,event_id)
);
create table if not exists au_causes (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 event_id uuid not null, chain uuid[] not null, root_id uuid not null, primary key(workspace_id,event_id)
);
create table if not exists au_history (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), rule_id uuid not null, version int not null, event_id uuid not null,
 issue_id uuid not null, initiator_id uuid not null, root_id uuid not null, chain uuid[] not null,
 status text not null default 'pending', attempts int not null default 0, error text,
 due timestamptz not null default now(), created_at timestamptz not null default now(),
 foreign key(workspace_id,rule_id) references au_rules(workspace_id,id), unique(workspace_id,event_id,rule_id,issue_id)
);
create index if not exists au_pending on au_history(workspace_id,status,due);
create table if not exists au_hooks (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), project_id uuid not null, creator_id uuid not null, name text not null,
 direction text not null, url text, events text[] not null, enabled boolean not null default true,
 created_at timestamptz not null default now(), unique(workspace_id,id)
);
create table if not exists au_deliveries (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), hook_id uuid not null, event_id text not null, payload jsonb not null,
 status text not null default 'pending', attempts int not null default 0, error text,
 due timestamptz not null default now(), created_at timestamptz not null default now(),
 foreign key(workspace_id,hook_id) references au_hooks(workspace_id,id),unique(workspace_id,hook_id,event_id)
);
create index if not exists au_out on au_deliveries(workspace_id,status,due);
create table if not exists au_github (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), project_id uuid not null, repository text not null, token_env text not null,
 enabled boolean not null default true, unique(workspace_id,id), unique(workspace_id,project_id,repository)
);
create table if not exists au_snapshots (
 workspace_id uuid not null default current_setting('app.workspace_id')::uuid,
 id uuid primary key default uuidv7(), github_id uuid not null, issue_id uuid not null, repository text not null,
 pr int, branch text, sha text not null, state text not null, checks jsonb not null, created_at timestamptz not null default now(),
 foreign key(workspace_id,github_id) references au_github(workspace_id,id)
);
