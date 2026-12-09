"""Tests for migration 40 (checklist, investor updates with dual approval, investor portal: NDA, Q&A, signals, watchlist, mandate).
Run after run_local.sh has built wst: psql -d wst -f tests/01_stub_40.sql -f sql/40_workspace_investor_features.sql && python3 tests/test_40.py"""
import os, uuid, psycopg2
DSN = os.environ.get("WS_TEST_DSN", "host=/tmp port=5499 user=postgres dbname=wst")
conn = psycopg2.connect(DSN); conn.autocommit = True
U = {k: str(uuid.uuid4()) for k in ["admin", "adv", "f", "ed", "inv", "inv2", "out"]}
res = []
def sql(q, a=None, as_user=None):
    c = conn.cursor()
    try:
        c.execute("begin")
        if as_user: c.execute("select set_config('request.jwt.claim.sub', %s, true)", (U[as_user],)); c.execute("set local role authenticated")
        c.execute(q, a); r = c.fetchall() if c.description else None; c.execute("commit"); return r
    except Exception: c.execute("rollback"); raise
def one(q, a=None, as_user=None): return sql(q, a, as_user)[0][0]
def ok(n, c, i=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n, "" if c else i)
def fails(n, q, a=None, as_user=None, expect=None):
    try: sql(q, a, as_user); ok(n, False, "(no error)")
    except Exception as e: m = str(e).split("\n")[0]; ok(n, expect is None or expect.lower() in m.lower(), m)

for k, role in [("admin","admin"),("adv","member"),("f","member"),("ed","member"),("inv","member"),("inv2","member"),("out","member")]:
    sql("insert into users (id, email, full_name, role) values (%s,%s,%s,%s)", (U[k], f"{k}@t.local", k.upper(), role))
sql("insert into os_staff (user_id, role) values (%s,'advisor')", (U["adv"],))
ws = one("insert into workspaces (name, owner_id, sectors, stage, raise_amount, currency) values ('Co40', %s, '{Fintech}', 'Seed', 500000, 'USD') returning id", (U["f"],), as_user="admin")
sql("update workspaces set advisor_id = %s where id = %s", (U["adv"], ws), as_user="admin")
sql("update workspace_subscriptions set status='active', source='manual' where workspace_id=%s", (ws,), as_user="admin")
sql("insert into workspace_members (workspace_id, user_id, role, status) values (%s,%s,'editor','active')", (ws, U["ed"]), as_user="admin")
dr = one("select deal_room_id from workspaces where id=%s", (ws,))
sql("insert into data_room_access (deal_room_id, grantee_id, granted_by) values (%s,%s,%s)", (dr, U["inv"], U["admin"]))

print("── checklist")
ok("seed standard checklist", one("select ws_seed_checklist(%s)", (ws,), as_user="f") == 16)
ok("seed is one-time", one("select ws_seed_checklist(%s)", (ws,), as_user="f") == 0)
sql("update ws_tasks set status='done', owner_label='CFO' where workspace_id=%s and sort=1", (ws,), as_user="ed")
ok("editor updates task", one("select status from ws_tasks where workspace_id=%s and sort=1", (ws,)) == "done")
ok("investor cannot see checklist", one("select count(*) from ws_tasks", as_user="inv") == 0)
fails("outsider cannot add task", "insert into ws_tasks (workspace_id, title) values (%s,'x')", (ws,), as_user="out")

print("── investor updates (company + advisor approval)")
up = one("""insert into ws_updates (workspace_id, title, body, kpis, status) values (%s,'Nov update','Body','[{"label":"MRR","value":"42000","unit":"USD"}]','published') returning id""", (ws,), as_user="ed")
ok("insert is forced to draft", one("select status from ws_updates where id=%s", (up,)) == "draft")
fails("cannot set status directly", "update ws_updates set status='published' where id=%s", (up,), as_user="f", expect="Submit")
fails("editor cannot approve for company", "select ws_update_action(%s,'submit')", (up,), as_user="ed", expect="founder-admin")
fails("advisor cannot publish before company", "select ws_update_action(%s,'approve')", (up,), as_user="adv", expect="company must approve")
sql("select ws_update_action(%s,'submit')", (up,), as_user="f")
fails("founder cannot give advisor approval", "select ws_update_action(%s,'approve')", (up,), as_user="f", expect="advisor")
sql("select ws_update_action(%s,'approve')", (up,), as_user="adv")
ok("published after both approvals", one("select status from ws_updates where id=%s", (up,)) == "published")
ok("investor without NDA cannot read update", one("select count(*) from ws_updates", as_user="inv") == 0)

