-- 36 · Client workspaces: per-mandate workspace, paid tier, managed capital campaign with dual approval, readiness agent storage.
-- Builds on deal_rooms (each workspace = one mandate = one deal room) and the existing matching engine (os_match_breakdown).
-- Compliance: BANAHUB is advisory-only and not licensed by MAS. Nothing here sends messages: "Contacted" is logged by an advisor
-- after a person sends an approved message. Every message and every investor list needs company AND advisor approval in the DB.
-- Success fees are a manual engagement field that cannot be enabled until legal review is recorded.

-- ───────────────────────── plans ─────────────────────────
create table if not exists public.workspace_plans (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  description text,
  monthly_price numeric, annual_price numeric, currency text not null default 'SGD',
  seat_limit int not null default 10,
  storage_mb int not null default 2048,
  agent_msg_cap int not null default 100,
  trial_days int not null default 0,
  active boolean not null default true,
  stripe_product_id text, stripe_price_monthly text, stripe_price_monthly_amount numeric, stripe_price_annual text, stripe_price_annual_amount numeric,
  updated_at timestamptz not null default now()
);
insert into public.workspace_plans (code, name, description, monthly_price, annual_price, currency)
values ('paid_workspace', 'Paid Workspace', 'Capital Readiness Agent, mandate-fit investor list, managed capital campaign with approvals, weekly reports, team seats and document storage.', 490, 4900, 'SGD')
on conflict (code) do nothing;

-- ───────────────────────── workspaces ─────────────────────────
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete set null,
  deal_room_id uuid unique references public.deal_rooms(id) on delete set null,
  owner_id uuid references public.users(id) on delete set null,
  name text not null,
  status text not null default 'draft' check (status in ('draft','active','paused','closed')),
  -- mandate
  sectors text[] not null default '{}', stage text, geography text[] not null default '{}',
  ticket_min numeric, ticket_max numeric, raise_amount numeric, currency text not null default 'SGD', target_close_date date,
  instrument text, company_summary text,
  -- service
  advisor_id uuid references public.users(id) on delete set null,
  plan_id uuid references public.workspace_plans(id),
  subscription_status text not null default 'free' check (subscription_status in ('free','trialing','active','past_due','cancelled')),
  trial_days int,                 -- per-workspace override of the plan's trial
  custom_price_monthly numeric, custom_price_annual numeric, custom_currency text,  -- per-engagement price (admin)
  agent_msg_cap int,              -- override of the plan's monthly agent cap
  min_fit int,                    -- override of site_settings.workspaces.min_fit
  engagement jsonb not null default '{"retainer":null,"success_fee_pct":null,"success_fee_enabled":false,"legal_reviewed":false,"notes":""}',
  is_demo boolean not null default false,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists workspaces_owner_idx on public.workspaces(owner_id);
create index if not exists workspaces_advisor_idx on public.workspaces(advisor_id);

create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references public.users(id) on delete cascade,
  invited_email text,
  role text not null check (role in ('founder_admin','editor','viewer')),
  status text not null default 'invited' check (status in ('invited','active','revoked')),
  invited_by uuid, created_at timestamptz not null default now(), revoked_at timestamptz,
  unique (workspace_id, user_id)
);
create index if not exists wsm_ws_idx on public.workspace_members(workspace_id);
create index if not exists wsm_user_idx on public.workspace_members(user_id);
create unique index if not exists wsm_invite_uq on public.workspace_members(workspace_id, lower(invited_email)) where user_id is null and status = 'invited';

create table if not exists public.workspace_subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  plan_id uuid references public.workspace_plans(id),
  status text not null default 'free' check (status in ('free','trialing','active','past_due','cancelled')),
  source text not null default 'stripe' check (source in ('stripe','manual')),
  billing_period text, payment_method text,
  stripe_customer_id text, stripe_subscription_id text unique,
  current_period_end timestamptz, trial_ends_at timestamptz, access_until timestamptz, cancel_at_period_end boolean not null default false,
  price_amount numeric, currency text,
  granted_by uuid, notes text,
  updated_at timestamptz not null default now()
);
create index if not exists wss_ws_idx on public.workspace_subscriptions(workspace_id);

-- ───────────────────────── documents & activity ─────────────────────────
create table if not exists public.workspace_documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('deck','financials','dataroom_link','other')),
  name text not null, path text, url text, mime text, size bigint,
  version int not null default 1, is_current boolean not null default true,
  share_with_investors boolean not null default false,   -- founder consent; nothing is shared automatically
  uploaded_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (path is not null or url is not null)
);
create index if not exists wsd_ws_idx on public.workspace_documents(workspace_id);

create table if not exists public.workspace_doc_access (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  document_id uuid references public.workspace_documents(id) on delete set null,
  user_id uuid, action text not null, at timestamptz not null default now()
);
create index if not exists wsda_ws_idx on public.workspace_doc_access(workspace_id);

create table if not exists public.workspace_activity (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid, action text not null, entity_type text, entity_id uuid, detail jsonb, created_at timestamptz not null default now()
);
create index if not exists wsa_ws_idx on public.workspace_activity(workspace_id, created_at desc);

create table if not exists public.exclusion_lists (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  investor_id uuid references public.investors(id) on delete cascade,
  firm text, person text, email text, reason text,
  added_by uuid, created_at timestamptz not null default now(),
  check (investor_id is not null or coalesce(firm, person, email) is not null)
);
create index if not exists excl_ws_idx on public.exclusion_lists(workspace_id);

-- ───────────────────────── campaigns ─────────────────────────
create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  raise_amount numeric, currency text, stage text, sectors text[] not null default '{}', geography text[] not null default '{}',
  target_investor_types text[] not null default '{}',
  status text not null default 'Readiness' check (status in ('Readiness','Targeting','Outreach Draft','Approved','Contacted','Replied','Meeting Booked','Due Diligence','Closed','Paused')),
  list_version int not null default 0,
  company_confirmed_at timestamptz, company_confirmed_by uuid,
  advisor_id uuid references public.users(id) on delete set null,
  created_by uuid references public.users(id) on delete set null,
  outcome text, lessons text, closed_at timestamptz, archived boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists camp_ws_idx on public.campaigns(workspace_id);

create table if not exists public.campaign_investors (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  investor_id uuid not null references public.investors(id),
  person_name text, person_role text,           -- the person at the firm (from the investor's team)
  fit_score int, fit_breakdown jsonb, why_fit text[],
  stage text not null default 'Targeting' check (stage in ('Targeting','Outreach Draft','Approved','Contacted','Replied','Meeting Booked','Due Diligence','Closed','Paused','Removed')),
  stage_changed_at timestamptz not null default now(),
  contacted_at timestamptz, channel text, message_id uuid, message_version int,
  replied_at timestamptz, reply_pending_confirm boolean not null default false,
  meeting_at timestamptz, outcome text, notes text,
  added_by uuid, created_at timestamptz not null default now(),
  unique (campaign_id, investor_id)
);
create index if not exists ci_ws_idx on public.campaign_investors(workspace_id);
create index if not exists ci_camp_idx on public.campaign_investors(campaign_id);

create table if not exists public.campaign_stage_history (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid not null, campaign_investor_id uuid, from_stage text, to_stage text, actor_id uuid, at timestamptz not null default now()
);
create index if not exists csh_ws_idx on public.campaign_stage_history(workspace_id);

create table if not exists public.outreach_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_investor_id uuid references public.campaign_investors(id) on delete cascade,  -- null = template for the whole list
  channel text not null check (channel in ('email','linkedin')),
  subject text, body text not null,
  version int not null default 1,
  status text not null default 'draft' check (status in ('draft','pending_approval','approved','sent','rejected')),
  drafted_by_agent boolean not null default false,
  created_by uuid, sent_at timestamptz, sent_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists om_ws_idx on public.outreach_messages(workspace_id);
create index if not exists om_camp_idx on public.outreach_messages(campaign_id);

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete cascade,
  target_type text not null check (target_type in ('investor_list','message','weekly_update','readiness_report')),
  target_id uuid not null, target_version int not null,
  side text not null check (side in ('company','advisor')),
  decision text not null check (decision in ('approved','rejected')),
  approver_id uuid not null, note text, created_at timestamptz not null default now(),
  unique (target_type, target_id, target_version, side)
);
create index if not exists appr_ws_idx on public.approvals(workspace_id);

