# Client Workspaces, Paid Workspace, Managed Capital Campaign, Capital Readiness Agent

Built into the existing FundMatch stack: static pages on Vercel, Supabase (Postgres + RLS, Storage, Edge Functions), and Stripe.
It is not Next.js or Prisma: the existing auth, membership and Stripe billing are reused unchanged.

> BANAHUB is advisory-only and is **not licensed by MAS**. Nothing in this build sends messages to investors, sells
> contact lists, gives investment advice or guarantees outcomes. The disclaimer is shown on every workspace page.

## What is where

| Piece | Location |
|---|---|
| Schema, RLS, approval gates, gating | `supabase/sql/36_client_workspaces.sql` |
| Security tests (isolation, paid gating, dual approval) | `supabase/tests/` (`run_local.sh`) |
| Paid Workspace billing (Checkout, Portal, summary) | `supabase/functions/workspace-billing` |
| Stripe webhook routing for workspace subscriptions | `supabase/functions/_shared/workspace.ts`, `_shared/sync.ts`, `stripe-webhook` |
| Capital Readiness Agent (Claude API) | `supabase/functions/readiness-agent` |
| Emails: invites, approval requests, weekly updates, meeting invites (.ics) | `supabase/functions/workspace-notify` (Resend) |
| Workspace app `/workspace/[id]/…` | `Banahub platform/workspace.html`, `workspace.js` |
| Dashboard workspace switcher | `Banahub platform/member-workspaces.js` |
| Admin: `/admin/workspaces`, `/admin/campaigns`, plans | `Banahub platform/admin-workspaces.js` (Admin OS → Deals → Client Workspaces) |

### Routes
- `/workspace/[id]` overview, plus `/profile`, `/readiness`, `/investors`, `/campaign`, `/campaign/[campaignId]`, `/messages`, `/documents`, `/team`, `/settings` and `/billing`.
- `/admin/workspaces` and `/admin/campaigns` redirect to `/admin?panel=…`.

### Roles
| Role | Comes from |
|---|---|
| Founder-Admin, Editor, Viewer | `workspace_members` |
| BANAHUB Advisor | `os_staff.role = 'advisor'` and assigned to the workspace or campaign |
| BANAHUB Admin | `users.role = 'admin'` |

Investors get no workspace access. They see only the deal rooms BANAHUB shares with them, through the existing deal-room sharing.

## Free trial, complimentary access and admin preview
- **Free trial for new users.** Each person's first workspace starts a free trial automatically (default 7 days, no card). It is set in Admin OS → Plans & Access, where 0 turns it off.
  - The trial is limited to one per person (`workspace_trials`).
  - When it ends, the workspace locks until the founder upgrades in Billing. Upgrading is allowed during the trial.
  - A workspace that has already had a trial pays from the first day.
- **Complimentary access.** In Admin OS → Plans & Access → Complimentary access, an admin enters an email or user ID, an optional end date and a reason. That person gets full Paid Workspace access on every workspace where they are founder-admin, without Stripe.
  - Use it for your own personal account or for pilots.
  - Grants are audited in each workspace's log and can be revoked at any time.
- **Admin preview.** In any workspace, an admin uses "View as: Paid client / Free client" in the top bar to see exactly what a client sees. Preview is read-only, and "View as: Admin" switches back.

## How it is enforced (database, not UI)
- **Isolation.** Every table has `workspace_id`, an index on it and RLS through `ws_can_read`, `ws_paid_read` and `ws_can_edit`. Storage paths are `workspace-docs/{workspace_id}/…` with matching storage policies.
- **Paid gating.** `ws_status()` returns one of: free, trialing, active, past_due, cancelled. A complimentary grant counts as active.
  - Paid reads need trialing, active or past_due.
  - Writes need trialing or active, so past_due is read-only.
  - Cancelled locks everything except billing. Expired manual trials and grants count as cancelled.
  - Paid routes in the UI show an upgrade screen instead of an error.
- **Mandate match and exclusion list.** The `ci_before` trigger computes fit on the server with the existing `os_match_breakdown`. To be added to a campaign, an investor needs:
  - a score at or above the minimum fit (default 60);
  - a sector match;
  - no ESG exclusion;
  - an approved, active profile;
  - no match on the workspace exclusion list (by record, firm, person or email).
- **Dual approval.**
  - Approvals are created only through `ws_approve()`. The side comes from the approver's role.
  - The investor list is versioned: adding or removing an investor bumps `list_version`.
  - Messages are versioned: editing creates a new version.
  - `ws_log_contacted()` is the only way to record a send. It requires company and advisor approval of the current list version and the current message version, an active subscription and an advisor.
  - Direct changes to `status = 'sent'` or `stage = 'Contacted'` are refused.
