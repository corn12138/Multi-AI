package main

import (
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func codexFixture(t *testing.T, a *App, id string, settings M) {
	t.Helper()
	if a.account(id)["executable"] == "" {
		fake(t, a, id)
	}
	settings["email"] = id + "@example.invalid"
	must(os.WriteFile(filepath.Join(a.profile(a.account(id)), "fixture-account.json"), []byte(js(settings)), 0600))
}

func assertRunAccounts(t *testing.T, a *App, task string, want ...string) {
	t.Helper()
	var got []string
	for _, r := range a.rows("SELECT accountId FROM runs WHERE taskId=? ORDER BY rowid", task) {
		got = append(got, str(r["accountId"]))
	}
	if !slices.Equal(got, want) {
		t.Fatalf("running accounts %v, want %v", got, want)
	}
}

func awaitProbe(t *testing.T, gate string) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(gate + ".started"); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the fixture did not reach the probe")
}

func TestAccountCooldownAcrossProjects(t *testing.T) {
	a := fixture(t)
	codexFixture(t, a, "codex-a", M{"outcome": "quota"})
	fake(t, a, "deepseek")
	for i := 0; i < 2; i++ {
		_, project, task := projectTask(t, a)
		a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a", "deepseek"}})
		a.start(task, "")
		waitState(t, a, task, "review")
		if i == 0 {
			assertRunAccounts(t, a, task, "codex-a", "deepseek")
		} else {
			assertRunAccounts(t, a, task, "deepseek")
		}
	}
}

func TestDispatchRechecksChangesDuringQuotaProbe(t *testing.T) {
	for _, change := range []string{"removed from project", "reordered", "account quota"} {
		t.Run(change, func(t *testing.T) {
			a := fixture(t)
			gate := filepath.Join(t.TempDir(), "release-probe")
			codexFixture(t, a, "codex-a", M{"probeGate": gate})
			fake(t, a, "deepseek")
			_, project, task := projectTask(t, a)
			a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a", "deepseek"}})
			a.start(task, "")
			awaitProbe(t, gate)
			switch change {
			case "removed from project":
				a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"deepseek"}})
			case "reordered":
				a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"deepseek", "codex-a"}})
			case "account quota":
				at := now()
				a.saveCooldown("codex-a", 0, at, at)
			}
			must(os.WriteFile(gate, nil, 0600))
			waitState(t, a, task, "review")
			assertRunAccounts(t, a, task, "deepseek")
		})
	}
}

func TestWaitingTaskSwitchesToSelectedAccount(t *testing.T) {
	a := fixture(t)
	codexFixture(t, a, "codex-a", M{"outcome": "quota"})
	codexFixture(t, a, "codex-b", M{})
	_, project, task := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a"}})
	a.start(task, "")
	waitState(t, a, task, "waiting")
	if !strings.Contains(str(a.task(task)["reason"]), "Codex A") {
		t.Fatal(a.task(task))
	}
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-b"}})
	waitState(t, a, task, "review")
	assertRunAccounts(t, a, task, "codex-a", "codex-b")
	if a.one("SELECT handoffReason FROM runs WHERE taskId=? AND accountId='codex-b'", task)["handoffReason"] != "Codex A 可用额度已耗尽" {
		t.Fatal("the resumed turn lost its handoff reason")
	}
}

func TestMidRunQuotaUsesReportedReset(t *testing.T) {
	a := fixture(t)
	reset := (now()/1000 + 3600) * 1000
	limits := M{"rateLimits": M{"primary": M{"usedPercent": 100, "resetsAt": reset / 1000}}}
	codexFixture(t, a, "codex-a", M{"outcome": "quota", "updatedLimits": limits})
	_, project, task := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a"}})
	a.start(task, "")
	waitState(t, a, task, "waiting")
	if wake := a.task(task)["wake"]; wake != reset {
		t.Fatalf("waiting until %v, provider reset is %v", wake, reset)
	}
	assertRunAccounts(t, a, task, "codex-a")
}

