-- 40: Client Workspace additions — raise checklist, investor updates + KPIs (company + advisor approval),
-- investor portal on shared deal rooms (NDA click-through, teaser, Q&A, interest / meeting requests, watchlist), investor mandate,
-- and public pricing for the /client-workspace page. Advisory only: nothing here sends messages or makes introductions.

-- ── helpers ───────────────────────────────────────────────
create or replace function public.dr_investor(p_dr uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from data_room_access a where a.deal_room_id = p_dr and a.grantee_id = auth.uid() and a.revoked_at is null and (a.expires_at is null or a.expires_at > now()));
$$;
create table if not exists public.dr_nda (
  deal_room_id uuid not null references public.deal_rooms(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade default auth.uid(),
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  firm text check (firm is null or length(firm) <= 160),
  version int not null default 1,
  accepted_at timestamptz not null default now(),
  primary key (deal_room_id, user_id)
);
create or replace function public.dr_nda_ok(p_dr uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.dr_investor(p_dr) and exists (select 1 from dr_nda n where n.deal_room_id = p_dr and n.user_id = auth.uid());
$$;
-- the company side of a deal room: its workspace team, the submitter, BANAHUB staff
create or replace function public.dr_company(p_dr uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or exists (select 1 from deal_rooms d where d.id = p_dr and d.submitted_by = auth.uid())
      or exists (select 1 from workspaces w where w.deal_room_id = p_dr and public.ws_role(w.id) in ('admin','advisor','founder_admin','editor','viewer'));
$$;
-- data room files for a shared raise now need the NDA to be accepted first (owners and staff unchanged)
create or replace function public.dr_granted(p_deal uuid, p_inv uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from data_room_access a where a.grantee_id = auth.uid() and a.revoked_at is null
    and (a.expires_at is null or a.expires_at > now())
    and ((p_deal is not null and a.deal_room_id = p_deal and exists (select 1 from dr_nda n where n.deal_room_id = p_deal and n.user_id = auth.uid()))
      or (p_inv is not null and a.investor_id = p_inv)))
$$;
alter table public.dr_nda enable row level security;
drop policy if exists dr_nda_own on public.dr_nda;
create policy dr_nda_own on public.dr_nda for select using (user_id = auth.uid() or public.dr_company(deal_room_id));
drop policy if exists dr_nda_accept on public.dr_nda;
create policy dr_nda_accept on public.dr_nda for insert with check (user_id = auth.uid() and public.dr_investor(deal_room_id));
grant select, insert on public.dr_nda to authenticated;

-- ── raise checklist ───────────────────────────────────────
create table if not exists public.ws_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 200),
  category text check (category is null or length(category) <= 60),
  owner_label text check (owner_label is null or length(owner_label) <= 80),
  due_date date,
  status text not null default 'todo' check (status in ('todo','doing','done')),
  document_id uuid references public.workspace_documents(id) on delete set null,
  notes text check (notes is null or length(notes) <= 2000),
  sort int not null default 0,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists ws_tasks_ws_idx on public.ws_tasks(workspace_id, sort);
alter table public.ws_tasks enable row level security;
drop policy if exists ws_tasks_read on public.ws_tasks;  create policy ws_tasks_read on public.ws_tasks for select using (public.ws_can_read(workspace_id));
drop policy if exists ws_tasks_write on public.ws_tasks; create policy ws_tasks_write on public.ws_tasks for all using (public.ws_can_edit(workspace_id)) with check (public.ws_can_edit(workspace_id));
grant select, insert, update, delete on public.ws_tasks to authenticated;

-- standard checklist (only fills an empty list)
create or replace function public.ws_seed_checklist(p_ws uuid) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.ws_can_edit(p_ws) then raise exception 'Not allowed'; end if;
  if exists (select 1 from ws_tasks where workspace_id = p_ws) then return 0; end if;
  insert into ws_tasks (workspace_id, category, title, sort) values
   (p_ws,'Story','Investor deck (12–15 slides) reviewed by advisor',1),
   (p_ws,'Story','One-page teaser for first contact',2),
   (p_ws,'Story','Use of funds tied to 18–24 month milestones',3),
   (p_ws,'Financials','Historical P&L, balance sheet and cash flow (last 2–3 years)',4),
   (p_ws,'Financials','Financial model with assumptions and scenarios',5),
   (p_ws,'Financials','Unit economics and cohort data',6),
   (p_ws,'Company','Cap table, fully diluted, with option pool',7),
   (p_ws,'Company','Constitution, shareholder agreement and past round documents',8),
   (p_ws,'Company','Board, governance and key policies',9),
   (p_ws,'Legal','IP ownership and assignments',10),
   (p_ws,'Legal','Material contracts and customer agreements',11),
   (p_ws,'Legal','Licences, regulatory and compliance position',12),
   (p_ws,'Team','Founder and management bios, org chart, hiring plan',13),
   (p_ws,'Process','Target investor list approved by company and advisor',14),
   (p_ws,'Process','Data room organised and access rules agreed',15),
   (p_ws,'Process','Term sheet priorities and walk-away points agreed with lawyers',16);
  get diagnostics n = row_count; return n;
end $$;
grant execute on function public.ws_seed_checklist(uuid) to authenticated;

-- ── investor updates + KPIs ───────────────────────────────
create table if not exists public.ws_updates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 160),
  period date,
  body text check (body is null or length(body) <= 20000),
  kpis jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft','submitted','published')),
  company_approved_by uuid, company_approved_at timestamptz,
  advisor_approved_by uuid, advisor_approved_at timestamptz,
  published_at timestamptz,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists ws_updates_ws_idx on public.ws_updates(workspace_id, created_at desc);
create or replace function public.ws_updates_before() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if current_setting('ws.upd', true) = 'on' then return new; end if;   -- set only by ws_update_action()
  if tg_op = 'INSERT' then
    new.status := 'draft'; new.company_approved_by := null; new.company_approved_at := null; new.advisor_approved_by := null; new.advisor_approved_at := null; new.published_at := null;
  else
    if new.status is distinct from old.status or new.company_approved_by is distinct from old.company_approved_by or new.advisor_approved_by is distinct from old.advisor_approved_by or new.published_at is distinct from old.published_at then
      raise exception 'Use Submit / Approve to change an update''s status';
    end if;
    if (new.title, new.body, new.kpis, new.period) is distinct from (old.title, old.body, old.kpis, old.period) then
      -- any edit needs both approvals again; a published update is taken down until re-approved
      new.status := 'draft'; new.company_approved_by := null; new.company_approved_at := null; new.advisor_approved_by := null; new.advisor_approved_at := null; new.published_at := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists ws_updates_before on public.ws_updates;
create trigger ws_updates_before before insert or update on public.ws_updates for each row execute function public.ws_updates_before();
-- submit (founder-admin = company approval) → approve & publish (BANAHUB advisor/admin); unpublish (either side)
create or replace function public.ws_update_action(p_id uuid, p_action text) returns public.ws_updates language plpgsql security definer set search_path = public as $$
declare u ws_updates; r text;
begin
  select * into u from ws_updates where id = p_id; if u.id is null then raise exception 'Update not found'; end if;
  r := public.ws_role(u.workspace_id);
  if not public.ws_paid_write(u.workspace_id) and r not in ('admin','advisor') then raise exception 'Investor updates are part of the Paid Workspace'; end if;
  perform set_config('ws.upd', 'on', true);
  if p_action = 'submit' then
    if r <> 'founder_admin' then raise exception 'Only the founder-admin can approve for the company'; end if;
    update ws_updates set status = 'submitted', company_approved_by = auth.uid(), company_approved_at = now() where id = p_id returning * into u;
  elsif p_action = 'approve' then
    if r not in ('admin','advisor') then raise exception 'Only the BANAHUB advisor can give the second approval'; end if;
    if u.company_approved_by is null then raise exception 'The company must approve first'; end if;
    update ws_updates set status = 'published', advisor_approved_by = auth.uid(), advisor_approved_at = now(), published_at = now() where id = p_id returning * into u;
  elsif p_action = 'unpublish' then
    if r not in ('admin','advisor','founder_admin') then raise exception 'Not allowed'; end if;
    update ws_updates set status = 'draft', company_approved_by = null, company_approved_at = null, advisor_approved_by = null, advisor_approved_at = null, published_at = null where id = p_id returning * into u;
  else raise exception 'Unknown action'; end if;
  perform set_config('ws.upd', 'off', true);
  perform public.ws_log(u.workspace_id, 'update.' || p_action, 'ws_updates', u.id, jsonb_build_object('title', u.title));
  return u;
end $$;
grant execute on function public.ws_update_action(uuid, text) to authenticated;
alter table public.ws_updates enable row level security;
drop policy if exists ws_updates_team on public.ws_updates;
create policy ws_updates_team on public.ws_updates for select using (public.ws_can_read(workspace_id));
drop policy if exists ws_updates_investor on public.ws_updates;
create or replace function public.ws_investor_ok(p_ws uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select public.dr_nda_ok(w.deal_room_id) from workspaces w where w.id = p_ws), false);
$$;
create policy ws_updates_investor on public.ws_updates for select using (status = 'published' and public.ws_investor_ok(workspace_id));
drop policy if exists ws_updates_write on public.ws_updates;
create policy ws_updates_write on public.ws_updates for insert with check (public.ws_can_edit(workspace_id) and (public.ws_paid_write(workspace_id) or public.ws_staff(workspace_id)));
drop policy if exists ws_updates_edit on public.ws_updates;
create policy ws_updates_edit on public.ws_updates for update using (public.ws_can_edit(workspace_id)) with check (public.ws_can_edit(workspace_id));
drop policy if exists ws_updates_del on public.ws_updates;
create policy ws_updates_del on public.ws_updates for delete using (public.ws_can_edit(workspace_id) and status <> 'published');
grant select, insert, update, delete on public.ws_updates to authenticated;

