create table jira_jobs (
  workspace_id uuid not null default tenant(), id uuid not null default uuidv7(),
  project_id uuid not null, actor_id uuid not null,
  source text not null check(source in ('cloud','dc')),
  mode text not null check(mode in ('csv','api')),
  origin text not null, options jsonb not null,
  credential text, cursor text, status text not null check(status in ('reading','preview','running','paused','completed','failed')),
  phase text not null check(phase in ('read','write','link','done')),
  error text, attempts int not null default 0, available_at timestamptz not null default now(),
  enabled_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key(workspace_id,id), foreign key(workspace_id,project_id) references projects(workspace_id,id),
  foreign key(workspace_id,actor_id) references members
);
create index jira_pending on jira_jobs(workspace_id,status,available_at);
create table jira_rows (
  workspace_id uuid not null default tenant(), job_id uuid not null, ordinal int not null,
  key text not null, source_id text not null, ticket jsonb not null, fingerprint text not null,
  status text not null, issue_id uuid, target_key text, warnings text[] not null default '{}',error text,
  linked boolean not null default false,
  primary key(workspace_id,job_id,ordinal),foreign key(workspace_id,job_id) references jira_jobs
);
create index jira_staged on jira_rows(workspace_id,job_id,status,linked,ordinal);
create index jira_keys on jira_rows(workspace_id,job_id,key);
create table jira_sources (
  workspace_id uuid not null default tenant(), project_id uuid not null, origin text not null,
  key text not null, source_id text not null, url text not null, issue_id uuid not null,
  fingerprint text not null, version int not null, source_updated timestamptz, job_id uuid not null,
  primary key(workspace_id,project_id,origin,key), unique(workspace_id,issue_id),
  foreign key(workspace_id,job_id) references jira_jobs,
  foreign key(workspace_id,project_id) references projects(workspace_id,id)
);
create index jira_source_ids on jira_sources(workspace_id,project_id,origin,source_id);
create table jira_records (
  workspace_id uuid not null default tenant(), project_id uuid not null, origin text not null,
  scope text not null, kind text not null, source_id text not null, record_id uuid not null,
  fingerprint text not null, modified timestamptz not null,
  primary key(workspace_id,project_id,origin,scope,kind,source_id),
  foreign key(workspace_id,project_id) references projects(workspace_id,id)
);
