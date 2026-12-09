-- 37: multiple ticket types per event (Admin OS → Events → Tickets).
-- Prices live here and are read server-side by the event-checkout function; the browser never sets an amount.
create table if not exists public.event_tickets (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  description text check (description is null or length(description) <= 300),
  price_amount numeric(12,2) not null default 0 check (price_amount >= 0 and price_amount <= 1000000),
  currency text not null default 'SGD' check (currency ~ '^[A-Z]{3}$'),
  quantity integer check (quantity is null or quantity >= 0),          -- null = unlimited
  max_per_order integer not null default 10 check (max_per_order between 1 and 50),
  sales_start timestamptz,
  sales_end timestamptz,
  sort integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists event_tickets_event_idx on public.event_tickets(event_id, sort);
alter table public.event_tickets enable row level security;

drop policy if exists event_tickets_public_read on public.event_tickets;
create policy event_tickets_public_read on public.event_tickets for select
  using (active and exists (select 1 from public.events e where e.id = event_id and e.published));
drop policy if exists event_tickets_admin_all on public.event_tickets;
create policy event_tickets_admin_all on public.event_tickets for all
  using (public.is_admin()) with check (public.is_admin());
grant select on public.event_tickets to anon, authenticated;
grant insert, update, delete on public.event_tickets to authenticated;

alter table public.transactions add column if not exists quantity integer not null default 1;
alter table public.transactions add column if not exists ticket_id uuid references public.event_tickets(id) on delete set null;
create index if not exists transactions_ticket_idx on public.transactions(ticket_id) where ticket_id is not null;

-- sold = paid; held = checkouts started in the last 35 minutes (stops overselling while people pay)
create or replace function public.event_ticket_availability(p_event uuid)
returns table (ticket_id uuid, sold integer, held integer, remaining integer)
language sql stable security definer set search_path = public as $$
  select t.id,
         coalesce(sum(x.quantity) filter (where x.status = 'completed'), 0)::int,
         coalesce(sum(x.quantity) filter (where x.status = 'pending' and x.created_at > now() - interval '35 minutes'), 0)::int,
         case when t.quantity is null then null
              else greatest(t.quantity - coalesce(sum(x.quantity) filter (where x.status = 'completed' or (x.status = 'pending' and x.created_at > now() - interval '35 minutes')), 0), 0)::int end
  from public.event_tickets t
  left join public.transactions x on x.ticket_id = t.id
  where t.event_id = p_event
    and (public.is_admin() or (t.active and exists (select 1 from public.events e where e.id = t.event_id and e.published)))
  group by t.id, t.quantity;
$$;
revoke all on function public.event_ticket_availability(uuid) from public;
grant execute on function public.event_ticket_availability(uuid) to anon, authenticated, service_role;