- **Fees.** The workspace's `engagement` holds retainer and success-fee fields that are entered by hand. A success fee cannot be enabled until `legal_reviewed` is true. Nothing is calculated or charged.
- **Audit.** Every create, edit, approval, share and billing change is written to `workspace_activity` with actor and timestamp. Document views go to `workspace_doc_access`.

## Run the tests
```bash
# throwaway local Postgres 15+ (never the live database)
pg_ctl -D <dir> -o "-p 5499 -k /tmp" start
pip install psycopg2-binary
supabase/tests/run_local.sh         # 99 checks: isolation, paid gating, approval gate, exclusions, team, audit
```

## Stripe in test mode
1. Use a Supabase branch (or `supabase functions serve` locally) with a test key: `STRIPE_SECRET_KEY=sk_test_…`, plus `STRIPE_WEBHOOK_SECRET` from `stripe listen --forward-to <url>/functions/v1/stripe-webhook`.
2. The Paid Workspace price comes from `workspace_plans` (Admin OS → Workspace Plans) or the workspace's custom engagement price. Stripe Products and Prices are created on first checkout with `metadata.product_family = workspace`.
3. Pay with card `4242 4242 4242 4242`. For PayNow, pay the hosted invoice in test mode.
   - The webhook (`checkout.session.completed`, `customer.subscription.updated`, `invoice.paid`, `invoice.payment_failed`) updates `workspace_subscriptions`.
   - Workspace subscriptions never touch `memberships`, so the $8 / $88 membership is unaffected.
4. To check the gating, set a test subscription to `past_due` or `cancelled` with Stripe test clocks, or in Admin → Manage → Paid access.

## How an advisor runs a campaign
1. The workspace exists already: it is created when a raise is accepted, or by an admin with "New workspace". The admin assigns an advisor and grants or confirms paid access.
2. The advisor opens `/workspace/[id]/campaign` and chooses "New campaign from mandate".
3. The founder-admin confirms the mandate, raise amount and timeline.
4. The team builds the list in Investors. Fit is shown as "mandate fit, not an investment recommendation". Contact details are never shown to the company.
5. Drafts are written in Messages. Advisors can use "Draft with the Readiness Agent". Then use "Request approval".
6. The founder-admin and the advisor approve the list version and each message version.
7. The advisor sends each approved message personally (copy button), then uses "Log as contacted" on the investor card.
8. The advisor confirms replies. The company can flag "they replied to us directly" for the advisor to confirm.
9. The advisor books meetings, which emails a calendar invite, and moves investors through DD and Closed.
10. Each week the advisor uses "Prepare this week's draft", edits it, then "Publish & email".
11. When done, the advisor closes the campaign with outcome and lessons. It is archived and history is kept.
12. Funnel, reply rate, meetings and average days in stage are on the campaign page, with CSV and XLSX export.

## Capital Readiness Agent
- Runs in `readiness-agent` on the Claude API (`ANTHROPIC_API_KEY`; model from `READINESS_MODEL`, default `claude-sonnet-5-5`).
- It ships **switched off**. Turn it on in Admin OS → Agent Control → Capital Readiness Agent → Live.
- Paid Workspaces only. The default cap is 100 messages a month, set in Admin; the workspace override wins over the plan, which wins over the default. Reading the deck, generating a report and drafting an opener each count as 1 message.
- It reads the current pitch-deck PDF and stores notes in `readiness_memory` for that workspace only. It asks follow-up questions across 8 dimensions.
- It writes a report with:
  - a 0–100 diagnostic score and a label (Not yet, Almost ready or Ready to test);
  - P0, P1 and P2 gaps, each with owner, missing evidence and next action;
  - an editable narrative;
  - targeting filters for investor search.
- Founders see "Draft (AI)" until an advisor marks the report Reviewed.

## Intentionally NOT built
- Selling the investor database, bulk or cold-email automation, or any automatic sending. Outreach is sent by a person and then logged.
- Placement, brokerage, dealing in securities, valuation or investment recommendations, and success-fee automation. Fees are manual fields only.
- A public marketplace, investor logins that browse companies, or any guarantee of funding, meetings or replies.
- White-label versions for partners. That is a separate build.
- Inbound email or LinkedIn reply detection. Replies are confirmed by the advisor.
- No changes to FundMatch profile fields, membership pricing or the auth system.
