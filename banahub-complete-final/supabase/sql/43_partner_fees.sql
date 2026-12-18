-- 43: Partner fee agreements (Admin OS → Companies → Partners).
-- Fees are entered as % of the deal value; the amounts are generated columns, so they are always computed by the database.
-- Fees must be agreed in advance in a scoped engagement; success fees tied to a completed raise need legal review before use.
create table if not exists public.partner_fee_agreements (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid references public.partners(id) on delete set null,
  partner_name text not null,
  deal_name text,
  currency text not null default 'USD',
  deal_value numeric not null default 0 check (deal_value >= 0),
  referral_pct numeric not null default 0 check (referral_pct between 0 and 100),
  retainer_pct numeric not null default 0 check (retainer_pct between 0 and 100),
  success_pct numeric not null default 0 check (success_pct between 0 and 100),
  referral_amt numeric generated always as (round(deal_value * referral_pct / 100, 2)) stored,
  retainer_amt numeric generated always as (round(deal_value * retainer_pct / 100, 2)) stored,
  success_amt numeric generated always as (round(deal_value * success_pct / 100, 2)) stored,
  status text not null default 'active',
  notes text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table public.partner_fee_agreements enable row level security;
alter table public.partner_fee_agreements alter column currency set default 'SGD';
alter table public.partner_fee_agreements alter column status set default 'draft';
alter table public.partner_fee_agreements drop constraint if exists partner_fee_agreements_status_check;
alter table public.partner_fee_agreements add constraint partner_fee_agreements_status_check check (status in ('draft', 'active', 'invoiced', 'paid', 'closed'));
alter table public.partner_fee_agreements drop constraint if exists partner_fee_agreements_name_check;
alter table public.partner_fee_agreements add constraint partner_fee_agreements_name_check check (length(btrim(partner_name)) between 1 and 200);
create or replace function public.tg_pfa_touch() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists pfa_touch on public.partner_fee_agreements;
create trigger pfa_touch before update on public.partner_fee_agreements for each row execute function public.tg_pfa_touch();
drop policy if exists pfa_read on public.partner_fee_agreements;
create policy pfa_read on public.partner_fee_agreements for select to authenticated using (public.is_admin() or public.os_can('companies.read'));
drop policy if exists pfa_all on public.partner_fee_agreements;
create policy pfa_all on public.partner_fee_agreements for all to authenticated using (public.is_admin() or public.os_can('companies.write')) with check (public.is_admin() or public.os_can('companies.write'));
revoke all on public.partner_fee_agreements from anon;
