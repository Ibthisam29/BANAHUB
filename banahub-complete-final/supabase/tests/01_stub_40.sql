-- extra live tables migration 40 builds on (shapes match production)
create table if not exists public.data_room_access (id uuid primary key default gen_random_uuid(), deal_room_id uuid, investor_id uuid, grantee_id uuid, granted_by uuid, can_download boolean default false, expires_at timestamptz, revoked_at timestamptz, created_at timestamptz default now());
create table if not exists public.admin_notifications (id uuid primary key default gen_random_uuid(), title text, body text, read boolean default false, created_at timestamptz default now());
grant select on public.data_room_access to authenticated;
alter table public.deal_rooms add column if not exists company_name text;
alter table public.deal_rooms add column if not exists sectors text[];
alter table public.deal_rooms add column if not exists stage text;
alter table public.deal_rooms add column if not exists geography text;
alter table public.deal_rooms add column if not exists target_raise numeric;
alter table public.deal_rooms add column if not exists currency text;
alter table public.deal_rooms add column if not exists instrument text;
alter table public.deal_rooms add column if not exists close_date date;
alter table public.deal_rooms add column if not exists submitted_by uuid;
