-- 44: "LP & Institutional" split into two investor categories:
--   LP            = limited partners (investor_type LP) that are not one of the institutions below
--   Institutional = pension, sovereign, endowment / foundation, insurer, development finance, government
create or replace function public.investor_category(p_type text, p_sub text, p_org text, p_source text)
returns text language sql immutable set search_path to 'public' as $function$
  select case
    when lower(coalesce(p_sub,'')) ~ 'corporate' and lower(coalesce(p_sub,'')) !~ '\mlp\M' then 'Corporate VC'
    when lower(coalesce(p_type,'')) = 'angel' or lower(coalesce(p_sub,'')) ~ 'angel' then 'Angels & Syndicates'
    when lower(coalesce(p_type,'')) = 'multi-family office' or lower(coalesce(p_sub,'')) ~ 'multi' then 'Multi-Family Office'
    when lower(coalesce(p_sub,'')) ~ '(wealth|asset manager|investment manager|investment adviser|alternative asset|allocator|consultant)' then 'Asset & Wealth Manager'
    when lower(coalesce(p_sub,'')) ~ '(pension|sovereign|endowment|foundation|insur|development|government|health system|university)' then 'Institutional'
    when lower(coalesce(p_type,'')) = 'family office' or lower(coalesce(p_sub,'')) ~ '(single.family|family office|family investment|family-owned|family-controlled)' then 'Single-Family Office'
    when lower(coalesce(p_type,'')) = 'private equity' or lower(coalesce(p_sub,'')) ~ '(buyout|turnaround|secondar|private equity)' then 'Private Equity & Growth'
    when lower(coalesce(p_type,'')) = 'hedge fund' then 'Hedge Fund'
    when lower(coalesce(p_type,'')) = 'fund of funds' or lower(coalesce(p_sub,'')) ~ '(fund-of-funds|\mfof\M)' then 'Fund of Funds'
    when lower(coalesce(p_type,'')) = 'lp' or lower(coalesce(p_sub,'')) ~ '(\mlp\M|limited partner)' then 'LP'
    when lower(coalesce(p_type,'')) = 'vc' then 'Venture Capital'
    when p_type is null and lower(coalesce(p_source,'')) ~ 'corporate-vc' then 'Corporate VC'
    when p_type is null and lower(coalesce(p_source,'')) ~ 'family-office' then case when lower(coalesce(p_org,'')) ~ 'multi' then 'Multi-Family Office' else 'Single-Family Office' end
    when p_type is null and lower(coalesce(p_source,'')) ~ 'vc-partners' then 'Venture Capital'
    when p_type is null and lower(coalesce(p_source,'')) ~ 'funds-of-funds' then 'Fund of Funds'
    when lower(coalesce(p_org,'')) ~ '(\mventures?\M|\mvc\M)' then 'Venture Capital'
    when lower(coalesce(p_org,'')) ~ 'family office' then 'Single-Family Office'
    else 'Other / To classify' end
$function$;
-- re-derive auto-classified records (the investors_derive trigger fills category when it is null and not locked)
update public.investors set category = null where category = 'LP & Institutional' and not category_locked;
-- admin-set records keep their choice, under the new name
update public.investors set category = 'Institutional' where category = 'LP & Institutional' and category_locked;
