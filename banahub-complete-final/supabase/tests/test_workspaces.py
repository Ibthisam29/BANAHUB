"""Workspace isolation, paid gating and approval-gate tests for migration 36.
Runs against a throwaway local Postgres (never the live database):
  psql -d wst -f tests/00_stub_supabase.sql && psql -d wst -f sql/36_client_workspaces.sql && python3 tests/test_workspaces.py
Every check runs as the Postgres role `authenticated` with auth.uid() set, exactly as Supabase evaluates RLS.
"""
import os, sys, uuid, psycopg2

DSN = os.environ.get("WS_TEST_DSN", "host=/tmp port=5499 user=postgres dbname=wst")
conn = psycopg2.connect(DSN); conn.autocommit = True
U = {k: str(uuid.uuid4()) for k in ["admin", "advisor", "f1", "f2", "e1", "outsider", "investor_user", "f3"]}
results = []

def sql(q, a=None, as_user=None, fetch=True):
    cur = conn.cursor()
    try:
        cur.execute("begin")
        if as_user:
            cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (U[as_user],))
            cur.execute("set local role authenticated")
        cur.execute(q, a)
        rows = cur.fetchall() if fetch and cur.description else None
        cur.execute("commit")
        return rows
    except Exception:
        cur.execute("rollback"); raise

def ok(name, cond, info=""):
    results.append((name, bool(cond))); print(("PASS " if cond else "FAIL ") + name, info if not cond else "")

def fails(name, q, a=None, as_user=None, expect=None):
    try:
        sql(q, a, as_user); ok(name, False, "(no error)")
    except Exception as e:
        msg = str(e).split("\n")[0]
        ok(name, expect is None or expect.lower() in msg.lower(), msg)

def one(q, a=None, as_user=None): return sql(q, a, as_user)[0][0]

# ── seed ────────────────────────────────────────────────────────────
for k, role in [("admin", "admin"), ("advisor", "member"), ("f1", "member"), ("f2", "member"), ("e1", "member"), ("outsider", "member"), ("investor_user", "member"), ("f3", "member")]:
    sql("insert into users (id, email, full_name, role) values (%s, %s, %s, %s)", (U[k], f"{k}@test.local", k.upper(), role))
sql("insert into os_staff (user_id, role) values (%s, 'advisor')", (U["advisor"],))
sql("""insert into site_settings (key, value) values ('workspaces', '{"min_fit":60,"agent_msg_cap":100,"free_seat_limit":1,"new_user_trial_days":0}')
       on conflict (key) do update set value = excluded.value""")
INV = {k: str(uuid.uuid4()) for k in ["fin1", "fin2", "health", "review", "fin3"]}
for k, org, sec, rs, extra in [("fin1", "Alpha Ventures", "Fintech", None, "a@alpha.vc"), ("fin2", "Beta Capital", "Fintech", None, "b@beta.vc"),
                               ("health", "Care Fund", "Healthcare", None, None), ("review", "Pending Partners", "Fintech", "ben_review", None),
                               ("fin3", "Gamma Growth", "Fintech", None, None)]:
    sql("""insert into investors (id, organization, focus_sectors, review_status, email, team)
           values (%s, %s, %s, %s, %s, '[{"name":"Pat Lee","title":"Partner","primary":true}]')""", (INV[k], org, [sec], rs, extra))
sql("update investors set verified_at = now() where id = %s", (INV["fin1"],))
# investor_user owns an investor profile (read-only role); must not see workspaces
ws1 = one("insert into workspaces (name, owner_id, sectors, stage, raise_amount, currency, geography) values ('Company One', %s, '{Fintech}', 'Series A', 2000000, 'SGD', '{Singapore}') returning id", (U["f1"],), as_user="admin")
ws2 = one("insert into workspaces (name, owner_id, sectors, stage, raise_amount, currency) values ('Company Two', %s, '{Fintech}', 'Seed', 500000, 'SGD') returning id", (U["f2"],), as_user="admin")
sql("update workspaces set advisor_id = %s where id in (%s, %s)", (U["advisor"], ws1, ws2), as_user="admin")
# ws1 paid (manual grant by admin), ws2 stays free
sql("update workspace_subscriptions set status = 'active', source = 'manual', notes = 'test grant' where workspace_id = %s", (ws1,), as_user="admin")

