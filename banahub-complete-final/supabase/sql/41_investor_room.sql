-- 41: company view of investor activity on its raise (names and firms only — never investor contact details).
create or replace function public.ws_investor_room(p_ws uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare dr uuid;
begin
  if not public.ws_can_read(p_ws) then raise exception 'Not allowed'; end if;
  select deal_room_id into dr from workspaces where id = p_ws;
  return jsonb_build_object(
    'investors', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', a.grantee_id, 'name', coalesce(n.full_name, u.full_name, 'Investor'), 'firm', coalesce(n.firm, m.firm),
        'granted_at', a.created_at, 'expires_at', a.expires_at, 'nda_at', n.accepted_at,
        'views', (select count(*) from data_room_views v join data_room_files f on f.id = v.file_id where f.deal_room_id = dr and v.viewer_id = a.grantee_id),
        'last_view', (select max(v.viewed_at) from data_room_views v join data_room_files f on f.id = v.file_id where f.deal_room_id = dr and v.viewer_id = a.grantee_id),
        'watching', exists (select 1 from investor_watchlist x where x.deal_room_id = dr and x.user_id = a.grantee_id)) order by a.created_at desc)
      from data_room_access a left join users u on u.id = a.grantee_id left join dr_nda n on n.deal_room_id = dr and n.user_id = a.grantee_id
      left join investor_mandates m on m.user_id = a.grantee_id
      where a.deal_room_id = dr and a.revoked_at is null and a.grantee_id is not null), '[]'::jsonb),
    'questions', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'question', q.question, 'answer', q.answer, 'answered_at', q.answered_at, 'created_at', q.created_at,
        'name', coalesce(n.full_name, u.full_name, 'Investor'), 'firm', n.firm) order by q.created_at desc)
      from dr_questions q left join users u on u.id = q.asker_id left join dr_nda n on n.deal_room_id = dr and n.user_id = q.asker_id where q.deal_room_id = dr), '[]'::jsonb),
    'signals', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'amount_hint', s.amount_hint, 'currency', s.currency, 'note', s.note,
        'preferred_times', s.preferred_times, 'status', s.status, 'created_at', s.created_at, 'name', coalesce(n.full_name, u.full_name, 'Investor'), 'firm', n.firm) order by s.created_at desc)
      from dr_signals s left join users u on u.id = s.user_id left join dr_nda n on n.deal_room_id = dr and n.user_id = s.user_id where s.deal_room_id = dr), '[]'::jsonb),
    'can_answer', public.dr_company_edit(dr));
end $$;
revoke all on function public.ws_investor_room(uuid) from public;
grant execute on function public.ws_investor_room(uuid) to authenticated;
