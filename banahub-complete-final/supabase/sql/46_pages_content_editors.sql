-- 46: content editors (os_staff.extra_perms contains content.write) can edit and publish website pages (Admin OS → Pages).
-- Already live; recorded here so the repo matches the database. Deleting page rows stays admin-only.
drop policy if exists pages_content_insert on public.pages;
create policy pages_content_insert on public.pages for insert to authenticated with check (public.can_edit_content());
drop policy if exists pages_content_update on public.pages;
create policy pages_content_update on public.pages for update to authenticated using (public.can_edit_content()) with check (public.can_edit_content());