print("── NDA + teaser")
r = sql("select company, nda_accepted from investor_shared_raises()", as_user="inv")
ok("investor sees shared raise teaser", r and r[0][0] == "Co40" and r[0][1] is False, r)
ok("other investor sees nothing", sql("select count(*) from investor_shared_raises()", as_user="inv2")[0][0] == 0)
fails("cannot ask before NDA", "insert into dr_questions (deal_room_id, question) values (%s,'What is burn?')", (dr,), as_user="inv")
fails("no-access user cannot accept NDA", "insert into dr_nda (deal_room_id, full_name) values (%s,'X Y')", (dr,), as_user="inv2")
sql("insert into dr_nda (deal_room_id, full_name, firm) values (%s,'Ina Vest','Fund A')", (dr,), as_user="inv")
ok("NDA accepted", sql("select nda_accepted, updates from investor_shared_raises()", as_user="inv")[0] == (True, 1))
ok("investor reads published update after NDA", one("select count(*) from ws_updates", as_user="inv") == 1)
sql("update ws_updates set body='Edited' where id=%s", (up,), as_user="ed")
ok("editing takes update down until re-approved", one("select status from ws_updates where id=%s", (up,)) == "draft" and one("select count(*) from ws_updates", as_user="inv") == 0)

print("── Q&A and signals")
q = one("insert into dr_questions (deal_room_id, question) values (%s,'What is monthly burn?') returning id", (dr,), as_user="inv")
ok("company sees question", one("select count(*) from dr_questions", as_user="f") == 1)
ok("other investor cannot see it", one("select count(*) from dr_questions", as_user="inv2") == 0)
sql("update dr_questions set answer='USD 38k' where id=%s", (q,), as_user="f")
ok("answer stamped", one("select answered_by::text from dr_questions where id=%s", (q,)) == U["f"])
ok("investor cannot answer (0 rows)", sql("update dr_questions set answer='hack' where id=%s returning id", (q,), as_user="inv") == [])
ok("investor answer attempt changed nothing", one("select answer from dr_questions where id=%s", (q,)) == "USD 38k")
sid = one("insert into dr_signals (deal_room_id, kind, amount_hint, currency, preferred_times) values (%s,'meeting',100000,'USD','Tue pm') returning id", (dr,), as_user="inv")
ok("signal visible to company", one("select count(*) from dr_signals", as_user="f") == 1)
sql("update dr_signals set status='acknowledged' where id=%s", (sid,), as_user="f")
fails("company cannot rewrite signal", "update dr_signals set amount_hint=1 where id=%s", (sid,), as_user="f", expect="status")
ok("admin notified (question + meeting)", one("select count(*) from admin_notifications where title like 'Investor %%'") == 2)

print("── watchlist + mandate")
sql("insert into investor_watchlist (deal_room_id) values (%s)", (dr,), as_user="inv")
ok("watching flag", one("select watching from investor_shared_raises()", as_user="inv") is True)
fails("cannot watch raise not shared", "insert into investor_watchlist (deal_room_id) values (%s)", (dr,), as_user="inv2")
sql("insert into investor_mandates (sectors, stages, ticket_min, ticket_max, currency) values ('{Fintech}','{Seed}',50000,250000,'USD')", as_user="inv")
ok("own mandate readable", one("select count(*) from investor_mandates", as_user="inv") == 1)
ok("others cannot read mandate", one("select count(*) from investor_mandates", as_user="inv2") == 0)
ok("admin can read mandates", one("select count(*) from investor_mandates", as_user="admin") == 1)
sql("update data_room_access set revoked_at=now() where grantee_id=%s", (U["inv"],))
ok("revoked access hides everything", one("select count(*) from investor_shared_raises()", as_user="inv") == 0 and one("select count(*) from ws_updates", as_user="inv") == 0)
print(f"\n{sum(res)} / {len(res)} passed")