create table if not exists public.campaign_updates (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  week_start date not null, stats jsonb not null default '{}', body text not null default '',
  next_steps text, blockers text,
  status text not null default 'draft' check (status in ('draft','published')),
  reviewed_by uuid, published_at timestamptz, created_at timestamptz not null default now(),
  unique (campaign_id, week_start)
);
create index if not exists cu_ws_idx on public.campaign_updates(workspace_id);

-- ───────────────────────── readiness agent ─────────────────────────
create table if not exists public.readiness_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  version int not null default 1,
  status text not null default 'draft_ai' check (status in ('draft_ai','reviewed','rejected')),
  score int check (score between 0 and 100),
  label text check (label in ('Not yet','Almost ready','Ready to test')),
  dimensions jsonb not null default '{}',     -- {traction:{score,summary}, unit_economics:…, team, governance, data_room, valuation, use_of_funds, runway}
  gaps jsonb not null default '[]',           -- [{priority:'P0'|'P1'|'P2', dimension, title, owner, evidence_missing, next_action}]
  narrative jsonb not null default '{}',      -- {problem, solution, market, traction, business_model, team, ask}
  targeting jsonb not null default '{}',      -- {sectors[], stages[], geographies[], ticket_min, ticket_max, investor_types[]}
  deck_document_id uuid references public.workspace_documents(id) on delete set null,
  generated_by text not null default 'agent', model text,
  reviewed_by uuid, reviewed_at timestamptz, review_note text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists rr_ws_idx on public.readiness_reports(workspace_id, created_at desc);

create table if not exists public.readiness_chats (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid, role text not null check (role in ('user','assistant','system')),
  content text not null, tokens_in int, tokens_out int, created_at timestamptz not null default now()
);
create index if not exists rc_ws_idx on public.readiness_chats(workspace_id, created_at);

create table if not exists public.readiness_memory (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  deck_notes text, deck_document_id uuid, facts text, updated_at timestamptz not null default now()
);

insert into public.site_settings (key, value) values ('workspaces', '{"min_fit":60,"agent_msg_cap":100,"free_seat_limit":1,"new_user_trial_days":7}')
on conflict (key) do nothing;
update public.site_settings set value = value || '{"new_user_trial_days":7}' where key = 'workspaces' and not value ? 'new_user_trial_days';

