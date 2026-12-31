-- 47: staff with investors.read can open investor documents; investors.write can upload them. Deleting stays admin-only.
drop policy if exists investor_documents_staff_read on public.investor_documents;
create policy investor_documents_staff_read on public.investor_documents for select to authenticated using (public.os_can('investors.read'));
drop policy if exists investor_documents_staff_insert on public.investor_documents;
create policy investor_documents_staff_insert on public.investor_documents for insert to authenticated with check (public.os_can('investors.write'));
drop policy if exists investor_docs_staff_read on storage.objects;
create policy investor_docs_staff_read on storage.objects for select to authenticated using (bucket_id = 'investor-docs' and public.os_can('investors.read'));
drop policy if exists investor_docs_staff_insert on storage.objects;
create policy investor_docs_staff_insert on storage.objects for insert to authenticated with check (bucket_id = 'investor-docs' and public.os_can('investors.write'));
