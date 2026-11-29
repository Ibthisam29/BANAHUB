-- Minimal stand-in for the Supabase/BANAHUB objects migration 36 depends on (local tests only).
create extension if not exists pgcrypto;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated;
create schema if not exists storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated; grant select, insert on storage.objects to authenticated;

create table public.users (id uuid primary key, email text, full_name text, company_name text, role text default 'member', status text default 'approved', blocked boolean default false, created_at timestamptz default now());
create table public.companies (id uuid primary key default gen_random_uuid(), company_name text);
create table public.site_settings (key text primary key, value jsonb, updated_at timestamptz default now(), updated_by uuid);
create table public.os_role_permissions (role text, perm text);
create table public.os_staff (user_id uuid primary key, role text, active boolean default true);
create table public.deal_rooms (id uuid primary key default gen_random_uuid(), company_id uuid, created_by uuid, status text default 'draft', name text, company_name text,
  sectors text[], stage text, geography text, target_raise numeric, currency text default 'USD', min_ticket numeric, close_date date, instrument text, investment_type text,
  hq_country text, review_status text, submitted_by uuid, description text, created_at timestamptz default now());
create table public.investors (id uuid primary key default gen_random_uuid(), organization text, full_name text, email text, linkedin_url text, team jsonb not null default '[]',
  active boolean not null default true, review_status text, category text, investor_type text, hq_region text, focus_sectors text[], portfolio text[] not null default '{}',
  verified_at timestamptz, confidence text);

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.users u where u.id = auth.uid() and u.role = 'admin'); $$;
create or replace function public.os_role() returns text language sql stable security definer set search_path = public as $$
  select case when public.is_admin() then 'ceo_admin' else (select s.role from os_staff s where s.user_id = auth.uid() and s.active) end; $$;
create or replace function public.os_can(p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from os_role_permissions r where r.role = public.os_role() and (r.perm = p or r.perm = '*')); $$;
-- simplified scorer with the same output shape as the live os_match_breakdown
create or replace function public.os_match_breakdown(r deal_rooms, i investors) returns jsonb language plpgsql stable as $$
declare sector int := case when r.sectors && i.focus_sectors then 20 else 0 end; total int;
begin
  total := sector + 50;
  return jsonb_build_object('sector', sector, 'total', total, 'band', case when total >= 70 then 'Possible match' else 'Do not recommend initially' end,
    'flags', '[]'::jsonb, 'reasons', case when sector > 0 then jsonb_build_array('Sector: ' || array_to_string(r.sectors, ', ')) else '[]'::jsonb end);
end $$;
grant select, insert, update, delete on all tables in schema public to authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;