func TestChatHandoffKeepsOneRequestAndWorkInProgress(t *testing.T) {
	a := fixture(t)
	dir, project, _ := projectTask(t, a)
	codexFixture(t, a, "codex-a", M{"outcome": "quota"})
	fake(t, a, "deepseek")
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a", "deepseek"}})
	chat := str(a.dispatch(M{"type": "chat.create", "projectId": project}))
	const message = "continue the current change"
	request := M{"type": "chat.send", "chatId": chat, "requestId": "turn-1", "text": message}
	a.dispatch(request)
	a.dispatch(request)
	waitState(t, a, chat, "review")
	assertRunAccounts(t, a, chat, "codex-a", "deepseek")
	prompt, err := os.ReadFile(filepath.Join(dir, "received.txt"))
	if err != nil || !strings.Contains(string(prompt), "first.txt") || !strings.Contains(string(prompt), "regression check failed at step 7") || strings.Count(string(prompt), message) != 1 {
		t.Fatal("the incoming account needs the changed file, tool result and exactly one user request")
	}
	last := a.one("SELECT text FROM events WHERE taskId=? AND kind='handoff' ORDER BY id DESC LIMIT 1", chat)
	if !strings.Contains(str(last["text"]), "Codex A 可用额度已耗尽") {
		t.Fatal("the handoff has no reason")
	}
	feed := maps(a.messages(chat, nil)["messages"])
	if len(feed) != 3 || feed[0]["role"] != "user" || feed[0]["text"] != message ||
		feed[1]["role"] != "handoff" || feed[1]["account"] != "DeepSeek" || feed[1]["text"] != "Codex A 可用额度已耗尽" ||
		feed[2]["role"] != "assistant" || feed[2]["text"] != "fixed" || feed[2]["account"] != "DeepSeek" {
		t.Fatalf("unexpected public transcript %#v", feed)
	}
	if strings.Contains(a.chatPrompt(a.chat(chat), a.project(project)), "handoff ・") {
		t.Fatal("the display-only handoff was fed back as conversation history")
	}
	a.exec("UPDATE runs SET handoffReason='' WHERE taskId=?", chat)
	if len(maps(a.messages(chat, nil)["messages"])) != 2 {
		t.Fatal("a legacy handoff exposed its private checkpoint in the transcript")
	}
}

func TestChatShowsHandoffWhileNextLoginIsChecked(t *testing.T) {
	a := fixture(t)
	codexFixture(t, a, "codex-a", M{"outcome": "quota"})
	fake(t, a, "gemini-b")
	_, project, _ := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a", "gemini-b"}})
	gate := filepath.Join(t.TempDir(), "release")
	must(os.WriteFile(filepath.Join(a.profile(a.account("gemini-b")), "fixture-probe-gate"), []byte(gate), 0600))
	t.Cleanup(func() { _ = os.WriteFile(gate, nil, 0600) })
	chat := str(a.dispatch(M{"type": "chat.create", "projectId": project}))
	a.dispatch(M{"type": "chat.send", "chatId": chat, "requestId": "handoff", "text": "continue"})
	awaitProbe(t, gate)
	if reason := a.one(chatList+" WHERE c.id=?", chat)["reason"]; reason != "Codex A 可用额度已耗尽，正在核对下一接手账号" {
		t.Fatalf("the live chat still showed an executor that had ended: %v", reason)
	}
	if r := a.one("SELECT 1 FROM runs WHERE taskId=? AND ended IS NULL", chat); r != nil {
		t.Fatal("the next account started before verification")
	}
	must(os.WriteFile(gate, nil, 0600))
	waitState(t, a, chat, "review")
	assertRunAccounts(t, a, chat, "codex-a", "gemini-b")
}