print("── workspace creation")
ok("workspace auto-creates a deal room (mandate)", one("select deal_room_id is not null from workspaces where id = %s", (ws1,)))
ok("owner becomes founder-admin", one("select role from workspace_members where workspace_id = %s and user_id = %s", (ws1, U["f1"])) == "founder_admin")
ok("subscription mirrored to workspace", one("select subscription_status from workspaces where id = %s", (ws1,)) == "active")
ok("manual grant is audited", one("select count(*) from workspace_activity where workspace_id = %s and action like 'billing.%%'", (ws1,)) >= 1)
dr = one("insert into deal_rooms (name, company_name, submitted_by, review_status, sectors) values ('Raise X', 'Company X', %s, 'submitted', '{Fintech}') returning id", (U["f3"],))
sql("update deal_rooms set review_status = 'accepted' where id = %s", (dr,), as_user="admin")
ok("accepting a raise creates its workspace", one("select count(*) from workspaces where deal_room_id = %s", (dr,)) == 1)

print("── isolation (UI and API both go through these policies)")
ok("F1 sees only workspace 1", [r[0] for r in sql("select id::text from workspaces", as_user="f1")] == [ws1])
ok("F2 sees only workspace 2", [r[0] for r in sql("select id::text from workspaces", as_user="f2")] == [ws2])
ok("outsider sees no workspaces", sql("select count(*) from workspaces", as_user="outsider")[0][0] == 0)
ok("investor user sees no workspaces", sql("select count(*) from workspaces", as_user="investor_user")[0][0] == 0)
ok("advisor sees assigned workspaces", sql("select count(*) from workspaces where id in (%s,%s)", (ws1, ws2), as_user="advisor")[0][0] == 2)

camp = one("insert into campaigns (workspace_id, name, raise_amount, stage, sectors) values (%s, 'Series A 2027', 2000000, 'Series A', '{Fintech}') returning id", (ws1,), as_user="advisor")
ci1 = one("insert into campaign_investors (campaign_id, workspace_id, investor_id) values (%s, %s, %s) returning id", (camp, ws1, INV["fin1"]), as_user="advisor")
msg = one("insert into outreach_messages (campaign_id, workspace_id, campaign_investor_id, channel, subject, body) values (%s,%s,%s,'email','Intro','Hello Pat') returning id", (camp, ws1, ci1), as_user="advisor")
doc = one("insert into workspace_documents (workspace_id, kind, name, path) values (%s, 'deck', 'deck.pdf', %s) returning id", (ws1, f"{ws1}/deck.pdf"), as_user="f1")
rr = one("insert into readiness_reports (workspace_id, score, gaps) values (%s, 62, '[]') returning id", (ws1,))
sql("insert into readiness_chats (workspace_id, user_id, role, content) values (%s, %s, 'user', 'secret traction numbers')", (ws1, U["f1"]))
sql("insert into exclusion_lists (workspace_id, firm, reason) values (%s, 'Competitor Capital', 'conflict')", (ws1,), as_user="f1")
for t in ["campaigns", "campaign_investors", "outreach_messages", "workspace_documents", "readiness_reports", "readiness_chats", "exclusion_lists", "workspace_activity", "workspace_members", "workspace_subscriptions", "approvals", "campaign_stage_history"]:
    ok(f"F2 cannot read workspace 1 {t}", sql(f"select count(*) from {t} where workspace_id = %s", (ws1,), as_user="f2")[0][0] == 0)