-- complimentary access: an admin can give a user (e.g. a BANAHUB team member's personal account) paid access to every
-- workspace where that user is the founder-admin, without Stripe. Audited; optional end date.
create table if not exists public.workspace_user_grants (
  user_id uuid primary key references public.users(id) on delete cascade,
  access_until timestamptz, note text, granted_by uuid, created_at timestamptz not null default now()
);
-- one automatic free trial per person (new users), so the trial cannot be restarted with a new workspace
create table if not exists public.workspace_trials (
  user_id uuid primary key references public.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null, started_at timestamptz not null default now(), days int not null
);
-- the Readiness Agent uses the Claude API: it starts switched OFF (Admin OS → Agent Control)
insert into public.site_settings (key, value) values ('agents', '{}') on conflict (key) do nothing;
update public.site_settings set value = coalesce(value, '{}'::jsonb) || jsonb_build_object('readiness_agent', jsonb_build_object('status', 'off', 'message', 'The Readiness Agent is being set up — your history and reports stay available.'))
 where key = 'agents' and not coalesce(value, '{}'::jsonb) ? 'readiness_agent';

-- ───────────────────────── access helpers ─────────────────────────
-- BANAHUB staff on this workspace: admin, CEO-admin, or the assigned advisor (workspace or campaign)
create or replace function public.ws_staff(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.is_admin(), false) or coalesce(public.os_role(), '') = 'ceo_admin'
    or (coalesce(public.os_role(), '') = 'advisor' and (
          exists (select 1 from workspaces w where w.id = p_ws and w.advisor_id = auth.uid())
       or exists (select 1 from campaigns c where c.workspace_id = p_ws and c.advisor_id = auth.uid())));
$$;
create or replace function public.ws_member_role(p_ws uuid) returns text language sql stable security definer set search_path = public as $$
  select m.role from workspace_members m join users u on u.id = m.user_id
   where m.workspace_id = p_ws and m.user_id = auth.uid() and m.status = 'active' and coalesce(u.blocked, false) = false limit 1;
$$;
create or replace function public.ws_role(p_ws uuid) returns text language sql stable security definer set search_path = public as $$
  select case when coalesce(public.is_admin(), false) or coalesce(public.os_role(), '') = 'ceo_admin' then 'admin'
              when public.ws_staff(p_ws) then 'advisor'
              else public.ws_member_role(p_ws) end;
$$;
create or replace function public.ws_can_read(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.ws_role(p_ws) is not null, false);
$$;
create or replace function public.ws_can_edit(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.ws_role(p_ws) in ('admin','advisor','founder_admin','editor'), false);
$$;
-- effective subscription status (manual trials / grants expire on their own)
create or replace function public.ws_comp(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from workspace_members m join workspace_user_grants g on g.user_id = m.user_id
                  where m.workspace_id = p_ws and m.role = 'founder_admin' and m.status = 'active' and (g.access_until is null or g.access_until > now()));
$$;
create or replace function public.ws_status(p_ws uuid) returns text language sql stable security definer set search_path = public as $$
  select case
    when public.ws_comp(p_ws) and not (coalesce(s.status, 'free') = 'active' and coalesce(s.source, '') = 'stripe') then 'active'  -- complimentary access always wins over a trial or lapse
    when s.workspace_id is null then 'free'
    when s.status = 'trialing' and s.trial_ends_at is not null and s.trial_ends_at < now() then 'cancelled'
    when s.status = 'active' and s.source = 'manual' and s.access_until is not null and s.access_until < now() then 'cancelled'
    else s.status end
  from workspaces w left join workspace_subscriptions s on s.workspace_id = w.id where w.id = p_ws;
$$;
-- paid features: read = trialing/active/past_due (past_due is read-only); write = trialing/active; staff always read
create or replace function public.ws_paid_read(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.ws_staff(p_ws) or (public.ws_can_read(p_ws) and public.ws_status(p_ws) in ('trialing','active','past_due')), false);
$$;
create or replace function public.ws_paid_write(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.ws_status(p_ws) in ('trialing','active') and (select status from workspaces where id = p_ws) <> 'closed', false);
$$;
create or replace function public.ws_min_fit(p_ws uuid) returns int language sql stable security definer set search_path = public as $$
  select coalesce(w.min_fit, (select (value->>'min_fit')::int from site_settings where key = 'workspaces'), 60) from workspaces w where w.id = p_ws;
$$;
create or replace function public.ws_seat_limit(p_ws uuid) returns int language sql stable security definer set search_path = public as $$
  select case when public.ws_status(p_ws) in ('trialing','active','past_due')
              then coalesce(p.seat_limit, 10)
              else coalesce((select (value->>'free_seat_limit')::int from site_settings where key = 'workspaces'), 1) end
  from workspaces w left join workspace_plans p on p.id = coalesce(w.plan_id, (select id from workspace_plans where code = 'paid_workspace'))
  where w.id = p_ws;
$$;
-- is an investor on this workspace's exclusion list (by record, firm, person or email)?
create or replace function public.ws_excluded(p_ws uuid, p_inv uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from exclusion_lists e, investors i
     where e.workspace_id = p_ws and i.id = p_inv and (
       e.investor_id = i.id
       or (e.firm is not null and lower(trim(e.firm)) = lower(trim(coalesce(i.organization, ''))))
       or (e.email is not null and (lower(e.email) = lower(coalesce(i.email, ''))
            or exists (select 1 from jsonb_array_elements(coalesce(i.team, '[]')) p where lower(p->>'email') = lower(e.email))))
       or (e.person is not null and (lower(trim(e.person)) = lower(trim(coalesce(i.full_name, '')))
            or exists (select 1 from jsonb_array_elements(coalesce(i.team, '[]')) p where lower(trim(p->>'name')) = lower(trim(e.person)))))));
$$;

-- mandate fit for one investor, using the existing engine on the workspace's deal room
create or replace function public.ws_fit(p_ws uuid, p_inv uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r deal_rooms; i investors; w workspaces;
begin
  select * into w from workspaces where id = p_ws;
  select * into r from deal_rooms where id = w.deal_room_id;
  select * into i from investors where id = p_inv;
  if r.id is null or i.id is null then return null; end if;
  return os_match_breakdown(r, i);
end $$;
create or replace function public.ws_fit_ok(p_ws uuid, p_inv uuid, p_types text[] default '{}') returns boolean language plpgsql stable security definer set search_path = public as $$
declare b jsonb; i investors;
begin
  select * into i from investors where id = p_inv;
  if i.id is null or i.active is false or coalesce(i.review_status, '') in ('ben_review','rejected') then return false; end if;
  if coalesce(cardinality(p_types), 0) > 0 and not (coalesce(i.category, '') = any(p_types) or coalesce(i.investor_type, '') = any(p_types)) then return false; end if;
  if public.ws_excluded(p_ws, p_inv) then return false; end if;
  b := public.ws_fit(p_ws, p_inv);
  if b is null then return false; end if;
  return (b->>'total')::int >= public.ws_min_fit(p_ws) and (b->>'sector')::int > 0 and not (b->'flags') ? 'ESG / sector exclusion';
end $$;

-- ───────────────────────── triggers ─────────────────────────
create or replace function public.ws_log(p_ws uuid, p_action text, p_type text, p_id uuid, p_detail jsonb default null) returns void
language sql security definer set search_path = public as $$
  insert into workspace_activity (workspace_id, actor_id, action, entity_type, entity_id, detail) values (p_ws, auth.uid(), p_action, p_type, p_id, p_detail);
$$;
-- generic activity log for every workspace table
create or replace function public.ws_activity_trg() returns trigger language plpgsql security definer set search_path = public as $$
declare r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end; ws uuid; d jsonb := null;
begin
  ws := coalesce((r->>'workspace_id')::uuid, case when tg_table_name = 'workspaces' then (r->>'id')::uuid end);
  if tg_op = 'DELETE' and tg_table_name = 'workspaces' then return null; end if;
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_object('from', to_jsonb(old) -> k, 'to', to_jsonb(new) -> k)) into d
      from jsonb_object_keys(to_jsonb(new)) k
     where k not in ('updated_at','stage_changed_at','body','dimensions','gaps','narrative','engagement','fit_breakdown','stats')
       and (to_jsonb(old) -> k) is distinct from (to_jsonb(new) -> k);
    if d is null then return null; end if;
  end if;
  insert into workspace_activity (workspace_id, actor_id, action, entity_type, entity_id, detail)
  values (ws, auth.uid(), tg_table_name || '.' || lower(tg_op), tg_table_name, (r->>'id')::uuid, d);
  return null;
end $$;

-- workspace: keep the deal room (mandate) in sync; create one if missing; founders can only change name/mandate
create or replace function public.ws_before() returns trigger language plpgsql security definer set search_path = public as $$
declare staff boolean := auth.uid() is null or public.ws_staff(new.id) or current_setting('ws.sys', true) = 'on';
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' and not staff then
    if new.status is distinct from old.status or new.advisor_id is distinct from old.advisor_id or new.plan_id is distinct from old.plan_id
       or new.subscription_status is distinct from old.subscription_status or new.custom_price_monthly is distinct from old.custom_price_monthly
       or new.custom_price_annual is distinct from old.custom_price_annual or new.trial_days is distinct from old.trial_days
       or new.agent_msg_cap is distinct from old.agent_msg_cap or new.min_fit is distinct from old.min_fit or new.engagement is distinct from old.engagement
       or new.owner_id is distinct from old.owner_id or new.deal_room_id is distinct from old.deal_room_id or new.company_id is distinct from old.company_id or new.is_demo is distinct from old.is_demo then
      raise exception 'Only BANAHUB can change status, billing, advisor or engagement terms';
    end if;
  end if;
  if (new.engagement->>'success_fee_enabled')::boolean is true and coalesce((new.engagement->>'legal_reviewed')::boolean, false) is false then
    raise exception 'A success fee can only be enabled after legal review is recorded';
  end if;
  if tg_op = 'UPDATE' and new.subscription_status is distinct from old.subscription_status and current_setting('ws.sync', true) is distinct from 'on' then
    raise exception 'Subscription status is set by billing (Stripe) or a manual grant';
  end if;
  return new;
end $$;
create or replace function public.ws_after() returns trigger language plpgsql security definer set search_path = public as $$
declare dr uuid; td int;
begin
  if new.deal_room_id is null then
    perform set_config('ws.creating', 'on', true);
    insert into deal_rooms (name, company_name, company_id, submitted_by, created_by, status, review_status, sectors, stage, geography, target_raise, currency, min_ticket, close_date, instrument)
    values (new.name, new.name, new.company_id, new.owner_id, coalesce(auth.uid(), new.owner_id), 'draft', 'accepted', new.sectors, new.stage, array_to_string(new.geography, ','),
            new.raise_amount, new.currency, new.ticket_min, new.target_close_date, new.instrument) returning id into dr;
    perform set_config('ws.creating', 'off', true);
    update workspaces set deal_room_id = dr where id = new.id;
  elsif tg_op = 'UPDATE' and (new.sectors, new.stage, new.geography, new.raise_amount, new.currency, new.ticket_min, new.target_close_date, new.instrument)
        is distinct from (old.sectors, old.stage, old.geography, old.raise_amount, old.currency, old.ticket_min, old.target_close_date, old.instrument) then
    update deal_rooms set sectors = new.sectors, stage = new.stage, geography = array_to_string(new.geography, ','), target_raise = new.raise_amount,
      currency = new.currency, min_ticket = new.ticket_min, close_date = new.target_close_date, instrument = coalesce(new.instrument, instrument)
     where id = new.deal_room_id;
  end if;
  if tg_op = 'INSERT' and new.owner_id is not null then
    insert into workspace_members (workspace_id, user_id, role, status, invited_by) values (new.id, new.owner_id, 'founder_admin', 'active', auth.uid())
    on conflict (workspace_id, user_id) do nothing;
  end if;
  if tg_op = 'INSERT' then
    -- new users get one automatic free trial (site_settings.workspaces.new_user_trial_days, default 7; 0 = off)
    td := coalesce((select (value->>'new_user_trial_days')::int from site_settings where key = 'workspaces'), 7);
    if td > 0 and new.owner_id is not null and not new.is_demo and not exists (select 1 from workspace_trials where user_id = new.owner_id) then
      insert into workspace_trials (user_id, workspace_id, days) values (new.owner_id, new.id, td);
      insert into workspace_subscriptions (workspace_id, plan_id, status, source, trial_ends_at, notes)
      values (new.id, new.plan_id, 'trialing', 'manual', now() + make_interval(days => td), td || '-day free trial (new user)') on conflict (workspace_id) do nothing;
    else
      insert into workspace_subscriptions (workspace_id, plan_id, status, source) values (new.id, new.plan_id, 'free', 'manual') on conflict (workspace_id) do nothing;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists ws_before on public.workspaces;
create trigger ws_before before insert or update on public.workspaces for each row execute function public.ws_before();
drop trigger if exists ws_after on public.workspaces;
create trigger ws_after after insert or update on public.workspaces for each row execute function public.ws_after();

-- subscription → workspace.subscription_status mirror + audit
create or replace function public.wss_after() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('ws.sync', 'on', true);
  update workspaces set subscription_status = new.status, plan_id = coalesce(new.plan_id, plan_id) where id = new.workspace_id and subscription_status is distinct from new.status;
  perform set_config('ws.sync', 'off', true);
  if tg_op = 'INSERT' or new.status is distinct from old.status or new.source is distinct from old.source or new.price_amount is distinct from old.price_amount then
    perform public.ws_log(new.workspace_id, 'billing.' || new.status, 'workspace_subscriptions', new.id,
      jsonb_build_object('source', new.source, 'from', case when tg_op = 'UPDATE' then old.status end, 'period', new.billing_period, 'price', new.price_amount, 'currency', new.currency, 'notes', new.notes));
  end if;
  return null;
end $$;
drop trigger if exists wss_after on public.workspace_subscriptions;
create trigger wss_after after insert or update on public.workspace_subscriptions for each row execute function public.wss_after();

-- seats: founders invite editors/viewers within the plan limit; only staff can add founder-admins
create or replace function public.wsm_before() returns trigger language plpgsql security definer set search_path = public as $$
declare n int; staff boolean := auth.uid() is null or public.ws_staff(new.workspace_id) or current_setting('ws.sys', true) = 'on';
begin
  if new.invited_email is not null then new.invited_email := lower(trim(new.invited_email)); end if;
  if not staff then
    if public.ws_member_role(new.workspace_id) is distinct from 'founder_admin' then raise exception 'Only the founder-admin can manage the team'; end if;
    if new.role = 'founder_admin' and (tg_op = 'INSERT' or old.role <> 'founder_admin') then raise exception 'Ask BANAHUB to add another founder-admin'; end if;
    if tg_op = 'UPDATE' and old.user_id = auth.uid() and new.status = 'revoked' then raise exception 'You cannot remove yourself'; end if;
  end if;
  if new.status = 'revoked' and (tg_op = 'INSERT' or old.status <> 'revoked') then new.revoked_at := now(); end if;
  if new.status <> 'revoked' and (tg_op = 'INSERT' or old.status = 'revoked') then
    select count(*) into n from workspace_members where workspace_id = new.workspace_id and status <> 'revoked' and id <> new.id;
    if n + 1 > public.ws_seat_limit(new.workspace_id) then
      raise exception 'Seat limit reached (%). Upgrade to a Paid Workspace or remove a member.', public.ws_seat_limit(new.workspace_id);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists wsm_before on public.workspace_members;
create trigger wsm_before before insert or update on public.workspace_members for each row execute function public.wsm_before();

-- invitations are accepted when the invited person signs in
create or replace function public.ws_accept_invites() returns int language plpgsql security definer set search_path = public as $$
declare em text; n int;
begin
  select lower(email) into em from users where id = auth.uid();
  if em is null then return 0; end if;
  perform set_config('ws.sys', 'on', true);
  update workspace_members m set user_id = auth.uid(), status = 'active'
   where m.user_id is null and m.status = 'invited' and m.invited_email = em
     and not exists (select 1 from workspace_members x where x.workspace_id = m.workspace_id and x.user_id = auth.uid());
  get diagnostics n = row_count;
  perform set_config('ws.sys', 'off', true);
  return n;
end $$;

-- campaign investors: mandate fit + exclusion enforced in the database; fit computed here, never trusted from the browser
create or replace function public.ci_before() returns trigger language plpgsql security definer set search_path = public as $$
declare c campaigns; b jsonb; staff boolean;
begin
  select * into c from campaigns where id = new.campaign_id;
  new.workspace_id := c.workspace_id;
  staff := auth.uid() is null or public.ws_staff(c.workspace_id) or current_setting('ws.sys', true) = 'on';
  if tg_op = 'INSERT' or new.investor_id <> old.investor_id then
    if not public.ws_paid_write(c.workspace_id) then raise exception 'A Paid Workspace is required to build a campaign list'; end if;
    if c.archived or c.status in ('Closed') then raise exception 'This campaign is closed'; end if;
    if public.ws_excluded(c.workspace_id, new.investor_id) then raise exception 'This investor is on the workspace exclusion list'; end if;
    if not public.ws_fit_ok(c.workspace_id, new.investor_id, c.target_investor_types) then raise exception 'This investor does not match the workspace mandate'; end if;
    b := public.ws_fit(c.workspace_id, new.investor_id);
    new.fit_score := (b->>'total')::int; new.fit_breakdown := b;
    new.why_fit := array(select jsonb_array_elements_text(b->'reasons'));
    new.stage := 'Targeting'; new.contacted_at := null; new.replied_at := null; new.meeting_at := null; new.added_by := auth.uid();
    if tg_op = 'INSERT' then return new; end if;
  end if;
  if tg_op = 'UPDATE' then
    new.fit_score := old.fit_score; new.fit_breakdown := old.fit_breakdown; new.why_fit := old.why_fit; new.workspace_id := old.workspace_id;
    if new.stage is distinct from old.stage then
      if not staff and not (new.stage = 'Removed' and old.stage in ('Targeting','Outreach Draft')) then raise exception 'Pipeline stages are updated by your BANAHUB advisor'; end if;
      if new.stage not in ('Paused','Removed','Closed') and not public.ws_paid_write(c.workspace_id) then raise exception 'This workspace is read-only (subscription not active)'; end if;
      if new.stage = 'Contacted' and old.stage <> 'Contacted' and current_setting('ws.send', true) is distinct from 'on' then
        raise exception 'Use "Log as contacted" so both approvals are checked';
      end if;
      if new.stage in ('Replied','Meeting Booked','Due Diligence') and old.stage not in ('Contacted','Replied','Meeting Booked','Due Diligence') then
        raise exception 'An investor must be contacted before %', new.stage;
      end if;
      if new.stage = 'Replied' and new.replied_at is null then new.replied_at := now(); end if;
      if new.stage in ('Replied','Meeting Booked','Due Diligence') then new.reply_pending_confirm := false; end if;
      new.stage_changed_at := now();
    end if;
    if not staff and (new.contacted_at, new.replied_at, new.meeting_at, new.outcome, new.channel, new.message_id) is distinct from
                     (old.contacted_at, old.replied_at, old.meeting_at, old.outcome, old.channel, old.message_id) then
      raise exception 'Only your BANAHUB advisor can update outreach tracking';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists ci_before on public.campaign_investors;
create trigger ci_before before insert or update on public.campaign_investors for each row execute function public.ci_before();
create or replace function public.ci_after() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and (new.stage = 'Removed') is distinct from (old.stage = 'Removed')) then
    update campaigns set list_version = list_version + 1, updated_at = now() where id = new.campaign_id;   -- list changed: approvals start again
  end if;
  if tg_op = 'INSERT' or new.stage is distinct from old.stage then
    insert into campaign_stage_history (workspace_id, campaign_id, campaign_investor_id, from_stage, to_stage, actor_id)
    values (new.workspace_id, new.campaign_id, new.id, case when tg_op = 'UPDATE' then old.stage end, new.stage, auth.uid());
  end if;
  return null;
