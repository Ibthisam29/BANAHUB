// Paid Workspace billing sync (Stripe → public.workspace_subscriptions). Kept apart from membership billing:
// subscriptions carry metadata.product_family = "workspace" and metadata.workspace_id, and never touch public.memberships.
import { db, mrrOf, Stripe, ts } from "./stripe.ts";

const cid = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id ?? null);
export const isWorkspaceSub = (sub?: { metadata?: Stripe.Metadata | null } | null) => sub?.metadata?.product_family === "workspace" && !!sub?.metadata?.workspace_id;

async function task(title: string, notes: string, priority = "normal") {
  try {
    const { data } = await db.from("users").select("id").eq("role", "admin").order("created_at").limit(1);
    await db.from("os_tasks").insert({ title, entity_type: "other", assignee_id: data?.[0]?.id ?? null, due_date: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10), priority, notes, status: "open" });
  } catch (e) { console.error("task", e); }
}

export async function syncWorkspaceSubscription(sub: Stripe.Subscription, deleted = false) {
  const ws = sub.metadata.workspace_id;
  const { data: cur } = await db.from("workspace_subscriptions").select("*").eq("workspace_id", ws).maybeSingle();
  // a newer subscription (or a manual grant) owns this workspace: ignore stale events from an old one
  if (cur?.stripe_subscription_id && cur.stripe_subscription_id !== sub.id && cur.status !== "cancelled" && cur.status !== "free") return ws;
  const item = sub.items.data[0];
  const method = sub.collection_method === "send_invoice" ? "paynow" : "card";
  const paidThrough = cur?.access_until ? new Date(cur.access_until).getTime() : 0;
  let status: string =
    deleted || sub.status === "canceled" || sub.status === "incomplete_expired" ? "cancelled"
    : sub.status === "trialing" ? "trialing"
    : sub.status === "past_due" || sub.status === "unpaid" ? "past_due"
    : sub.status === "incomplete" ? "free"
    : "active";
  // PayNow invoices are paid by hand: active only once an invoice is paid; 7-day window on renewals
  if (status === "active" && method === "paynow") {
    if (!paidThrough) status = "free";
    else if (paidThrough + 7 * 864e5 < Date.now()) status = "past_due";
  }
  const { data: plan } = await db.from("workspace_plans").select("id").eq("code", sub.metadata.plan_code || "paid_workspace").maybeSingle();
  await db.from("workspace_subscriptions").upsert({
    workspace_id: ws, plan_id: plan?.id ?? cur?.plan_id ?? null, status, source: "stripe",
    billing_period: item?.price?.recurring?.interval === "year" ? "annual" : "monthly", payment_method: method,
    stripe_customer_id: cid(sub.customer as string | Stripe.Customer), stripe_subscription_id: sub.id,
    current_period_end: ts(sub.current_period_end), trial_ends_at: ts(sub.trial_end), cancel_at_period_end: !!sub.cancel_at_period_end,
    price_amount: item?.price?.unit_amount != null ? item.price.unit_amount / 100 : null, currency: (item?.price?.currency || "sgd").toUpperCase(),
    notes: `MRR ${mrrOf(item?.price, item?.quantity ?? 1)}`, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (status === "past_due" && cur?.status !== "past_due") {
    const { data: w } = await db.from("workspaces").select("name").eq("id", ws).maybeSingle();
    await task(`Paid Workspace payment problem: ${w?.name || ws}`, "Workspace is read-only until the invoice is paid. Contact the founder.", "high");
  }
  return ws;
}

export async function onWorkspaceInvoicePaid(inv: Stripe.Invoice, sub: Stripe.Subscription, uid: string | null, method: string) {
  const ws = sub.metadata.workspace_id;
  const line = inv.lines?.data?.find((l) => l.type === "subscription") ?? inv.lines?.data?.[0];
  const periodEnd = ts(line?.period?.end ?? inv.period_end);
  const { data: ins } = await db.from("transactions").upsert({
    user_id: uid, email: inv.customer_email, type: "workspace_payment", item_type: "workspace", item_id: ws,
    amount: (inv.amount_paid || (inv.paid_out_of_band ? inv.total : 0) || 0) / 100, currency: (inv.currency || "sgd").toUpperCase(), status: "completed",
    stripe_invoice_id: inv.id, stripe_subscription_id: sub.id, stripe_customer_id: cid(inv.customer as string | Stripe.Customer | null),
    stripe_charge_id: cid(inv.charge as string | Stripe.Charge | null), stripe_payment_intent_id: cid(inv.payment_intent as string | Stripe.PaymentIntent | null),
    plan_code: null, billing_period: line?.price?.recurring?.interval === "year" ? "annual" : "monthly", payment_method: method,
    period_start: ts(line?.period?.start ?? inv.period_start), period_end: periodEnd, revenue_source: "advisory",
    paid_at: ts(inv.status_transitions?.paid_at) ?? new Date().toISOString(), description: line?.description || "Paid Workspace",
  }, { onConflict: "stripe_invoice_id", ignoreDuplicates: true }).select("id");
  const { data: cur } = await db.from("workspace_subscriptions").select("access_until").eq("workspace_id", ws).maybeSingle();
  const until = [cur?.access_until, periodEnd].filter(Boolean).sort().pop();
  await db.from("workspace_subscriptions").update({ access_until: until, updated_at: new Date().toISOString() }).eq("workspace_id", ws);
  await syncWorkspaceSubscription(sub);
  if (inv.billing_reason === "subscription_create" && ins && ins.length) {
    const { data: w } = await db.from("workspaces").select("name").eq("id", ws).maybeSingle();
    await task(`New Paid Workspace: ${w?.name || ws}`, "Assign an advisor, run the readiness review and set up the campaign.", "high");
  }
}
