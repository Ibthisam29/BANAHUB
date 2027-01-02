-- 48: staff with companies.write (e.g. Business Development) can view, add and edit Businesses (public.companies) in Admin OS.
-- Deleting stays admin-only. Member-owned rows keep their own policy (companies_own_all).
drop policy if exists companies_staff_read on public.companies;
create policy companies_staff_read on public.companies for select to authenticated using (public.os_can('companies.read_all') or public.os_can('companies.write'));
drop policy if exists companies_staff_insert on public.companies;
create policy companies_staff_insert on public.companies for insert to authenticated with check (public.os_can('companies.write'));
drop policy if exists companies_staff_update on public.companies;
create policy companies_staff_update on public.companies for update to authenticated using (public.os_can('companies.write')) with check (public.os_can('companies.write'));