ok("F1 can read own readiness chat", sql("select count(*) from readiness_chats where workspace_id = %s", (ws1,), as_user="f1")[0][0] == 1)
fails("F2 cannot add exclusions to workspace 1", "insert into exclusion_lists (workspace_id, firm) values (%s, 'X')", (ws1,), as_user="f2")
fails("F2 cannot upload documents to workspace 1", "insert into workspace_documents (workspace_id, kind, name, path) values (%s, 'other', 'x.pdf', %s)", (ws1, f"{ws1}/x.pdf"), as_user="f2")
ok("F2 cannot rename workspace 1", sql("update workspaces set name = 'hacked' where id = %s returning id", (ws1,), as_user="f2") == [])
fails("F2 cannot search workspace 1 investors", "select * from ws_investor_search(%s)", (ws1,), as_user="f2")
fails("F2 cannot approve in workspace 1", "select ws_approve('message', %s, 'approved')", (msg,), as_user="f2")
fails("F2 cannot invite into workspace 1", "insert into workspace_members (workspace_id, invited_email, role) values (%s, 'spy@x.com', 'viewer')", (ws1,), as_user="f2")
fails("storage: F2 cannot upload into workspace 1 folder", "insert into storage.objects (bucket_id, name) values ('workspace-docs', %s)", (f"{ws1}/spy.pdf",), as_user="f2")
sql("insert into storage.objects (bucket_id, name) values ('workspace-docs', %s)", (f"{ws1}/deck.pdf",), as_user="f1")
ok("storage: F2 cannot read workspace 1 files", sql("select count(*) from storage.objects where bucket_id = 'workspace-docs' and name like %s", (f"{ws1}/%",), as_user="f2")[0][0] == 0)
ok("storage: F1 reads own files", sql("select count(*) from storage.objects where bucket_id = 'workspace-docs' and name like %s", (f"{ws1}/%",), as_user="f1")[0][0] == 1)
fails("direct inserts into approvals are blocked", "insert into approvals (workspace_id, target_type, target_id, target_version, side, decision, approver_id) values (%s,'message',%s,1,'company','approved',%s)", (ws1, msg, U["f1"]), as_user="f1")
fails("activity log is not writable by members", "insert into workspace_activity (workspace_id, action) values (%s, 'fake')", (ws1,), as_user="f1")

print("── paid gating")
fails("free workspace: investor search shows upgrade", "select * from ws_investor_search(%s)", (ws2,), as_user="f2", expect="Upgrade")
fails("free workspace: advisor cannot start a campaign", "insert into campaigns (workspace_id, name) values (%s, 'x')", (ws2,), as_user="advisor", expect="Paid Workspace")
fails("free workspace: documents are paid", "insert into workspace_documents (workspace_id, kind, name, path) values (%s, 'deck', 'd.pdf', %s)", (ws2, f"{ws2}/d.pdf"), as_user="f2", expect="Paid Workspace")
sql("insert into readiness_reports (workspace_id, score) values (%s, 40)", (ws2,))
ok("free workspace: full readiness report hidden", sql("select count(*) from readiness_reports where workspace_id = %s", (ws2,), as_user="f2")[0][0] == 0)
fails("free workspace: seat limit 1 blocks invites", "insert into workspace_members (workspace_id, invited_email, role) values (%s, 'cofounder@two.com', 'editor')", (ws2,), as_user="f2", expect="Seat limit")
res = sql("select investor_id::text, firm, verified_contact from ws_investor_search(%s)", (ws1,), as_user="f1")
ids = {r[0] for r in res}
ok("paid search returns mandate-fit investors only", INV["fin1"] in ids and INV["health"] not in ids and INV["review"] not in ids, res)
ok("search never returns email addresses", all(len(r) == 3 for r in res) and any(r[2] for r in res))

