alter table routing_devices add column paused_until timestamptz, add column scan_requested_at timestamptz;
create table runner_links (
  workspace_id uuid not null default tenant(), bot_id uuid not null, runner_id uuid not null,
  state text not null default 'active' check(state in ('active','draining','detached')),
  paused_until timestamptz, created_at timestamptz not null default now(),
  primary key(workspace_id,bot_id,runner_id), foreign key(workspace_id,bot_id) references bots,
  foreign key(workspace_id,runner_id) references routing_devices
);
create index runner_links_device on runner_links(workspace_id,runner_id);
create table agent_placements (
  workspace_id uuid not null default tenant(), bot_id uuid not null, agent_id uuid not null, runner_id uuid not null,
  profile text not null, fingerprint text not null, policy text not null default 'follow' check(policy in ('follow','auto','fixed')),
  manual boolean not null default false, is_default boolean not null default false,
  state text not null default 'active' check(state in ('active','draining','detached')),
  paused_until timestamptz, background boolean not null default false, daily_runs int check(daily_runs>0),
  created_at timestamptz not null default now(), check(not is_default or state<>'detached'),
  primary key(workspace_id,bot_id,agent_id), unique(workspace_id,bot_id,agent_id,runner_id),
  foreign key(workspace_id,bot_id,runner_id) references runner_links,
  foreign key(workspace_id,bot_id,agent_id) references agent_configs(workspace_id,bot_id,agent_id)
);
create unique index live_profile on agent_placements(workspace_id,bot_id,runner_id,profile) where state<>'detached';
create unique index bot_default_agent on agent_placements(workspace_id,bot_id) where is_default;
create index device_agents on agent_placements(workspace_id,runner_id);
-- Old records remain historical. Only newly written configurations and bindings must have a placement.
alter table agent_configs add constraint placement_required foreign key(workspace_id,bot_id,agent_id)
  references agent_placements deferrable initially deferred not valid;
alter table routing_bindings add column repository text, add constraint placement_scope
  foreign key(workspace_id,bot_id,agent_id,runner_id) references agent_placements(workspace_id,bot_id,agent_id,runner_id) not valid;
create table onboarding_drafts (
  workspace_id uuid not null default tenant(), bot_id uuid not null,actor_id uuid not null default principal(),
  draft jsonb not null,expires_at timestamptz not null default now()+interval '7 days',
  primary key(workspace_id,bot_id,actor_id),foreign key(workspace_id,bot_id) references bots,
  foreign key(workspace_id,actor_id) references members
);
create policy personal on onboarding_drafts as restrictive to app using(actor_id=principal());
create table onboarding_requests (
  workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), bot_id uuid not null,runner_id uuid not null,
  actor_id uuid not null default principal(), profile text not null, name text not null, scope jsonb not null,
  required text[] not null, grants text[] not null default '{}',
  status text not null check(status in ('pending','approved','denied','used')),
  created_at timestamptz not null default now(),expires_at timestamptz not null default now()+interval '7 days',
  primary key(workspace_id,id),foreign key(workspace_id,bot_id,runner_id) references runner_links,
  foreign key(workspace_id,actor_id) references members
);
create index pending_attachment on onboarding_requests(workspace_id,bot_id,runner_id,profile) where status in ('pending','approved');