end $$;
drop trigger if exists ci_after on public.campaign_investors;
create trigger ci_after after insert or update on public.campaign_investors for each row execute function public.ci_after();

-- campaigns: staff run them; cancelled/free workspaces cannot run a campaign
create or replace function public.camp_before() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' then
    if not public.ws_paid_write(new.workspace_id) then raise exception 'A Paid Workspace is required to run a campaign'; end if;
    new.created_by := coalesce(auth.uid(), new.created_by); new.list_version := 0; new.company_confirmed_at := null; new.company_confirmed_by := null;
  else
    new.list_version := greatest(new.list_version, old.list_version);
    if (new.company_confirmed_at, new.company_confirmed_by) is distinct from (old.company_confirmed_at, old.company_confirmed_by) and current_setting('ws.confirm', true) is distinct from 'on' then
      raise exception 'The company confirms the mandate from its workspace';
    end if;
    if (new.raise_amount, new.stage, new.sectors, new.geography) is distinct from (old.raise_amount, old.stage, old.sectors, old.geography) then
      new.company_confirmed_at := null; new.company_confirmed_by := null;   -- mandate changed: company must confirm again
    end if;
    if new.status is distinct from old.status and new.status not in ('Paused','Closed') and not public.ws_paid_write(new.workspace_id) then
      raise exception 'This workspace cannot run a campaign (subscription not active)';
    end if;
    if new.status = 'Closed' and old.status <> 'Closed' then new.closed_at := now(); end if;
  end if;
  return new;