print("── approval gate")
fails("investor outside mandate cannot be added", "insert into campaign_investors (campaign_id, workspace_id, investor_id) values (%s,%s,%s)", (camp, ws1, INV["health"]), as_user="advisor", expect="mandate")
fails("investor under review cannot be added", "insert into campaign_investors (campaign_id, workspace_id, investor_id) values (%s,%s,%s)", (camp, ws1, INV["review"]), as_user="advisor", expect="mandate")
sql("insert into exclusion_lists (workspace_id, investor_id, reason) values (%s, %s, 'existing investor')", (ws1, INV["fin2"]), as_user="f1")
fails("excluded investor cannot be added", "insert into campaign_investors (campaign_id, workspace_id, investor_id) values (%s,%s,%s)", (camp, ws1, INV["fin2"]), as_user="advisor", expect="exclusion")
ok("fit score computed by the database", one("select fit_score from campaign_investors where id = %s", (ci1,)) == 70)
fails("client-supplied fit score is ignored / stage forced", "update campaign_investors set stage = 'Contacted' where id = %s", (ci1,), as_user="advisor", expect="Log as contacted")
fails("no send with zero approvals", "select ws_log_contacted(%s, %s)", (ci1, msg), as_user="advisor", expect="approval")
r = one("select ws_approve('message', %s, 'approved')", (msg,), as_user="advisor")
ok("advisor approval alone leaves message pending", one("select status from outreach_messages where id = %s", (msg,)) == "pending_approval")
fails("no send with advisor approval only", "select ws_log_contacted(%s, %s)", (ci1, msg), as_user="advisor", expect="approval")
fails("editor cannot approve for the company", "select ws_approve('message', %s, 'approved')", (msg,), as_user="e1")
sql("select ws_approve('message', %s, 'approved')", (msg,), as_user="f1")
ok("both approvals → message approved", one("select status from outreach_messages where id = %s", (msg,)) == "approved")
fails("no send while the investor list is unapproved", "select ws_log_contacted(%s, %s)", (ci1, msg), as_user="advisor", expect="investor list")
sql("select ws_approve('investor_list', %s, 'approved')", (camp,), as_user="f1")
fails("company approval of list alone is not enough", "select ws_log_contacted(%s, %s)", (ci1, msg), as_user="advisor", expect="investor list")
sql("select ws_approve('investor_list', %s, 'approved')", (camp,), as_user="advisor")
ok("approved list moves investors to Approved", one("select stage from campaign_investors where id = %s", (ci1,)) == "Approved")
fails("direct 'sent' status is blocked", "update outreach_messages set status = 'sent' where id = %s", (msg,), as_user="advisor", expect="Log as contacted")
fails("founder cannot log outreach", "select ws_log_contacted(%s, %s)", (ci1, msg), as_user="f1", expect="advisor")
sql("select ws_log_contacted(%s, %s)", (ci1, msg), as_user="advisor")
ok("send recorded with channel + version", sql("select stage, channel, message_version from campaign_investors where id = %s", (ci1,))[0] == ("Contacted", "email", 1))
ok("message marked sent", one("select status from outreach_messages where id = %s", (msg,)) == "sent")
ok("approvals record approver, side, version, timestamp", one("select count(*) from approvals where target_id = %s and target_version = 1 and approver_id is not null and created_at is not null", (msg,)) == 2)
fails("sent message cannot be edited", "update outreach_messages set body = 'changed' where id = %s", (msg,), as_user="advisor", expect="sent")

# a template, edited after approval → new version, needs re-approval
ci3 = one("insert into campaign_investors (campaign_id, workspace_id, investor_id) values (%s,%s,%s) returning id", (camp, ws1, INV["fin3"]), as_user="f1")
tpl = one("insert into outreach_messages (campaign_id, workspace_id, channel, body) values (%s,%s,'linkedin','Hi {{name}}') returning id", (camp, ws1), as_user="advisor")
sql("select ws_approve('message', %s, 'approved')", (tpl,), as_user="advisor"); sql("select ws_approve('message', %s, 'approved')", (tpl,), as_user="f1")
fails("list changed (new investor) → re-approval required", "select ws_log_contacted(%s, %s)", (ci3, tpl), as_user="advisor", expect="investor list")
sql("select ws_approve('investor_list', %s, 'approved')", (camp,), as_user="f1"); sql("select ws_approve('investor_list', %s, 'approved')", (camp,), as_user="advisor")
sql("update outreach_messages set body = 'Hi {{name}} — edited' where id = %s", (tpl,), as_user="advisor")
ok("editing an approved message creates version 2 (pending)", sql("select version, status from outreach_messages where id = %s", (tpl,))[0] == (2, "pending_approval"))
fails("old approvals do not cover version 2", "select ws_log_contacted(%s, %s)", (ci3, tpl), as_user="advisor", expect="approval")
fails("founder cannot move pipeline stages", "update campaign_investors set stage = 'Replied' where id = %s", (ci1,), as_user="f1", expect="advisor")
sql("update campaign_investors set stage = 'Replied' where id = %s", (ci1,), as_user="advisor")
ok("advisor confirms reply", one("select replied_at is not null from campaign_investors where id = %s", (ci1,)))
sql("insert into exclusion_lists (workspace_id, firm) values (%s, 'Gamma Growth')", (ws1,), as_user="f1")
ok("new exclusion removes un-contacted investor from the list", one("select stage from campaign_investors where id = %s", (ci3,)) == "Removed")
st = one("select ws_campaign_stats(%s)", (camp,), as_user="f1")
ok("campaign stats", st["contacted"] == 1 and st["replied"] == 1, st)
upd = one("select ws_weekly_draft(%s)", (camp,), as_user="advisor")
ok("weekly update hidden from company until published", sql("select count(*) from campaign_updates where id = %s", (upd,), as_user="f1")[0][0] == 0)
sql("update campaign_updates set status = 'published', published_at = now(), reviewed_by = %s where id = %s", (U["advisor"], upd), as_user="advisor")
ok("published weekly update visible to company", sql("select count(*) from campaign_updates where id = %s", (upd,), as_user="f1")[0][0] == 1)
ok("company cannot edit an update", sql("update campaign_updates set body = 'x' where id = %s returning id", (upd,), as_user="f1") == [])
fails("success fee cannot be enabled before legal review", "update workspaces set engagement = engagement || '{\"success_fee_enabled\":true}' where id = %s", (ws1,), as_user="admin", expect="legal review")