-- ── investor Q&A and interest / meeting requests ──────────
create table if not exists public.dr_questions (
  id uuid primary key default gen_random_uuid(),
  deal_room_id uuid not null references public.deal_rooms(id) on delete cascade,
  asker_id uuid not null references public.users(id) on delete cascade default auth.uid(),
  question text not null check (length(trim(question)) between 3 and 2000),
  answer text check (answer is null or length(answer) <= 5000),
  answered_by uuid, answered_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.dr_signals (
  id uuid primary key default gen_random_uuid(),
  deal_room_id uuid not null references public.deal_rooms(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade default auth.uid(),
  kind text not null check (kind in ('interest','meeting','pass')),
  amount_hint numeric check (amount_hint is null or amount_hint >= 0), currency text,
  note text check (note is null or length(note) <= 2000),
  preferred_times text check (preferred_times is null or length(preferred_times) <= 500),
  status text not null default 'new' check (status in ('new','acknowledged','closed')),
  created_at timestamptz not null default now()
);
create or replace function public.dr_q_before() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.question is distinct from old.question or new.asker_id is distinct from old.asker_id or new.deal_room_id is distinct from old.deal_room_id then raise exception 'Questions cannot be edited'; end if;
    if new.answer is distinct from old.answer then new.answered_by := auth.uid(); new.answered_at := now(); end if;
  else new.answer := null; new.answered_by := null; new.answered_at := null;
  end if;
  return new;
end $$;
drop trigger if exists dr_q_before on public.dr_questions;
create trigger dr_q_before before insert or update on public.dr_questions for each row execute function public.dr_q_before();
create or replace function public.dr_s_before() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (new.kind, new.amount_hint, new.note, new.preferred_times, new.user_id, new.deal_room_id) is distinct from (old.kind, old.amount_hint, old.note, old.preferred_times, old.user_id, old.deal_room_id) then
    raise exception 'Only the status can be changed';
  end if;
  if tg_op = 'INSERT' then new.status := 'new'; end if;
  return new;
end $$;
drop trigger if exists dr_s_before on public.dr_signals;
create trigger dr_s_before before insert or update on public.dr_signals for each row execute function public.dr_s_before();
-- alert BANAHUB + log on the workspace
create or replace function public.dr_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare w uuid; c text; who text; uid uuid; what text;
begin
  if tg_table_name = 'dr_questions' then uid := new.asker_id; what := 'question';
  else uid := new.user_id; what := new.kind; end if;
  select id into w from workspaces where deal_room_id = new.deal_room_id limit 1;
  select company_name into c from deal_rooms where id = new.deal_room_id;
  select coalesce(full_name, email) into who from users where id = uid;
  insert into admin_notifications (title, body) values (
    'Investor ' || what || ' — ' || coalesce(c, 'raise'),
    coalesce(who, 'An investor') || case when what = 'question' then ' asked a question.' when what = 'meeting' then ' requested a meeting.' when what = 'interest' then ' indicated interest.' else ' passed.' end || ' See the workspace → Investor room.');
  if w is not null then perform public.ws_log(w, 'investor.' || what, tg_table_name, new.id, null); end if;
  return null;
end $$;
drop trigger if exists dr_q_notify on public.dr_questions;
create trigger dr_q_notify after insert on public.dr_questions for each row execute function public.dr_notify();
drop trigger if exists dr_s_notify on public.dr_signals;
create trigger dr_s_notify after insert on public.dr_signals for each row execute function public.dr_notify();
alter table public.dr_questions enable row level security;
alter table public.dr_signals enable row level security;
drop policy if exists dr_q_read on public.dr_questions;  create policy dr_q_read on public.dr_questions for select using (asker_id = auth.uid() or public.dr_company(deal_room_id));
drop policy if exists dr_q_ask on public.dr_questions;   create policy dr_q_ask on public.dr_questions for insert with check (asker_id = auth.uid() and public.dr_nda_ok(deal_room_id));
drop policy if exists dr_q_answer on public.dr_questions; create or replace function public.dr_company_edit(p_dr uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or exists (select 1 from deal_rooms d where d.id = p_dr and d.submitted_by = auth.uid())
      or exists (select 1 from workspaces w where w.deal_room_id = p_dr and public.ws_role(w.id) in ('admin','advisor','founder_admin','editor'));
$$;
create policy dr_q_answer on public.dr_questions for update using (public.dr_company_edit(deal_room_id)) with check (public.dr_company_edit(deal_room_id));
drop policy if exists dr_s_read on public.dr_signals;  create policy dr_s_read on public.dr_signals for select using (user_id = auth.uid() or public.dr_company(deal_room_id));
drop policy if exists dr_s_send on public.dr_signals;  create policy dr_s_send on public.dr_signals for insert with check (user_id = auth.uid() and public.dr_nda_ok(deal_room_id));
drop policy if exists dr_s_update on public.dr_signals; create policy dr_s_update on public.dr_signals for update using (public.dr_company_edit(deal_room_id)) with check (public.dr_company_edit(deal_room_id));
grant select, insert, update on public.dr_questions, public.dr_signals to authenticated;

-- ── investor watchlist + mandate ──────────────────────────
create table if not exists public.investor_watchlist (
  user_id uuid not null references public.users(id) on delete cascade default auth.uid(),
  deal_room_id uuid not null references public.deal_rooms(id) on delete cascade,
  created_at timestamptz not null default now(), primary key (user_id, deal_room_id)
);
alter table public.investor_watchlist enable row level security;
drop policy if exists iw_own on public.investor_watchlist;
create policy iw_own on public.investor_watchlist for select using (user_id = auth.uid());
drop policy if exists iw_add on public.investor_watchlist;
create policy iw_add on public.investor_watchlist for insert with check (user_id = auth.uid() and public.dr_investor(deal_room_id));
drop policy if exists iw_del on public.investor_watchlist;
create policy iw_del on public.investor_watchlist for delete using (user_id = auth.uid());
grant select, insert, delete on public.investor_watchlist to authenticated;

create table if not exists public.investor_mandates (
  user_id uuid primary key references public.users(id) on delete cascade default auth.uid(),
  firm text check (firm is null or length(firm) <= 160),
  investor_type text check (investor_type is null or length(investor_type) <= 60),
  sectors text[] not null default '{}', stages text[] not null default '{}', geographies text[] not null default '{}', instruments text[] not null default '{}',
  ticket_min numeric check (ticket_min is null or ticket_min >= 0), ticket_max numeric check (ticket_max is null or ticket_max >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  notes text check (notes is null or length(notes) <= 2000),
  updated_at timestamptz not null default now()
);
alter table public.investor_mandates enable row level security;
drop policy if exists im_own on public.investor_mandates;
create policy im_own on public.investor_mandates for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists im_staff on public.investor_mandates;
create policy im_staff on public.investor_mandates for select using (public.is_admin() or public.os_can('matches.read'));
grant select, insert, update, delete on public.investor_mandates to authenticated;

-- ── investor portal feed: raises shared with me (teaser only until the NDA is accepted) ──
create or replace function public.investor_shared_raises()
returns table (deal_room_id uuid, company text, sectors text[], stage text, geography text, target_raise numeric, currency text, instrument text,
               summary text, close_date date, expires_at timestamptz, can_download boolean, nda_accepted boolean, watching boolean,
               updates int, my_questions int, my_signals int)
language sql stable security definer set search_path = public as $$
  select d.id, d.company_name, d.sectors, d.stage, d.geography, d.target_raise, d.currency, d.instrument,
         w.company_summary, d.close_date, a.expires_at, a.can_download,
         exists (select 1 from dr_nda n where n.deal_room_id = d.id and n.user_id = auth.uid()),
         exists (select 1 from investor_watchlist x where x.deal_room_id = d.id and x.user_id = auth.uid()),
         (select count(*)::int from ws_updates u where u.workspace_id = w.id and u.status = 'published'),
         (select count(*)::int from dr_questions q where q.deal_room_id = d.id and q.asker_id = auth.uid()),
         (select count(*)::int from dr_signals s where s.deal_room_id = d.id and s.user_id = auth.uid())
  from data_room_access a
  join deal_rooms d on d.id = a.deal_room_id
  left join workspaces w on w.deal_room_id = d.id
  where a.grantee_id = auth.uid() and a.revoked_at is null and (a.expires_at is null or a.expires_at > now());
$$;
revoke all on function public.investor_shared_raises() from public;
grant execute on function public.investor_shared_raises() to authenticated;

-- ── public price for /client-workspace (read from Admin OS → Plans; never hard-coded on the page) ──
create or replace function public.public_workspace_pricing()
returns table (name text, description text, monthly_price numeric, annual_price numeric, currency text, seat_limit int, trial_days int)
language sql stable security definer set search_path = public as $$
  select p.name, p.description, p.monthly_price, p.annual_price, p.currency, p.seat_limit,
         coalesce((select (value->>'new_user_trial_days')::int from site_settings where key = 'workspaces'), 7)
  from workspace_plans p where p.active order by p.monthly_price nulls last limit 1;
$$;
revoke all on function public.public_workspace_pricing() from public;
grant execute on function public.public_workspace_pricing() to anon, authenticated;