end $$;
drop trigger if exists camp_before on public.campaigns;
create trigger camp_before before insert or update on public.campaigns for each row execute function public.camp_before();

-- messages: editing an approved/pending message creates a new version (old approvals no longer count); "sent" needs both approvals
create or replace function public.ws_approved(p_type text, p_id uuid, p_version int) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from approvals where target_type = p_type and target_id = p_id and target_version = p_version and side = 'company' and decision = 'approved')
     and exists (select 1 from approvals where target_type = p_type and target_id = p_id and target_version = p_version and side = 'advisor' and decision = 'approved')
     and not exists (select 1 from approvals where target_type = p_type and target_id = p_id and target_version = p_version and decision = 'rejected');
$$;
create or replace function public.om_before() returns trigger language plpgsql security definer set search_path = public as $$
declare c campaigns;
begin
  select * into c from campaigns where id = new.campaign_id;
  new.workspace_id := c.workspace_id; new.updated_at := now();
  if tg_op = 'INSERT' then
    if not public.ws_paid_write(c.workspace_id) then raise exception 'A Paid Workspace is required for outreach drafts'; end if;
    if new.campaign_investor_id is not null and not exists (select 1 from campaign_investors where id = new.campaign_investor_id and campaign_id = new.campaign_id) then
      raise exception 'Investor is not on this campaign';
    end if;
    new.status := 'draft'; new.version := 1; new.sent_at := null; new.sent_by := null; new.created_by := coalesce(auth.uid(), new.created_by);
    return new;
  end if;
  if old.status = 'sent' then raise exception 'A sent message cannot be changed'; end if;
  if (new.body, new.subject, new.channel) is distinct from (old.body, old.subject, old.channel) then
    if not public.ws_paid_write(c.workspace_id) then raise exception 'This workspace is read-only (subscription not active)'; end if;
    new.version := old.version + 1;
    new.status := case when old.status in ('approved','pending_approval','rejected') then 'pending_approval' else 'draft' end;
  end if;
  if new.status = 'approved' and not public.ws_approved('message', new.id, new.version) then
    raise exception 'Both the company and the BANAHUB advisor must approve version % first', new.version;
  end if;
  if new.status = 'sent' then
    if current_setting('ws.send', true) is distinct from 'on' then raise exception 'Use "Log as contacted" to record a send'; end if;
    if not public.ws_approved('message', new.id, new.version) then raise exception 'No send without both approvals'; end if;
  end if;
  return new;
end $$;
drop trigger if exists om_before on public.outreach_messages;
create trigger om_before before insert or update on public.outreach_messages for each row execute function public.om_before();

