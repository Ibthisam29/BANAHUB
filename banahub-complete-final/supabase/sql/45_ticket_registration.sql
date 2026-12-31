-- 45: ticket sign-up details (company, job title, mobile, other attendees) captured before payment on the event page.
alter table public.transactions add column if not exists registration jsonb;
comment on column public.transactions.registration is 'Event sign-up details from the registration step: {company, job_title, phone, attendees}. Never used for pricing.';