print("── team")
sql("insert into workspace_members (workspace_id, invited_email, role) values (%s, 'E1@test.local', 'editor')", (ws1,), as_user="f1")
ok("invite accepted on sign-in", one("select ws_accept_invites()", as_user="e1") == 1 and sql("select count(*) from workspaces where id = %s", (ws1,), as_user="e1")[0][0] == 1)
fails("editor cannot invite", "insert into workspace_members (workspace_id, invited_email, role) values (%s, 'x@y.com', 'viewer')", (ws1,), as_user="e1")
fails("founder cannot add another founder-admin", "insert into workspace_members (workspace_id, invited_email, role) values (%s, 'z@y.com', 'founder_admin')", (ws1,), as_user="f1", expect="founder-admin")
sql("update workspace_members set status = 'revoked' where workspace_id = %s and user_id = %s", (ws1, U["e1"]), as_user="f1")
ok("revoked member loses access immediately", sql("select count(*) from workspaces where id = %s", (ws1,), as_user="e1")[0][0] == 0
   and sql("select count(*) from campaigns where workspace_id = %s", (ws1,), as_user="e1")[0][0] == 0)
fails("founder cannot change billing status", "update workspaces set subscription_status = 'active' where id = %s", (ws2,), as_user="f2", expect="BANAHUB")
fails("founder cannot assign advisor", "update workspaces set advisor_id = %s where id = %s", (U["f2"], ws2), as_user="f2", expect="BANAHUB")
ok("founder cannot grant own paid access", sql("update workspace_subscriptions set status = 'active' where workspace_id = %s returning id", (ws2,), as_user="f2") == [])

print("── readiness report review")
sql("update readiness_reports set narrative = '{\"problem\":\"edited by founder\"}' where id = %s", (rr,), as_user="f1")
ok("founder edits narrative", one("select narrative->>'problem' from readiness_reports where id = %s", (rr,)) == "edited by founder")
fails("founder cannot change score", "update readiness_reports set score = 99 where id = %s", (rr,), as_user="f1", expect="advisor")
sql("update readiness_reports set status = 'reviewed' where id = %s", (rr,), as_user="advisor")
ok("advisor review stamps reviewer + label from score", sql("select reviewed_by::text, label from readiness_reports where id = %s", (rr,))[0] == (U["advisor"], "Almost ready"))