func TestProjectRoutePreview(t *testing.T) {
	a := fixture(t)
	_, project, _ := projectTask(t, a)
	setRoute := func(route ...string) { a.dispatch(M{"type": "project.route", "projectId": project, "route": route}) }
	preview := func(mode, id string) M {
		t.Helper()
		s := a.dispatch(M{"type": "state"}).(M)
		p := obj(maps(s["projects"])[0]["preview"])
		if str(p["accountId"]) != id || p["mode"] != mode {
			t.Fatalf("route forecast %#v, want %s %s", p, mode, id)
		}
		return p
	}
	setRoute("codex-a", "gemini-b")
	preview("verify", "codex-a")
	a.exec("UPDATE accounts SET state='ready'")
	preview("auto", "codex-a")
	setRoute("gemini-b", "codex-a")
	preview("auto", "gemini-b")
	reset := now() + 60000
	a.saveCooldown("gemini-b", reset, now(), now())
	if !strings.Contains(str(preview("auto", "codex-a")["reason"]), "Gemini B 额度冷却中") {
		t.Fatal("the skipped account was not explained")
	}
	a.saveCooldown("codex-a", 0, now(), now())
	if preview("waiting", "")["wake"] != reset {
		t.Fatal("the forecast lost the earliest known reset")
	}
	a.exec("UPDATE cooldowns SET untilTime=? WHERE accountId='gemini-b'", now()-1)
	preview("auto", "gemini-b")
	a.exec("UPDATE accounts SET state='mismatch',detail='身份不符' WHERE id='gemini-b'")
	if preview("waiting", "")["wake"] != nil {
		t.Fatal("an indefinite hold was given a made-up reset")
	}
	setRoute("claude")
	a.exec("UPDATE accounts SET state='desktop' WHERE id='claude'")
	preview("desktop", "claude")
	setRoute("deepseek")
	a.exec("UPDATE accounts SET connection='api' WHERE id='deepseek'")
	preview("waiting", "")
	setRoute("deepseek")
	preview("auto", "deepseek")
	a.exec("UPDATE projects SET route='[]' WHERE id=?", project)
	preview("empty", "")
	if a.one("SELECT 1 FROM runs") != nil {
		t.Fatal("previewing a route should not start a run")
	}
}

func TestReboundCardStartsNewNativeSession(t *testing.T) {
	a := fixture(t)
	t.Setenv("MULTI_AI_CAPTURE_CHAT", "1")
	codexFixture(t, a, "codex-a", M{})
	_, project, _ := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a"}})
	chat := str(a.dispatch(M{"type": "chat.create", "projectId": project}))
	send := func(request string) {
		a.dispatch(M{"type": "chat.send", "chatId": chat, "requestId": request, "text": request})
		waitState(t, a, chat, "review")
	}
	send("before changing login")
	profile := t.TempDir()
	must(os.WriteFile(filepath.Join(profile, "fixture-account.json"), []byte(js(M{"email": "second@example.invalid"})), 0600))
	a.dispatch(M{"type": "account.profile", "accountId": "codex-a", "path": profile})
	send("after changing login")
	method, err := os.ReadFile(filepath.Join(profile, "fixture-thread-method"))
	if err != nil || string(method) != "thread/start" {
		t.Fatalf("new login used %q, want a fresh native session", method)
	}
}

func TestThrottleRetriesSameAccountAfterEarlierAccountRecovers(t *testing.T) {
	a := fixture(t)
	codexFixture(t, a, "codex-a", M{"outcome": "429"})
	a.exec("UPDATE accounts SET executable=? WHERE id='deepseek'", filepath.Join(t.TempDir(), "absent"))
	_, project, task := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"deepseek", "codex-a"}})
	a.start(task, "")
	waitState(t, a, task, "waiting")
	wake := a.task(task)["wake"]
	fake(t, a, "deepseek")
	a.dispatch(M{"type": "account.refresh", "accountId": "deepseek"})
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a", "deepseek"}})
	if wake == nil || wake != a.task(task)["wake"] {
		t.Fatal("refreshing or reordering an eligible account interrupted the backoff")
	}
	codexFixture(t, a, "codex-a", M{})
	a.exec("UPDATE tasks SET wake=? WHERE id=?", now(), task)
	a.wakeWaiting("")
	waitState(t, a, task, "review")
	assertRunAccounts(t, a, task, "codex-a", "codex-a")
}