-- approvals are only created through ws_approve (no direct inserts); side comes from the approver's role
create or replace function public.ws_approve(p_type text, p_id uuid, p_decision text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ws uuid; camp uuid; ver int; r text; v_side text; m outreach_messages; c campaigns; done boolean;
begin
  if p_decision not in ('approved','rejected') then raise exception 'Invalid decision'; end if;
  if p_type = 'message' then
    select * into m from outreach_messages where id = p_id; if m.id is null then raise exception 'Message not found'; end if;
    ws := m.workspace_id; camp := m.campaign_id; ver := m.version;
    if m.status = 'sent' then raise exception 'Already sent'; end if;
  elsif p_type = 'investor_list' then
    select * into c from campaigns where id = p_id; if c.id is null then raise exception 'Campaign not found'; end if;
    ws := c.workspace_id; camp := c.id; ver := c.list_version;
    if ver = 0 or not exists (select 1 from campaign_investors where campaign_id = c.id and stage <> 'Removed') then raise exception 'The investor list is empty'; end if;
  else raise exception 'Unsupported approval type'; end if;
  r := public.ws_role(ws);
  v_side := case when r in ('admin','advisor') then 'advisor' when r = 'founder_admin' then 'company' else null end;
  if v_side is null then raise exception 'Only the company founder-admin or the BANAHUB advisor can approve'; end if;
  if not public.ws_paid_write(ws) then raise exception 'This workspace is read-only (subscription not active)'; end if;
  insert into approvals (workspace_id, campaign_id, target_type, target_id, target_version, side, decision, approver_id, note)
  values (ws, camp, p_type, p_id, ver, v_side, p_decision, auth.uid(), p_note)
  on conflict (target_type, target_id, target_version, side) do update set decision = excluded.decision, approver_id = excluded.approver_id, note = excluded.note, created_at = now();
  done := public.ws_approved(p_type, p_id, ver);
  if p_type = 'message' then
    update outreach_messages set status = case when p_decision = 'rejected' then 'rejected' when done then 'approved' else 'pending_approval' end where id = p_id;
  end if;
  if p_type = 'investor_list' and done then
    perform set_config('ws.sys', 'on', true);
    update campaign_investors set stage = 'Approved' where campaign_id = camp and stage in ('Targeting','Outreach Draft');
    perform set_config('ws.sys', 'off', true);
  end if;
  perform public.ws_log(ws, 'approval.' || p_decision, p_type, p_id, jsonb_build_object('side', v_side, 'version', ver, 'complete', done, 'note', p_note));
  return jsonb_build_object('side', v_side, 'version', ver, 'complete', done);
end $$;

-- the only way to record a send: advisor, approved list + approved message at their current versions, paid workspace, not excluded
create or replace function public.ws_log_contacted(p_ci uuid, p_message uuid, p_when timestamptz default now()) returns void
language plpgsql security definer set search_path = public as $$
declare ci campaign_investors; m outreach_messages; c campaigns;
begin
  select * into ci from campaign_investors where id = p_ci; if ci.id is null then raise exception 'Not found'; end if;
  select * into c from campaigns where id = ci.campaign_id;
  select * into m from outreach_messages where id = p_message and campaign_id = c.id;
  if m.id is null then raise exception 'Message not found on this campaign'; end if;
  if m.campaign_investor_id is not null and m.campaign_investor_id <> ci.id then raise exception 'This message was written for a different investor'; end if;
  if not public.ws_staff(c.workspace_id) then raise exception 'Only the BANAHUB advisor logs outreach'; end if;
  if not public.ws_paid_write(c.workspace_id) then raise exception 'This workspace cannot run a campaign (subscription not active)'; end if;
  if c.status in ('Closed','Paused') or c.archived then raise exception 'Campaign is %', c.status; end if;
  if public.ws_excluded(c.workspace_id, ci.investor_id) then raise exception 'Investor is on the exclusion list'; end if;
  if not public.ws_approved('investor_list', c.id, c.list_version) then raise exception 'The investor list needs both approvals (version %)', c.list_version; end if;
  if not public.ws_approved('message', m.id, m.version) then raise exception 'This message needs both approvals (version %)', m.version; end if;
  perform set_config('ws.send', 'on', true);
  update campaign_investors set stage = 'Contacted', contacted_at = p_when, channel = m.channel, message_id = m.id, message_version = m.version where id = ci.id;
  if m.campaign_investor_id is not null then update outreach_messages set status = 'sent', sent_at = p_when, sent_by = auth.uid() where id = m.id; end if;
  perform set_config('ws.send', 'off', true);
  perform public.ws_log(c.workspace_id, 'outreach.contacted', 'campaign_investors', ci.id, jsonb_build_object('channel', m.channel, 'message', m.id, 'version', m.version));
end $$;

-- company confirms the campaign mandate (raise amount, timeline)
create or replace function public.ws_confirm_campaign(p_campaign uuid) returns void language plpgsql security definer set search_path = public as $$
declare c campaigns;
begin
  select * into c from campaigns where id = p_campaign; if c.id is null then raise exception 'Not found'; end if;
  if public.ws_role(c.workspace_id) is distinct from 'founder_admin' then raise exception 'The company founder-admin confirms the mandate'; end if;
  perform set_config('ws.confirm', 'on', true);
  update campaigns set company_confirmed_at = now(), company_confirmed_by = auth.uid() where id = c.id;
  perform set_config('ws.confirm', 'off', true);
end $$;

-- mandate-fit investor search for a workspace (paid). Contact details are not returned to companies.
create or replace function public.ws_investor_search(p_ws uuid, p_q text default null, p_types text[] default '{}', p_limit int default 100)
returns table (investor_id uuid, firm text, category text, hq_region text, person text, person_role text, linkedin_url text,
               verified_contact boolean, score int, band text, reasons text[], flags text[], recent_portfolio text[])
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.ws_paid_read(p_ws) then raise exception 'Upgrade to a Paid Workspace to search mandate-fit investors'; end if;
  return query
  with cand as (
    select i.*, public.ws_fit(p_ws, i.id) b from investors i
     where i.active is not false and coalesce(i.review_status, '') not in ('ben_review','rejected') and coalesce(trim(i.organization), '') <> ''
       and (p_q is null or p_q = '' or lower(i.organization || ' ' || coalesce(i.full_name, '') || ' ' || coalesce(array_to_string(i.focus_sectors, ' '), '')) like '%' || lower(p_q) || '%')
       and (coalesce(cardinality(p_types), 0) = 0 or i.category = any(p_types) or i.investor_type = any(p_types))
       and not public.ws_excluded(p_ws, i.id))
  select c.id, c.organization, c.category, c.hq_region,
         coalesce(nullif(c.full_name, ''), (select p->>'name' from jsonb_array_elements(c.team) p where p->>'name' is not null order by (p->>'primary')::boolean desc nulls last limit 1)),
         (select coalesce(p->>'title', p->>'role') from jsonb_array_elements(c.team) p where p->>'name' is not null order by (p->>'primary')::boolean desc nulls last limit 1),
         c.linkedin_url,
         (c.email is not null and (c.verified_at is not null or c.confidence = 'high')),
         (c.b->>'total')::int, c.b->>'band', array(select jsonb_array_elements_text(c.b->'reasons')), array(select jsonb_array_elements_text(c.b->'flags')),
         (coalesce(c.portfolio, '{}'))[1:5]
    from cand c
   where c.b is not null and (c.b->>'total')::int >= public.ws_min_fit(p_ws) and (c.b->>'sector')::int > 0 and not (c.b->'flags') ? 'ESG / sector exclusion'
   order by (c.b->>'total')::int desc, c.organization
   limit least(coalesce(p_limit, 100), 300);
end $$;

-- campaign stats for the dashboard and weekly updates
create or replace function public.ws_campaign_stats(p_campaign uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c campaigns; s jsonb; contacted int; replied int; meetings int;
begin
  select * into c from campaigns where id = p_campaign;
  if c.id is null or not public.ws_paid_read(c.workspace_id) then return null; end if;
  select jsonb_object_agg(stage, n) into s from (select stage, count(*) n from campaign_investors where campaign_id = c.id group by stage) x;
  select count(*) filter (where contacted_at is not null), count(*) filter (where replied_at is not null), count(*) filter (where meeting_at is not null)
    into contacted, replied, meetings from campaign_investors where campaign_id = c.id and stage <> 'Removed';
  return jsonb_build_object(
    'by_stage', coalesce(s, '{}'), 'contacted', contacted, 'replied', replied, 'meetings', meetings,
    'reply_rate', case when contacted > 0 then round(100.0 * replied / contacted) end,
    'this_week', (select jsonb_build_object(
        'contacted', count(*) filter (where to_stage = 'Contacted'), 'replied', count(*) filter (where to_stage = 'Replied'),
        'meetings', count(*) filter (where to_stage = 'Meeting Booked'))
       from campaign_stage_history where campaign_id = c.id and at >= now() - interval '7 days'),
    'avg_days_in_stage', (select jsonb_object_agg(from_stage, d) from (
        select h.from_stage, round(avg(extract(epoch from h.at - p.at) / 86400)::numeric, 1) d
          from campaign_stage_history h join lateral (
            select at from campaign_stage_history p where p.campaign_investor_id = h.campaign_investor_id and p.at < h.at order by p.at desc limit 1) p on true
         where h.campaign_id = c.id and h.from_stage is not null group by h.from_stage) t),
    'pending_reply_confirmations', (select count(*) from campaign_investors where campaign_id = c.id and reply_pending_confirm));
end $$;

-- weekly update draft (numbers only; advisor edits and publishes)
create or replace function public.ws_weekly_draft(p_campaign uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare c campaigns; st jsonb; wk date := date_trunc('week', now())::date; v_id uuid; nxt text; blk text;
begin
  select * into c from campaigns where id = p_campaign;
  if c.id is null or not public.ws_staff(c.workspace_id) then raise exception 'Only the BANAHUB advisor prepares weekly updates'; end if;
  st := public.ws_campaign_stats(c.id);
  select string_agg('• ' || i.organization || ' — meeting ' || to_char(ci.meeting_at at time zone 'Asia/Singapore', 'Dy DD Mon HH24:MI') || ' SGT', E'\n')
    into nxt from campaign_investors ci join investors i on i.id = ci.investor_id where ci.campaign_id = c.id and ci.meeting_at > now();
  blk := concat_ws(E'\n',
    case when not public.ws_approved('investor_list', c.id, c.list_version) then '• Investor list (version ' || c.list_version || ') still needs approval' end,
    (select '• ' || count(*) || ' message draft(s) awaiting approval' from outreach_messages where campaign_id = c.id and status in ('draft','pending_approval') having count(*) > 0),
    case when c.company_confirmed_at is null then '• Company has not yet confirmed the campaign mandate' end);
  insert into campaign_updates (campaign_id, workspace_id, week_start, stats, body, next_steps, blockers)
  values (c.id, c.workspace_id, wk, st,
    format(E'This week: %s contacted, %s replied, %s meeting(s) booked.\nTotal so far: %s contacted, %s replied (%s%% reply rate), %s meeting(s).',
      st->'this_week'->>'contacted', st->'this_week'->>'replied', st->'this_week'->>'meetings',
      st->>'contacted', st->>'replied', coalesce(st->>'reply_rate', '–'), st->>'meetings'),
    coalesce(nxt, ''), coalesce(blk, ''))
  on conflict (campaign_id, week_start) do update set stats = excluded.stats, body = case when campaign_updates.status = 'draft' then excluded.body else campaign_updates.body end
  returning campaign_updates.id into v_id;
  return v_id;
end $$;

-- readiness: founders edit the narrative; advisors review
create or replace function public.rr_before() returns trigger language plpgsql security definer set search_path = public as $$
declare staff boolean := auth.uid() is null or public.ws_staff(new.workspace_id);
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' and not staff then
    if (new.status, new.score, new.label, new.dimensions, new.gaps, new.targeting, new.reviewed_by, new.reviewed_at, new.review_note)
       is distinct from (old.status, old.score, old.label, old.dimensions, old.gaps, old.targeting, old.reviewed_by, old.reviewed_at, old.review_note) then
      raise exception 'Founders can edit the narrative; scores and gaps are reviewed by the BANAHUB advisor';
    end if;
    if not public.ws_paid_write(new.workspace_id) then raise exception 'This workspace is read-only (subscription not active)'; end if;
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status and new.status in ('reviewed','rejected') then new.reviewed_by := auth.uid(); new.reviewed_at := now(); end if;
  if new.score is not null then new.label := case when new.score >= 75 then 'Ready to test' when new.score >= 50 then 'Almost ready' else 'Not yet' end; end if;
  return new;
end $$;
drop trigger if exists rr_before on public.readiness_reports;
create trigger rr_before before insert or update on public.readiness_reports for each row execute function public.rr_before();

create or replace function public.excl_before() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then new.added_by := auth.uid(); new.email := lower(trim(new.email)); end if;
  return new;
end $$;
drop trigger if exists excl_before on public.exclusion_lists;
create trigger excl_before before insert on public.exclusion_lists for each row execute function public.excl_before();
-- adding an exclusion removes that investor from open campaign lists (before contact)
create or replace function public.excl_after() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('ws.sys', 'on', true);
  update campaign_investors ci set stage = 'Removed', notes = concat_ws(E'\n', notes, 'Removed: added to exclusion list')
   where ci.workspace_id = new.workspace_id and ci.stage in ('Targeting','Outreach Draft','Approved') and public.ws_excluded(new.workspace_id, ci.investor_id);
  perform set_config('ws.sys', 'off', true);
  return null;
end $$;
drop trigger if exists excl_after on public.exclusion_lists;
create trigger excl_after after insert on public.exclusion_lists for each row execute function public.excl_after();

create or replace function public.wsd_before() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (auth.uid() is null or public.ws_staff(new.workspace_id) or public.ws_paid_write(new.workspace_id)) then raise exception 'Document storage is part of the Paid Workspace'; end if;
    if new.path is not null and split_part(new.path, '/', 1) <> new.workspace_id::text then raise exception 'Invalid file path'; end if;
    new.uploaded_by := auth.uid();
    select coalesce(max(version), 0) + 1 into new.version from workspace_documents where workspace_id = new.workspace_id and kind = new.kind and new.kind in ('deck','financials');
    if new.kind in ('deck','financials') then update workspace_documents set is_current = false where workspace_id = new.workspace_id and kind = new.kind; end if;
  elsif new.share_with_investors is distinct from old.share_with_investors and public.ws_role(new.workspace_id) is distinct from 'founder_admin' then
    raise exception 'Only the company founder-admin can consent to sharing documents';
  end if;
  return new;
end $$;
drop trigger if exists wsd_before on public.workspace_documents;
create trigger wsd_before before insert or update on public.workspace_documents for each row execute function public.wsd_before();

-- create a workspace automatically when BANAHUB accepts a capital raise (company approval)
create or replace function public.dr_workspace_on_accept() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ws.creating', true) is distinct from 'on' and new.review_status = 'accepted' and (tg_op = 'INSERT' or old.review_status is distinct from 'accepted')
     and new.submitted_by is not null and not exists (select 1 from workspaces where deal_room_id = new.id) then
    insert into workspaces (deal_room_id, company_id, owner_id, name, status, sectors, stage, geography, raise_amount, currency, ticket_min, target_close_date, instrument, company_summary, created_by)
    values (new.id, new.company_id, new.submitted_by, coalesce(nullif(new.company_name, ''), new.name, 'Workspace'), 'active', coalesce(new.sectors, '{}'), new.stage,
            coalesce(array_remove(string_to_array(new.geography, ','), ''), '{}'), new.target_raise, coalesce(new.currency, 'SGD'), new.min_ticket, new.close_date,
            coalesce(new.instrument, new.investment_type), new.description, auth.uid());
  end if;
  return null;
end $$;
drop trigger if exists dr_workspace_on_accept on public.deal_rooms;
create trigger dr_workspace_on_accept after insert or update of review_status on public.deal_rooms for each row execute function public.dr_workspace_on_accept();

-- activity logging on every workspace table
do $$ declare t text; begin
  foreach t in array array['workspaces','workspace_members','workspace_documents','exclusion_lists','campaigns','campaign_investors','outreach_messages','campaign_updates','readiness_reports'] loop
    execute format('drop trigger if exists zz_ws_activity on public.%I', t);
    execute format('create trigger zz_ws_activity after insert or update or delete on public.%I for each row execute function public.ws_activity_trg()', t);
  end loop;
end $$;

-- ───────────────────────── RLS ─────────────────────────
do $$ declare t text; begin
  foreach t in array array['workspace_plans','workspaces','workspace_members','workspace_subscriptions','workspace_documents','workspace_doc_access','workspace_activity',
                           'exclusion_lists','campaigns','campaign_investors','campaign_stage_history','outreach_messages','approvals','campaign_updates',
                           'readiness_reports','readiness_chats','readiness_memory'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

alter table public.workspace_user_grants enable row level security;
alter table public.workspace_trials enable row level security;
drop policy if exists wug_admin on public.workspace_user_grants; create policy wug_admin on public.workspace_user_grants for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists wug_own on public.workspace_user_grants;   create policy wug_own on public.workspace_user_grants for select to authenticated using (user_id = auth.uid());
drop policy if exists wtr_admin on public.workspace_trials;      create policy wtr_admin on public.workspace_trials for select to authenticated using (public.is_admin() or user_id = auth.uid());
-- audit grants into every affected workspace's log
create or replace function public.wug_audit() returns trigger language plpgsql security definer set search_path = public as $$
declare r record; u uuid := coalesce(new.user_id, old.user_id);
begin
  for r in select workspace_id from workspace_members where user_id = u and role = 'founder_admin' and status = 'active' loop
    perform public.ws_log(r.workspace_id, case when tg_op = 'DELETE' then 'billing.comp_revoked' else 'billing.comp_granted' end, 'workspace_user_grants', null,
      jsonb_build_object('source', 'manual', 'user', u, 'until', case when tg_op = 'DELETE' then null else new.access_until end, 'notes', case when tg_op = 'DELETE' then old.note else new.note end));
  end loop;
  return null;
end $$;
drop trigger if exists wug_audit on public.workspace_user_grants;
create trigger wug_audit after insert or update or delete on public.workspace_user_grants for each row execute function public.wug_audit();

drop policy if exists wp_read on public.workspace_plans;      create policy wp_read on public.workspace_plans for select to authenticated using (active or public.is_admin());
drop policy if exists wp_admin on public.workspace_plans;     create policy wp_admin on public.workspace_plans for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists ws_read on public.workspaces;           create policy ws_read on public.workspaces for select to authenticated using (public.ws_can_read(id));
drop policy if exists ws_insert on public.workspaces;         create policy ws_insert on public.workspaces for insert to authenticated with check (public.is_admin() or public.os_role() in ('ceo_admin','advisor'));
drop policy if exists ws_update on public.workspaces;         create policy ws_update on public.workspaces for update to authenticated using (public.ws_role(id) in ('admin','advisor','founder_admin')) with check (public.ws_role(id) in ('admin','advisor','founder_admin'));

drop policy if exists wsm_read on public.workspace_members;   create policy wsm_read on public.workspace_members for select to authenticated using (public.ws_can_read(workspace_id));
drop policy if exists wsm_write on public.workspace_members;  create policy wsm_write on public.workspace_members for insert to authenticated with check (public.ws_role(workspace_id) in ('admin','advisor','founder_admin'));
drop policy if exists wsm_update on public.workspace_members; create policy wsm_update on public.workspace_members for update to authenticated using (public.ws_role(workspace_id) in ('admin','advisor','founder_admin')) with check (public.ws_role(workspace_id) in ('admin','advisor','founder_admin'));

drop policy if exists wss_read on public.workspace_subscriptions; create policy wss_read on public.workspace_subscriptions for select to authenticated using (public.ws_can_read(workspace_id));
drop policy if exists wss_admin on public.workspace_subscriptions; create policy wss_admin on public.workspace_subscriptions for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists wsd_read on public.workspace_documents;   create policy wsd_read on public.workspace_documents for select to authenticated using (public.ws_paid_read(workspace_id));
drop policy if exists wsd_insert on public.workspace_documents; create policy wsd_insert on public.workspace_documents for insert to authenticated with check (public.ws_can_edit(workspace_id));
drop policy if exists wsd_update on public.workspace_documents; create policy wsd_update on public.workspace_documents for update to authenticated using (public.ws_can_edit(workspace_id)) with check (public.ws_can_edit(workspace_id));

drop policy if exists wsda_read on public.workspace_doc_access; create policy wsda_read on public.workspace_doc_access for select to authenticated using (public.ws_role(workspace_id) in ('admin','advisor','founder_admin'));
drop policy if exists wsda_ins on public.workspace_doc_access;  create policy wsda_ins on public.workspace_doc_access for insert to authenticated with check (public.ws_can_read(workspace_id) and user_id = auth.uid());

drop policy if exists wsa_read on public.workspace_activity;    create policy wsa_read on public.workspace_activity for select to authenticated using (public.ws_can_read(workspace_id));

drop policy if exists excl_read on public.exclusion_lists;      create policy excl_read on public.exclusion_lists for select to authenticated using (public.ws_can_read(workspace_id));
drop policy if exists excl_ins on public.exclusion_lists;       create policy excl_ins on public.exclusion_lists for insert to authenticated with check (public.ws_can_edit(workspace_id));
drop policy if exists excl_del on public.exclusion_lists;       create policy excl_del on public.exclusion_lists for delete to authenticated using (public.ws_role(workspace_id) in ('admin','advisor','founder_admin'));

drop policy if exists camp_read on public.campaigns;            create policy camp_read on public.campaigns for select to authenticated using (public.ws_paid_read(workspace_id));
drop policy if exists camp_ins on public.campaigns;             create policy camp_ins on public.campaigns for insert to authenticated with check (public.ws_staff(workspace_id));
drop policy if exists camp_upd on public.campaigns;             create policy camp_upd on public.campaigns for update to authenticated using (public.ws_staff(workspace_id)) with check (public.ws_staff(workspace_id));

drop policy if exists ci_read on public.campaign_investors;     create policy ci_read on public.campaign_investors for select to authenticated using (public.ws_paid_read(workspace_id));
drop policy if exists ci_ins on public.campaign_investors;      create policy ci_ins on public.campaign_investors for insert to authenticated with check (public.ws_can_edit(workspace_id) and exists (select 1 from campaigns c where c.id = campaign_id and c.workspace_id = campaign_investors.workspace_id));
drop policy if exists ci_upd on public.campaign_investors;      create policy ci_upd on public.campaign_investors for update to authenticated using (public.ws_can_edit(workspace_id)) with check (public.ws_can_edit(workspace_id));

drop policy if exists csh_read on public.campaign_stage_history; create policy csh_read on public.campaign_stage_history for select to authenticated using (public.ws_paid_read(workspace_id));

drop policy if exists om_read on public.outreach_messages;      create policy om_read on public.outreach_messages for select to authenticated using (public.ws_paid_read(workspace_id));
drop policy if exists om_ins on public.outreach_messages;       create policy om_ins on public.outreach_messages for insert to authenticated with check (public.ws_can_edit(workspace_id) and exists (select 1 from campaigns c where c.id = campaign_id and c.workspace_id = outreach_messages.workspace_id));
drop policy if exists om_upd on public.outreach_messages;       create policy om_upd on public.outreach_messages for update to authenticated using (public.ws_can_edit(workspace_id)) with check (public.ws_can_edit(workspace_id));

drop policy if exists appr_read on public.approvals;            create policy appr_read on public.approvals for select to authenticated using (public.ws_paid_read(workspace_id));

drop policy if exists cu_read on public.campaign_updates;       create policy cu_read on public.campaign_updates for select to authenticated using (public.ws_staff(workspace_id) or (public.ws_paid_read(workspace_id) and status = 'published'));
drop policy if exists cu_upd on public.campaign_updates;        create policy cu_upd on public.campaign_updates for update to authenticated using (public.ws_staff(workspace_id)) with check (public.ws_staff(workspace_id));

drop policy if exists rr_read on public.readiness_reports;      create policy rr_read on public.readiness_reports for select to authenticated using (public.ws_paid_read(workspace_id));
drop policy if exists rr_upd on public.readiness_reports;       create policy rr_upd on public.readiness_reports for update to authenticated using (public.ws_role(workspace_id) in ('admin','advisor','founder_admin','editor')) with check (public.ws_role(workspace_id) in ('admin','advisor','founder_admin','editor'));

drop policy if exists rc_read on public.readiness_chats;        create policy rc_read on public.readiness_chats for select to authenticated using (public.ws_paid_read(workspace_id));
drop policy if exists rm_read on public.readiness_memory;       create policy rm_read on public.readiness_memory for select to authenticated using (public.ws_paid_read(workspace_id));

-- RPCs callable by signed-in users (each checks roles itself)
revoke all on function public.ws_approve(text, uuid, text, text), public.ws_log_contacted(uuid, uuid, timestamptz), public.ws_confirm_campaign(uuid),
  public.ws_investor_search(uuid, text, text[], int), public.ws_campaign_stats(uuid), public.ws_weekly_draft(uuid), public.ws_accept_invites(),
  public.ws_log(uuid, text, text, uuid, jsonb) from public, anon;
grant execute on function public.ws_approve(text, uuid, text, text), public.ws_log_contacted(uuid, uuid, timestamptz), public.ws_confirm_campaign(uuid),
  public.ws_investor_search(uuid, text, text[], int), public.ws_campaign_stats(uuid), public.ws_weekly_draft(uuid), public.ws_accept_invites(),
  public.ws_role(uuid), public.ws_status(uuid), public.ws_seat_limit(uuid), public.ws_min_fit(uuid) to authenticated;
revoke execute on function public.ws_log(uuid, text, text, uuid, jsonb) from authenticated;
revoke execute on function public.ws_fit(uuid, uuid), public.ws_fit_ok(uuid, uuid, text[]), public.ws_excluded(uuid, uuid) from public, anon, authenticated;

-- ───────────────────────── storage: workspace documents ─────────────────────────
create or replace function public.ws_uuid(t text) returns uuid language sql immutable as $$
  select case when t ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t::uuid end;
$$;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('workspace-docs', 'workspace-docs', false, 52428800,
  array['application/pdf','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/csv',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;
drop policy if exists wsdocs_read on storage.objects;
create policy wsdocs_read on storage.objects for select to authenticated
  using (bucket_id = 'workspace-docs' and public.ws_paid_read(public.ws_uuid(split_part(name, '/', 1))));
drop policy if exists wsdocs_write on storage.objects;
create policy wsdocs_write on storage.objects for insert to authenticated
  with check (bucket_id = 'workspace-docs' and public.ws_can_edit(public.ws_uuid(split_part(name, '/', 1)))
              and (public.ws_staff(public.ws_uuid(split_part(name, '/', 1))) or public.ws_paid_write(public.ws_uuid(split_part(name, '/', 1)))));

notify pgrst, 'reload schema';