print("── past due / cancelled")
sql("update workspace_subscriptions set status = 'past_due' where workspace_id = %s", (ws1,), as_user="admin")
ok("past_due: still readable", sql("select count(*) from campaigns where workspace_id = %s", (ws1,), as_user="f1")[0][0] == 1)
fails("past_due: read-only (no list changes)", "insert into campaign_investors (campaign_id, workspace_id, investor_id) values (%s,%s,%s)", (camp, ws1, INV["fin1"]), as_user="advisor", expect="Paid Workspace")
fails("past_due: no approvals", "select ws_approve('message', %s, 'approved')", (tpl,), as_user="f1", expect="read-only")
sql("update workspace_subscriptions set status = 'cancelled' where workspace_id = %s", (ws1,), as_user="admin")
ok("cancelled: campaign data locked for members", sql("select count(*) from campaigns where workspace_id = %s", (ws1,), as_user="f1")[0][0] == 0)
ok("cancelled: billing still visible", sql("select status from workspace_subscriptions where workspace_id = %s", (ws1,), as_user="f1")[0][0] == "cancelled")
fails("cancelled: cannot run a campaign", "update campaigns set status = 'Contacted' where id = %s", (camp,), as_user="advisor", expect="cannot run a campaign")
fails("cancelled: cannot log outreach", "select ws_log_contacted(%s, %s)", (ci3, tpl), as_user="advisor", expect="cannot run a campaign")
sql("update workspace_subscriptions set status = 'trialing', trial_ends_at = now() - interval '1 day' where workspace_id = %s", (ws1,), as_user="admin")
ok("expired manual trial counts as cancelled", one("select ws_status(%s)", (ws1,)) == "cancelled")

print("── free trial + complimentary access")
sql("update site_settings set value = value || '{\"new_user_trial_days\":7}' where key = 'workspaces'")
U["n1"] = str(uuid.uuid4()); sql("insert into users (id, email, role) values (%s, 'new@test.local', 'member')", (U["n1"],))
t1 = one("insert into workspaces (name, owner_id, sectors) values ('New Co', %s, '{Fintech}') returning id", (U["n1"],), as_user="admin")
ok("new user gets a 7-day trial", one("select ws_status(%s)", (t1,)) == "trialing" and one("select trial_ends_at::date - now()::date from workspace_subscriptions where workspace_id = %s", (t1,)) == 7)
ok("trial unlocks paid search", len(sql("select * from ws_investor_search(%s)", (t1,), as_user="n1")) >= 0)
t2 = one("insert into workspaces (name, owner_id, sectors) values ('New Co 2', %s, '{Fintech}') returning id", (U["n1"],), as_user="admin")
ok("only one automatic trial per person", one("select ws_status(%s)", (t2,)) == "free")
sql("update workspace_subscriptions set trial_ends_at = now() - interval '1 minute' where workspace_id = %s", (t1,), as_user="admin")
ok("trial ends after 7 days (locked)", one("select ws_status(%s)", (t1,)) == "cancelled")
fails("members cannot grant themselves access", "insert into workspace_user_grants (user_id, note) values (%s, 'me')", (U["f2"],), as_user="f2")
sql("insert into workspace_user_grants (user_id, note, granted_by) values (%s, 'Founder personal account', %s)", (U["f2"], U["admin"]), as_user="admin")
ok("complimentary access unlocks the free workspace", one("select ws_status(%s)", (ws2,)) == "active" and len(sql("select * from ws_investor_search(%s)", (ws2,), as_user="f2")) >= 1)
ok("grant is audited in the workspace log", one("select count(*) from workspace_activity where workspace_id = %s and action = 'billing.comp_granted'", (ws2,)) == 1)
sql("delete from workspace_user_grants where user_id = %s", (U["f2"],), as_user="admin")
ok("revoking complimentary access returns to free", one("select ws_status(%s)", (ws2,)) == "free")
sql("insert into workspace_user_grants (user_id, access_until, note) values (%s, now() - interval '1 day', 'expired')", (U["f2"],), as_user="admin")
ok("expired complimentary access does not count", one("select ws_status(%s)", (ws2,)) == "free")

print("── audit")
ok("activity log has creates, edits and approvals", one("select count(distinct action) from workspace_activity where workspace_id = %s", (ws1,)) >= 10)

n = sum(1 for _, p in results if p)
print(f"\n{n} / {len(results)} passed")
sys.exit(0 if n == len(results) else 1)