func TestDueWakeHonorsPauseAndExtendedDeadline(t *testing.T) {
	a := fixture(t)
	_, project, task := projectTask(t, a)
	codexFixture(t, a, "codex-a", M{})
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a"}})
	a.setState(task, "waiting", "retry pending", now()+60000)
	a.resumeDue(task)
	if a.task(task)["state"] != "waiting" {
		t.Fatal("an old wake interrupted the new backoff")
	}
	a.setState(task, "waiting", "due", now())
	a.pause(task)
	a.resumeDue(task)
	if a.task(task)["state"] != "paused" {
		t.Fatal("a stale wake restarted a manually paused task")
	}
	assertRunAccounts(t, a, task)
}

func TestUnknownResetNeedsFreshAccountWindow(t *testing.T) {
	a := fixture(t)
	_, project, task := projectTask(t, a)
	codexFixture(t, a, "codex-a", M{"outcome": "quota"})
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a"}})
	a.start(task, "")
	waitState(t, a, task, "waiting")
	if a.cooldown("codex-a") == nil || a.task(task)["wake"] != nil {
		t.Fatal("an unknown reset must wait for an account observation")
	}
	codexFixture(t, a, "codex-a", M{"limits": M{"rateLimits": M{"limitId": "codex-spark", "primary": M{"usedPercent": 0}}}})
	a.dispatch(M{"type": "account.refresh", "accountId": "codex-a"})
	if a.cooldown("codex-a") == nil || a.task(task)["wake"] != nil {
		t.Fatal("a different model pool released the account")
	}
	codexFixture(t, a, "codex-a", M{})
	a.dispatch(M{"type": "account.refresh", "accountId": "codex-a"})
	if a.cooldown("codex-a") != nil || a.task(task)["wake"] == nil {
		t.Fatal("verified recovery did not release the account and wake the task")
	}
	a.wakeWaiting("")
	waitState(t, a, task, "review")
	assertRunAccounts(t, a, task, "codex-a", "codex-a")
}

func TestWaitingTaskReceivesNewResetTime(t *testing.T) {
	a := fixture(t)
	codexFixture(t, a, "codex-a", M{"outcome": "quota"})
	_, project, task := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{"codex-a"}})
	a.start(task, "")
	waitState(t, a, task, "waiting")
	reset := (now()/1000 + 3600) * 1000
	codexFixture(t, a, "codex-a", M{"limits": M{"rateLimits": M{
		"primary": M{"usedPercent": 100, "resetsAt": reset / 1000}, "secondary": M{"usedPercent": 32},
	}}})
	a.dispatch(M{"type": "account.refresh", "accountId": "codex-a"})
	if a.task(task)["wake"] != reset {
		t.Fatal("the waiting task missed the new reset time")
	}
	a.wakeWaiting("")
	assertRunAccounts(t, a, task, "codex-a")
}

func TestAccountCooldownMigration(t *testing.T) {
	dir := t.TempDir()
	a := openApp(dir, io.Discard)
	at := now()
	a.tx(func(q queries) {
		q.exec("DROP TABLE cooldowns")
		q.exec("CREATE TABLE cooldowns(taskId TEXT,provider TEXT,accountId TEXT,untilTime INTEGER,PRIMARY KEY(taskId,provider))")
		q.exec(`INSERT INTO cooldowns VALUES ('one','codex','codex-a',?),('two','codex','codex-a',NULL),
			('three','codex','codex-b',?),('four','codex','codex-b',?),('five','claude','claude',?)`, at+90000, at+60000, at+80000, at-1)
	})
	a.close()
	for i := 0; i < 2; i++ {
		a = openApp(dir, io.Discard)
		rows := a.rows("SELECT accountId,untilTime FROM cooldowns ORDER BY accountId")
		a.close()
		if len(rows) != 2 || rows[0]["accountId"] != "codex-a" || rows[0]["untilTime"] != nil || rows[1]["accountId"] != "codex-b" || rows[1]["untilTime"] != at+80000 {
			t.Fatalf("cooldowns on open %d: %v", i, rows)
		}
	}
}
