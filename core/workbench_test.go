package main

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func fixture(t *testing.T) *App {
	t.Helper()
	chatHome(t)
	t.Setenv("GIT_CONFIG_COUNT", "0")
	t.Setenv("MULTI_AI_FIXTURE", "1")
	a := openApp(t.TempDir(), io.Discard)
	t.Cleanup(a.close)
	return a
}
func projectTask(t *testing.T, a *App) (string, string, string) {
	t.Helper()
	dir := t.TempDir()
	p := str(a.dispatch(M{"type": "project.open", "path": dir}))
	task := str(a.dispatch(M{"type": "task.create", "projectId": p, "title": "修复回归", "goal": "修复版本检查", "acceptance": "回归测试通过"}))
	return dir, p, task
}
func TestUpdateQuiescence(t *testing.T) {
	a := fixture(t)
	_, _, id := projectTask(t, a)
	a.jobsMu.Lock()
	a.jobs[id] = &job{}
	a.jobsMu.Unlock()
	if err := try(func() { a.dispatch(M{"type": "update.prepare"}) }); err == nil || a.updating {
		t.Fatal("an active executor must keep the update gate open for normal work")
	}
	a.jobsMu.Lock()
	delete(a.jobs, id)
	a.jobsMu.Unlock()
	a.dispatch(M{"type": "update.prepare"})
	if err := try(func() { a.start(id, "") }); err == nil || !strings.Contains(err.Error(), "更新") {
		t.Fatal("a scheduler wake must not start work after update preparation")
	}
}
func fake(t *testing.T, a *App, id string) {
	t.Helper()
	exe, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	a.exec("UPDATE accounts SET executable=?,profile=? WHERE id=?", exe, t.TempDir(), id)
}
func waitState(t *testing.T, a *App, id, want string) {
	t.Helper()
	end := time.Now().Add(12 * time.Second)
	for time.Now().Before(end) {
		a.jobsMu.Lock()
		busy := a.jobs[id] != nil
		a.jobsMu.Unlock()
		if !busy && a.task(id)["state"] == want {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("task state %v; wanted %s", a.task(id), want)
}
func TestMain(m *testing.M) {
	if len(os.Args) > 2 && os.Args[1] == "--google-status" {
		main()
		return
	}
	if os.Getenv("MULTI_AI_FIXTURE") == "1" && len(os.Args) > 1 && !strings.HasPrefix(os.Args[1], "-test.") {
		fixtureClient()
		return
	}
	os.Exit(m.Run())
}
func waitFixtureProbe(gate string) {
	if gate == "" {
		return
	}
	must(os.WriteFile(gate+".started", nil, 0600))
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(gate); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}
func fixtureClient() {
	args := strings.Join(os.Args[1:], " ")
	var account M
	if profile := os.Getenv("CODEX_HOME"); profile != "" {
		if raw, err := os.ReadFile(filepath.Join(profile, "fixture-account.json")); err == nil {
			account = obj(unpack(string(raw)))
		}
	}
	write := func(m M) { json.NewEncoder(os.Stdout).Encode(m) }
	if strings.Contains(args, "--patch") {
		write(M{"method": "multi-ai/account", "params": M{"state": "signed-in", "subject": hash("test harness"), "label": "Test Harness", "wallets": []M{{"currency": "CNY", "balance": "5"}}}})
		io.Copy(io.Discard, os.Stdin)
		return
	}
	if strings.Contains(args, "usage --json") {
		fmt.Print(js(M{"status": "SUCCESS", "command": M{"data": M{"groups": []M{{"name": "Gemini Models", "buckets": []M{{"window": "weekly", "remaining_fraction": 0.75}}}}}}}))
		return
	}
	if os.Args[1] == "--settings" {
		gate, _ := os.ReadFile(filepath.Join(os.Getenv("HOME"), "fixture-probe-gate"))
		waitFixtureProbe(string(gate))
		cmd := str(obj(obj(unpack(os.Args[2]))["statusLine"])["command"])
		s := exec.Command("/bin/sh", "-c", cmd)
		s.Stdin = strings.NewReader(js(M{"email": filepath.Base(os.Getenv("HOME")) + "@example.invalid"}))
		s.Run()
		io.Copy(io.Discard, os.Stdin)
		return
	}
	if strings.Contains(args, "auth status") {
		fmt.Print("{\"loggedIn\":false}")
		return
	}
	scan := bufio.NewScanner(os.Stdin)
	scan.Buffer(make([]byte, 4096), 2<<20)
	for scan.Scan() {
		r := obj(unpack(scan.Text()))
		if r == nil || r["id"] == nil {
			continue
		}
		data := M{}
		params := obj(r["params"])
		mode := first(str(account["outcome"]), os.Getenv("MULTI_AI_TEST_OUTCOME"))
		emit := func(method string, p M) { write(M{"method": method, "params": p}) }
		switch r["method"] {
		case "initialize":
			data = M{"protocolVersion": 1}
		case "account/read":
			data = M{"account": M{"type": "chatgpt", "email": first(str(account["email"]), "owner@example.invalid")}}
		case "account/rateLimits/read":
			waitFixtureProbe(str(account["probeGate"]))
			data = M{"rateLimits": M{"primary": M{"usedPercent": 20, "windowDurationMins": 300}}}
			if limits := obj(account["limits"]); limits != nil {
				data = limits
			}
		case "model/list":
			data = M{"data": []M{{"model": "fixture", "isDefault": true}}}
		case "thread/start", "thread/resume":
			if os.Getenv("MULTI_AI_CAPTURE_CHAT") == "1" {
				must(os.WriteFile(filepath.Join(os.Getenv("CODEX_HOME"), "fixture-thread-method"), []byte(str(r["method"])), 0600))
			}
			data = M{"thread": M{"id": "thread-1"}}
		case "turn/start":
			data = M{"turn": M{"id": "turn-1"}}
			write(M{"id": r["id"], "result": data})
			if os.Getenv("MULTI_AI_CAPTURE_CHAT") == "1" {
				input := str(obj(arr(params["input"])[0])["text"])
				must(os.WriteFile("chat-input.txt", []byte(input), 0600))
				emit("item/completed", M{"item": M{"type": "agentMessage", "text": "fixture assistant answer"}})
			}
			if mode == "approval" {
				write(M{"id": "ask-1", "method": "item/commandExecution/requestApproval", "params": M{"command": "fixture test"}})
				continue
			}
			emit("item/started", M{"item": M{"type": "commandExecution", "id": "tool-1", "command": "fixture test"}})
			if mode != "interrupted" {
				emit("item/completed", M{"item": M{"type": "commandExecution", "id": "tool-1", "aggregatedOutput": "regression check failed at step 7"}})
			}
			if mode == "quota" || mode == "interrupted" {
				os.WriteFile("first.txt", []byte("first agent evidence"), 0600)
				if limits := obj(account["updatedLimits"]); limits != nil {
					emit("account/rateLimits/updated", limits)
				}
				emit("turn/completed", M{"turn": M{"status": "failed", "error": M{"message": "insufficient_quota"}}})
			} else if mode == "429" {
				emit("turn/completed", M{"turn": M{"status": "failed", "error": M{"message": "HTTP 429"}}})
			} else {
				emit("turn/completed", M{"turn": M{"status": "completed"}})
			}
			continue
		case "session/new":
			data = M{"sessionId": "s-1"}
		case "session/prompt":
			text := str(obj(arr(params["prompt"])[0])["text"])
			os.WriteFile("received.txt", []byte(text), 0600)
			emit("session/update", M{"sessionId": "s-1", "update": M{"sessionUpdate": "agent_message_chunk", "content": M{"type": "text", "text": "fixed"}}})
			data = M{"stopReason": "end_turn"}
		default:
			if r["id"] == "ask-1" {
				emit("turn/completed", M{"turn": M{"status": "completed"}})
				continue
			}
		}
		write(M{"id": r["id"], "result": data})
	}
}
func TestAccountMigration(t *testing.T) {
	dir := t.TempDir()
	db, e := sql.Open("sqlite", filepath.Join(dir, "workbench.sqlite"))
	must(e)
	_, e = db.Exec("CREATE TABLE accounts(id TEXT PRIMARY KEY,provider TEXT,label TEXT,state TEXT DEFAULT 'unknown',identity TEXT DEFAULT '',profile TEXT DEFAULT '',executable TEXT DEFAULT '',detail TEXT DEFAULT '',buckets TEXT DEFAULT '[]',observed INTEGER); INSERT INTO accounts(id,provider,label,state,observed) VALUES('gemini-a','gemini','A','login',10),('gemini-b','gemini','B','ready',20)")
	must(e)
	db.Close()
	a := openApp(dir, io.Discard)
	if !yes(a.account("gemini-b")["localProfile"]) || yes(a.account("gemini-a")["localProfile"]) || len(a.accounts()) != 2 {
		t.Fatal("legacy login ownership changed")
	}
	a.tx(func(q queries) { q.remove("gemini-a"); q.remove("gemini-b") })
	a.close()
	a = openApp(dir, io.Discard)
	defer a.close()
	if len(a.accounts()) != 0 {
		t.Fatal("removed accounts reappeared")
	}
}
func TestCRUDAndRoute(t *testing.T) {
	a := fixture(t)
	_, p, task := projectTask(t, a)
	paid := str(a.dispatch(M{"type": "account.add", "provider": "deepseek", "connection": "api", "label": "test-api"}))
	a.dispatch(M{"type": "account.rename", "accountId": paid, "label": "paid"})
	if e := try(func() {
		a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a", "codex-b"}})
	}); e == nil {
		t.Fatal("duplicate provider")
	}
	a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a", paid}})
	a.exec("INSERT INTO runs(id,taskId,accountId,started) VALUES('test',?,?,?)", task, paid, now())
	if e := try(func() { a.tx(func(q queries) { q.remove(paid) }) }); e == nil {
		t.Fatal("removed a running account")
	}
	a.exec("UPDATE runs SET ended=? WHERE id='test'", now())
	a.tx(func(q queries) { q.remove(paid) })
	if len(list(a.project(p)["route"])) != 1 || a.one("SELECT 1 FROM api_projects") != nil || a.one("SELECT label FROM accounts WHERE id=?", paid)["label"] != "paid" {
		t.Fatal("wrong deletion scope")
	}
}
func TestQuotaWindows(t *testing.T) {
	d := M{"version": 2, "samples": []any{M{"org": "only", "t": now() - 2000, "u": M{"fh": 0., "sd": 100., "cw": -4.}}, M{"t": now(), "u": M{"sd": 15.}}}}
	s := parseSamples(d)
	if len(s) != 1 || s[0]["key"] != hash("only") {
		t.Fatal(s)
	}
	b := maps(s[0]["buckets"])
	if len(b) != 2 || num(b[0]["remaining"]) != 100 || num(b[1]["remaining"]) != 0 || b[1]["reset"] != nil {
		t.Fatal(b)
	}
	if len(wallets(M{"wallets": []any{M{"currency": "CNY", "balance": "2.70"}, M{"currency": "USD", "balance": "1"}}, "bonus": []any{M{"currency": "CNY", "balance": "3.10"}}})) != 3 {
		t.Fatal("wallet groups")
	}
	if len(codexBuckets(M{})) != 0 || len(wallets(M{})) != 0 {
		t.Fatal("unknown became zero")
	}
}
func TestIdentityAndIsolatedProfile(t *testing.T) {
	a := fixture(t)
	for _, id := range []string{"codex-a", "codex-b"} {
		fake(t, a, id)
	}
	if r := a.refresh("codex-a"); r["state"] != "ready" || len(maps(r["buckets"])) != 1 {
		t.Fatal(r)
	}
	if r := a.refresh("codex-b"); r["state"] != "mismatch" || r["observed"] != nil {
		t.Fatal(r)
	}
	a.exec("UPDATE accounts SET buckets='[{\"remaining\":59}]',observed=7,identity='other@example.invalid' WHERE id='codex-b'")
	r := a.refresh("codex-b")
	if !yes(r["quotaStale"]) || num(r["observed"]) != 7 || r["identity"] != "other@example.invalid" {
		t.Fatal(r)
	}
	if a.profile(a.account("codex-a")) == a.profile(a.account("codex-b")) {
		t.Fatal("shared profile")
	}
}
func TestGeminiIsolatedIdentity(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("native PTY fixture uses sh")
	}
	a := fixture(t)
	for _, id := range []string{"gemini-a", "gemini-b"} {
		fake(t, a, id)
		p := filepath.Join(t.TempDir(), id)
		must(os.MkdirAll(p, 0700))
		a.exec("UPDATE accounts SET profile=? WHERE id=?", p, id)
		r := a.refresh(id)
		if r["identity"] != id+"@example.invalid" || r["state"] != "ready" || num(maps(r["buckets"])[0]["remaining"]) != 75 {
			t.Fatal(r)
		}
	}
}
func TestHardQuotaHandoff(t *testing.T) {
	a := fixture(t)
	t.Setenv("MULTI_AI_TEST_OUTCOME", "quota")
	dir, p, id := projectTask(t, a)
	fake(t, a, "codex-a")
	fake(t, a, "deepseek")
	a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a", "deepseek"}})
	a.dispatch(M{"type": "task.note", "taskId": id, "text": "保留旧接口"})
	a.start(id, "")
	waitState(t, a, id, "review")
	b, e := os.ReadFile(filepath.Join(dir, "received.txt"))
	if e != nil || !bytes.Contains(b, []byte("regression check failed at step 7")) || !bytes.Contains(b, []byte("first.txt")) || !bytes.Contains(b, []byte("保留旧接口")) {
		t.Fatal("handoff missing evidence", e)
	}
	a.dispatch(M{"type": "task.accept", "taskId": id})
	n := len(maps(a.detail(id)["changes"]))
	os.WriteFile(filepath.Join(dir, "outside"), []byte("outside"), 0600)
	if n != len(maps(a.detail(id)["changes"])) || n < 2 {
		t.Fatal("review changed after acceptance")
	}
}
func TestMissingReceiptLocksWorktree(t *testing.T) {
	a := fixture(t)
	t.Setenv("MULTI_AI_TEST_OUTCOME", "interrupted")
	_, p, id := projectTask(t, a)
	fake(t, a, "codex-a")
	a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a"}})
	a.start(id, "")
	waitState(t, a, id, "attention")
	if a.one("SELECT 1 FROM locks WHERE taskId=?", id) == nil || len(a.openTools(id)) != 1 {
		t.Fatal("missing lease")
	}
	if try(func() { a.start(id, "") }) == nil {
		t.Fatal("unverified resume")
	}
	a.dispatch(M{"type": "task.reconcile", "taskId": id, "text": "已核对退出状态"})
	if len(a.openTools(id)) != 0 || a.one("SELECT 1 FROM locks WHERE taskId=?", id) != nil {
		t.Fatal("reconcile failed")
	}
}
func TestTemporaryThrottle(t *testing.T) {
	a := fixture(t)
	t.Setenv("MULTI_AI_TEST_OUTCOME", "429")
	_, p, id := projectTask(t, a)
	fake(t, a, "codex-a")
	a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a", "claude"}})
	a.start(id, "")
	waitState(t, a, id, "waiting")
	if a.task(id)["wake"] == nil || a.one("SELECT 1 FROM cooldowns") != nil || len(a.rows("SELECT id FROM runs")) != 1 {
		t.Fatal("temporary throttle changed providers")
	}
}
func TestApproval(t *testing.T) {
	a := fixture(t)
	t.Setenv("MULTI_AI_TEST_OUTCOME", "approval")
	_, p, id := projectTask(t, a)
	fake(t, a, "codex-a")
	a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a"}})
	a.start(id, "")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for ctx.Err() == nil {
		if ps := maps(obj(a.dispatch(M{"type": "state"}))["approvals"]); len(ps) == 1 {
			a.answer(str(ps[0]["id"]), true)
			waitState(t, a, id, "review")
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("approval was not delivered")
}
func TestWorkspaceSegments(t *testing.T) {
	a := fixture(t)
	dir, _, id := projectTask(t, a)
	file := filepath.Join(dir, "dirty.txt")
	os.WriteFile(file, []byte("old local\n"), 0600)
	a.beginSegment(id, dir)
	os.WriteFile(file, []byte("updated local\n"), 0600)
	a.freeze(id)
	os.WriteFile(filepath.Join(dir, "outside.txt"), []byte("independent"), 0600)
	a.beginSegment(id, dir)
	os.WriteFile(filepath.Join(dir, "second.txt"), []byte("own"), 0600)
	changes := js(a.changes(id, nil))
	if strings.Contains(changes, "outside.txt") || !strings.Contains(changes, "old local") || !strings.Contains(changes, "second.txt") {
		t.Fatal(changes)
	}
}
func TestStagedBinaryAndSecret(t *testing.T) {
	a := fixture(t)
	dir := t.TempDir()
	must(exec.Command("git", "-C", dir, "init", "-q").Run())
	for name, data := range map[string][]byte{"large": bytes.Repeat([]byte("A"), 200000), ".env": []byte("fixture secret"), "binary": {0, 1, 2}} {
		must(os.WriteFile(filepath.Join(dir, name), data, 0644))
	}
	must(exec.Command("git", "-C", dir, "add", ".").Run())
	must(exec.Command("git", "-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base").Run())
	base := a.capture(dir)
	must(os.WriteFile(filepath.Join(dir, ".env"), []byte("new secret"), 0644))
	changes := a.diff(base, a.capture(dir))
	if len(changes) != 1 || strings.Contains(js(changes), "secret") {
		t.Fatal(changes)
	}
	must(exec.Command("git", "-C", dir, "add", ".").Run())
	must(os.WriteFile(filepath.Join(dir, ".env"), []byte("fixture secret"), 0644))
	if len(a.diff(base, a.capture(dir))) != 0 {
		t.Fatal("index-only change counted as task edit")
	}
}
func TestHistoryPrivacy(t *testing.T) {
	a := fixture(t)
	dir, p, _ := projectTask(t, a)
	for _, r := range a.accounts() {
		a.exec("UPDATE accounts SET profile=? WHERE id=?", t.TempDir(), r["id"])
	}
	root := a.profile(a.account("codex-a"))
	area := filepath.Join(root, "sessions")
	must(os.MkdirAll(area, 0700))
	f := filepath.Join(area, "test.jsonl")
	lines := []M{{"type": "session_meta", "payload": M{"id": "abc", "cwd": dir}}, {"type": "response_item", "payload": M{"type": "message", "role": "assistant", "content": "public output"}}, {"type": "response_item", "payload": M{"type": "message", "role": "assistant", "channel": "analysis", "content": "private block"}}}
	var b strings.Builder
	for _, v := range lines {
		fmt.Fprintln(&b, js(v))
	}
	must(os.WriteFile(f, []byte(b.String()), 0600))
	found := maps(a.history(M{"type": "history.list", "projectId": p}))
	if len(found) != 1 {
		t.Fatal(found)
	}
	m := M{"type": "history.import", "projectId": p, "keys": []string{str(found[0]["key"])}}
	if a.history(m) != 1 || a.history(m) != 0 {
		t.Fatal("imports not idempotent")
	}
	s := str(a.one("SELECT body FROM imports")["body"])
	if strings.Contains(s, "private") || !strings.Contains(s, "public output") {
		t.Fatal(s)
	}
}
func TestConcurrentCardRefresh(t *testing.T) {
	a := fixture(t)
	fake(t, a, "codex-a")
	var group sync.WaitGroup
	for i := 0; i < 8; i++ {
		group.Add(1)
		go func() { defer group.Done(); a.refresh("codex-a") }()
	}
	group.Wait()
	if a.account("codex-a")["state"] != "ready" {
		t.Fatal("concurrent probe failed")
	}
}

func TestControllerOwnsRecovery(t *testing.T) {
	dir := t.TempDir()
	a := openApp(dir, io.Discard)
	_, _, id := projectTask(t, a)
	a.tx(func(q queries) {
		q.setState(id, "running", "", nil)
		q.claim("fixture-root", id)
		q.exec("INSERT INTO runs(id,taskId,accountId,started) VALUES('old',?,'codex-a',?)", id, now())
		q.event(id, "old", "tool_start", "build", "pending")
	})
	if try(func() { another := openApp(dir, io.Discard); another.close() }) == nil {
		t.Fatal("two controllers opened the same database")
	}
	if a.task(id)["state"] != "running" {
		t.Fatal("live task interrupted")
	}
	a.close()
	a = openApp(dir, io.Discard)
	defer a.close()
	if a.task(id)["state"] != "attention" || a.one("SELECT taskId FROM locks WHERE root='fixture-root'")["taskId"] != id || a.one("SELECT outcome FROM runs WHERE id='old'")["outcome"] != "interrupted" {
		t.Fatal("crash recovery lost task ownership")
	}
	a.dispatch(M{"type": "task.reconcile", "taskId": id, "text": "已确认旧进程退出"})
	if len(a.openTools(id)) != 0 {
		t.Fatal("unresolved receipt")
	}
}
func TestDesktopReturnPreservesChanges(t *testing.T) {
	a := fixture(t)
	dir, p, id := projectTask(t, a)
	a.beginSegment(id, dir)
	a.tx(func(q queries) {
		q.claim(str(q.project(p)["root"]), id)
		q.setState(id, "desktop", "", nil)
		q.exec("INSERT INTO runs(id,taskId,accountId,started,outcome) VALUES('desktop-run',?,'claude',?,'desktop')", id, now())
	})
	must(os.WriteFile(filepath.Join(dir, "result.txt"), []byte("completed"), 0600))
	a.dispatch(M{"type": "task.desktopReturn", "taskId": id, "text": "已验证结果", "complete": true})
	if a.task(id)["state"] != "review" || a.one("SELECT 1 FROM locks WHERE taskId=?", id) != nil || len(maps(a.detail(id)["changes"])) != 1 {
		t.Fatal("desktop return did not freeze the task")
	}
	if try(func() {
		a.dispatch(M{"type": "task.desktopReturn", "taskId": id, "text": "duplicate", "complete": true})
	}) == nil {
		t.Fatal("duplicate return")
	}
}
func TestDifferentGeminiPoolDoesNotBlock(t *testing.T) {
	groups := []any{M{"name": "Gemini Models", "buckets": []any{M{"window": "weekly", "remaining_fraction": 0.4}}}, M{"name": "Claude and GPT models", "buckets": []any{M{"window": "weekly", "remaining_fraction": 0.0}}}}
	r := googleBuckets(M{"status": "SUCCESS", "command": M{"data": M{"groups": groups}}})
	if len(r) != 2 || r[1]["blocksAccount"] == true || num(r[0]["remaining"]) != 40 {
		t.Fatal(r)
	}
}
func TestCustomProfileCannotReuseAccount(t *testing.T) {
	a := fixture(t)
	dir := t.TempDir()
	a.exec("UPDATE accounts SET profile=? WHERE id='gemini-a'", dir)
	if try(func() { a.dispatch(M{"type": "account.profile", "accountId": "gemini-b", "path": dir}) }) == nil {
		t.Fatal("accepted shared login")
	}
}
