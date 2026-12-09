-- 39: email the buyer a ticket confirmation as soon as a ticket payment is completed (Stripe webhook or admin "Mark paid").
alter table public.transactions add column if not exists confirmation_sent_at timestamptz;
alter table public.transactions add column if not exists confirmation_error text;

create table if not exists public.hook_secrets (name text primary key, secret text not null);
alter table public.hook_secrets enable row level security; -- no policies: only the service role can read
revoke all on public.hook_secrets from anon, authenticated;
insert into public.hook_secrets (name, secret) values ('ticket_email', encode(extensions.gen_random_bytes(32), 'hex')) on conflict (name) do nothing;

create or replace function public.tg_ticket_paid_email() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare s text;
begin
  if new.status = 'completed' and old.status is distinct from 'completed' and new.item_type = 'event'
     and new.confirmation_sent_at is null and coalesce(new.email, '') <> '' then
    select secret into s from public.hook_secrets where name = 'ticket_email';
    perform net.http_post(
      url := 'https://mfqdqisbryoepdpqebkb.supabase.co/functions/v1/ticket-email',
      body := jsonb_build_object('tx_id', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', s),
      timeout_milliseconds := 10000);
  end if;
  return new;
exception when others then
  raise warning 'ticket email hook failed: %', sqlerrm;  -- never block the payment update
  return new;
end $$;
drop trigger if exists ticket_paid_email on public.transactions;
create trigger ticket_paid_email after update of status on public.transactions
  for each row execute function public.tg_ticket_paid_email();
