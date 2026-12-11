-- 42: per-person extra permissions for Admin OS staff, and a content editor permission.
-- content.write = create, edit and publish Insights (articles), Events (incl. ticket types) and upload to the Media library.
-- Deleting content stays CEO/Admin only. Only the CEO can change os_staff (policy "staff managed by ceo").
alter table public.os_staff add column if not exists extra_perms text[] not null default '{}';

create or replace function public.os_can(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from os_role_permissions r where r.role = public.os_role() and (r.perm = p or r.perm = '*'))
      or exists (select 1 from os_staff s where s.user_id = auth.uid() and s.active and p = any (s.extra_perms));
$$;

create or replace function public.can_edit_content() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or public.os_can('content.write');
$$;
revoke all on function public.can_edit_content() from public, anon;
grant execute on function public.can_edit_content() to authenticated;

-- articles (Insights)
drop policy if exists articles_content_read on public.articles;   create policy articles_content_read on public.articles for select to authenticated using (public.can_edit_content());
drop policy if exists articles_content_insert on public.articles; create policy articles_content_insert on public.articles for insert to authenticated with check (public.can_edit_content());
drop policy if exists articles_content_update on public.articles; create policy articles_content_update on public.articles for update to authenticated using (public.can_edit_content()) with check (public.can_edit_content());
-- events
drop policy if exists events_content_read on public.events;   create policy events_content_read on public.events for select to authenticated using (public.can_edit_content());
drop policy if exists events_content_insert on public.events; create policy events_content_insert on public.events for insert to authenticated with check (public.can_edit_content());
drop policy if exists events_content_update on public.events; create policy events_content_update on public.events for update to authenticated using (public.can_edit_content()) with check (public.can_edit_content());
-- event ticket types (prices are still validated server-side at checkout)
drop policy if exists event_tickets_content_read on public.event_tickets;   create policy event_tickets_content_read on public.event_tickets for select to authenticated using (public.can_edit_content());
drop policy if exists event_tickets_content_insert on public.event_tickets; create policy event_tickets_content_insert on public.event_tickets for insert to authenticated with check (public.can_edit_content());
drop policy if exists event_tickets_content_update on public.event_tickets; create policy event_tickets_content_update on public.event_tickets for update to authenticated using (public.can_edit_content()) with check (public.can_edit_content());
-- media library rows + uploads to the public media bucket
drop policy if exists media_content_read on public.media;   create policy media_content_read on public.media for select to authenticated using (public.can_edit_content());
drop policy if exists media_content_insert on public.media; create policy media_content_insert on public.media for insert to authenticated with check (public.can_edit_content());
drop policy if exists media_bucket_content_write on storage.objects;
create policy media_bucket_content_write on storage.objects for insert to authenticated with check (bucket_id = 'media' and public.can_edit_content());
-- removing an unsold ticket type is allowed; a ticket type with any sale or reservation can only be switched off
drop policy if exists event_tickets_content_delete on public.event_tickets;
create policy event_tickets_content_delete on public.event_tickets for delete to authenticated
  using (public.can_edit_content() and not exists (select 1 from public.transactions t where t.ticket_id = event_tickets.id));
