package main

import (
	"database/sql"
	"github.com/klauspost/compress/zstd"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func chatHome(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for k, v := range map[string]string{"HOME": root, "USERPROFILE": root, "APPDATA": filepath.Join(root, "AppData", "Roaming"), "CODEX_HOME": filepath.Join(root, ".codex"), "CLAUDE_CONFIG_DIR": filepath.Join(root, ".claude"), "DSH_HOME": filepath.Join(root, ".dsh")} {
		t.Setenv(k, v)
	}
	return root
}
func saveHistory(t *testing.T, file string, rows ...M) {
	t.Helper()
	must(os.MkdirAll(filepath.Dir(file), 0700))
	lines := []string{}
	for _, r := range rows {
		lines = append(lines, js(r))
	}
	data := []byte(strings.Join(lines, "\n") + "\n")
	if strings.HasSuffix(file, ".zstd") {
		w, e := zstd.NewWriter(nil)
		must(e)
		data = w.EncodeAll(data, nil)
		w.Close()
	}
	must(os.WriteFile(file, data, 0600))
}
func TestProjectChatSources(t *testing.T) {
	a := fixture(t)
	root := home()
	parent := t.TempDir()
	dir := filepath.Join(parent, "a", "same")
	other := filepath.Join(parent, "b", "same")
	must(os.MkdirAll(dir, 0700))
	must(os.MkdirAll(other, 0700))
	codex := filepath.Join(root, ".codex", "sessions")
	header := func(id, cwd string) M { return M{"type": "session_meta", "payload": M{"id": id, "cwd": cwd}} }
	item := func(role, txt string) M {
		return M{"type": "response_item", "payload": M{"type": "message", "role": role, "content": txt}}
	}
	cfile := filepath.Join(codex, "one.jsonl")
	saveHistory(t, cfile, header("one", dir), item("user", "codex visible"), M{"type": "response_item", "payload": M{"type": "message", "role": "assistant", "channel": "analysis", "content": "private sentinel"}}, item("assistant", "public answer"))
	saveHistory(t, filepath.Join(codex, "other.jsonl"), header("wrong", other), item("user", "foreign sentinel"))
	saveHistory(t, filepath.Join(codex, "sub.jsonl"), M{"type": "session_meta", "payload": M{"id": "sub", "cwd": dir, "source": M{"subagent": "worker"}}}, item("user", "foreign sentinel"))
	claude := filepath.Join(root, ".claude", "projects", "scoped", "cc.jsonl")
	saveHistory(t, claude, M{"type": "user", "cwd": dir, "message": M{"role": "user", "content": "claude visible"}}, M{"type": "assistant", "message": M{"role": "assistant", "content": []M{{"type": "thinking", "thinking": "private sentinel"}, {"type": "text", "text": "public answer"}}}}, M{"type": "user", "isMeta": true, "message": M{"role": "user", "content": "private sentinel"}})
	saveHistory(t, filepath.Join(systemConfig(), "Claude", "claude-code-sessions", "org", "profile", "local_cc.json"), M{"cliSessionId": "cc", "cwd": dir, "title": "Desktop title", "lastActivityAt": 12000})
	groot := filepath.Join(root, ".gemini")
	slug := hash(dir)
	gfile := filepath.Join(groot, "tmp", slug, "chats", "session-gg.json")
	saveHistory(t, gfile, M{"sessionId": "gg", "projectHash": slug, "messages": []M{{"type": "user", "content": "gemini visible"}, {"type": "gemini", "content": []M{{"thought": true, "text": "private sentinel"}, {"text": "public answer"}}, "thoughts": []string{"private sentinel"}}}})
	ag := filepath.Join(groot, "antigravity")
	must(os.MkdirAll(ag, 0700))
	db, e := sql.Open("sqlite", filepath.Join(ag, "conversation_summaries.db"))
	must(e)
	_, e = db.Exec("CREATE TABLE conversation_summaries(conversation_id,title,last_modified_time,workspace_uris,parent_conversation_id,nesting_depth)")
	must(e)
	for _, r := range [][]any{{"ag", "Antigravity", "", js([]string{dir}), "", 0}, {"child", "child", "", js([]string{dir}), "ag", 1}, {"other", "other", "", js([]string{other}), "", 0}} {
		_, e = db.Exec("INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)", r...)
		must(e)
	}
	db.Close()
	saveHistory(t, filepath.Join(ag, "brain", "ag", ".system_generated", "logs", "transcript.jsonl"), M{"source": "USER_EXPLICIT", "type": "USER_INPUT", "content": "antigravity visible"}, M{"source": "MODEL", "type": "PLANNER_RESPONSE", "content": "public answer", "thinking": "private sentinel"})
	ds := filepath.Join(root, ".dsh", "sessions", "branch", "thread")
	dheader := M{"type": "session", "id": "ds", "cwd": dir, "delegationDepth": 0}
	saveHistory(t, filepath.Join(ds, "session.jsonl"), dheader, M{"type": "user/message", "data": M{"source": M{"kind": "user"}, "content": "obsolete sentinel"}})
	saveHistory(t, filepath.Join(ds, "session.v2.jsonl.zstd"), dheader, M{"type": "user/message", "surfaceOp": "append", "data": M{"source": M{"kind": "user"}, "content": "harness visible"}}, M{"type": "assistant/message", "data": M{"message": M{"role": "assistant", "content": []M{{"type": "reasoning", "text": "private sentinel"}, {"type": "text", "text": "public answer"}}}}})
	p := str(a.dispatch(M{"type": "project.open", "path": dir}))
	sync := func() { a.dispatch(M{"type": "project.sync", "projectId": p}) }
	sync()
	sync()
	chats := a.chats()
	if len(chats) != 5 {
		t.Fatalf("expected five native conversations, got %d", len(chats))
	}
	var cid string
	for _, c := range chats {
		msgs := a.messages(str(c["id"]), nil)["messages"].([]M)
		if len(msgs) != 2 || msgs[0]["role"] != "user" || msgs[1]["role"] != "assistant" || !strings.Contains(str(msgs[0]["text"]), "visible") || msgs[1]["text"] != "public answer" || strings.Contains(js(msgs), "sentinel") {
			t.Fatalf("unexpected %s messages", c["source"])
		}
		if c["source"] == "claude" && c["title"] != "Desktop title" {
			t.Fatal("Desktop and CLI were not linked")
		}
		if c["source"] == "codex" {
			cid = str(c["id"])
		}
	}
	a.dispatch(M{"type": "chat.rename", "chatId": cid, "title": "My title"})
	a.dispatch(M{"type": "chat.pin", "chatId": cid, "value": true})
	a.dispatch(M{"type": "chat.archive", "chatId": cid, "value": true})
	saveHistory(t, cfile, header("one", dir), item("user", "codex visible"), item("assistant", "new answer"), item("user", "again"))
	sync()
	row := a.chats()[0]
	if row["id"] != cid || row["title"] != "My title" || row["pinned"] != true || row["archived"] != true || len(a.messages(cid, nil)["messages"].([]M)) != 3 {
		t.Fatal("updates duplicated or replaced local settings")
	}
	must(os.WriteFile(cfile, []byte(js(header("one", dir))+"\n{unfinished"), 0600))
	sync()
	if a.chat(cid)["issue"] == "" || len(a.messages(cid, nil)["messages"].([]M)) != 3 {
		t.Fatal("partial rewrite removed cached messages")
	}
	must(os.Remove(cfile))
	sync()
	if a.chat(cid)["issue"] == "" || len(a.messages(cid, nil)["messages"].([]M)) != 3 {
		t.Fatal("missing source removed cached messages")
	}
	a.dispatch(M{"type": "chat.archive", "chatId": cid, "value": false})
	a.dispatch(M{"type": "project.rename", "projectId": p, "title": "Workspace"})
	a.dispatch(M{"type": "project.hide", "projectId": p})
	if len(obj(a.dispatch(M{"type": "state"}))["projects"].([]M)) != 0 || len(a.chats()) != 0 {
		t.Fatal("hidden project is still listed")
	}
	if got := a.dispatch(M{"type": "project.open", "path": dir}); got != p {
		t.Fatal("reopen created another project")
	}
	sync()
	if a.project(p)["name"] != "Workspace" || len(a.chats()) != 5 {
		t.Fatal("reopening lost local project state")
	}
}

func TestChatSendResumeAndScope(t *testing.T) {
	t.Setenv("MULTI_AI_CAPTURE_CHAT", "1")
	a := fixture(t)
	dir, p, _ := projectTask(t, a)
	fake(t, a, "codex-a")
	a.dispatch(M{"type": "project.route", "projectId": p, "route": []string{"codex-a"}})
	create := func() string { return str(a.dispatch(M{"type": "chat.create", "projectId": p})) }
	c := create()
	other := create()
	a.exec("INSERT INTO conversation_messages VALUES(?,0,'user','different thread sentinel',1)", other)
	a.exec("INSERT INTO conversation_messages VALUES(?,0,'user','only this thread',1)", c)
	a.exec("INSERT INTO imports VALUES(?,?,?,?,'manual task sentinel',1)", p, "legacy-test", "legacy", "codex")
	send := func(token, msg string) {
		a.dispatch(M{"type": "chat.send", "chatId": c, "requestId": token, "text": msg})
	}
	send("r1", "first user message")
	send("r1", "first user message")
	waitState(t, a, c, "review")
	prompt, e := os.ReadFile(filepath.Join(dir, "chat-input.txt"))
	must(e)
	if !strings.Contains(string(prompt), "only this thread") || !strings.Contains(string(prompt), "first user message") || strings.Contains(string(prompt), "sentinel") {
		t.Fatal("context leaked or was omitted")
	}
	send("r2", "second user message")
	waitState(t, a, c, "review")
	prompt, e = os.ReadFile(filepath.Join(dir, "chat-input.txt"))
	must(e)
	if string(prompt) != "second user message" {
		t.Fatal("same native session unnecessarily replayed history")
	}
	rows := a.messages(c, nil)["messages"].([]M)
	if len(rows) != 5 || rows[3]["text"] != "second user message" || rows[4]["text"] != "fixture assistant answer" {
		t.Fatalf("missing public turns: %d", len(rows))
	}
	if len(a.rows("SELECT * FROM runs WHERE taskId=?", c)) != 2 {
		t.Fatal("retry generated another run")
	}
	if err := try(func() { send("r2", "wrong retry") }); err == nil {
		t.Fatal("different message silently acknowledged")
	}
	a.exec("INSERT INTO locks VALUES(?,?)", a.project(p)["root"], c)
	err := try(func() {
		a.dispatch(M{"type": "chat.send", "chatId": other, "requestId": "busy", "text": "different thread sentinel"})
	})
	if err == nil || a.chat(other)["taskId"] != nil {
		t.Fatal("failed start left a visible user turn")
	}
}
func TestChatPaginationAndLegacyRestart(t *testing.T) {
	chatHome(t)
	dir := t.TempDir()
	state := t.TempDir()
	a := openApp(state, io.Discard)
	p := str(a.dispatch(M{"type": "project.open", "path": dir}))
	a.exec("INSERT INTO imports VALUES(?,?,?,?,?,?)", p, "saved", "Selected history", "codex", "legacy content", 100)
	a.close()
	a = openApp(state, io.Discard)
	defer a.close()
	id := str(a.chats()[0]["id"])
	if a.messages(id, nil)["messages"].([]M)[0]["text"] != "legacy content" {
		t.Fatal("older saved import was not restored")
	}
	for n := 1; n <= 97; n++ {
		a.exec("INSERT INTO conversation_messages VALUES(?,?,'user','line',100)", id, n)
	}
	seen := map[int]bool{}
	var cursor M
	for {
		page := a.messages(id, cursor)
		rows := page["messages"].([]M)
		for _, r := range rows {
			pos := int(num(r["pos"]))
			if seen[pos] {
				t.Fatal("duplicate page boundary")
			}
			seen[pos] = true
		}
		if page["more"] != true {
			break
		}
		cursor = rows[0]
	}
	if len(seen) != 98 {
		t.Fatal("pagination skipped messages")
	}
}

func TestRunnerHistoryMatchesOnlyItsProfile(t *testing.T) {
	a := fixture(t)
	dir, p, legacy := projectTask(t, a)
	a.dispatch(M{"type": "project.sync", "projectId": p})
	for _, id := range []string{"codex-a", "codex-b"} {
		profile := t.TempDir()
		a.exec("UPDATE accounts SET profile=? WHERE id=?", profile, id)
		saveHistory(t, filepath.Join(profile, "sessions", "same.jsonl"),
			M{"type": "session_meta", "payload": M{"id": "shared-native-id", "cwd": dir, "title": id}},
			M{"type": "response_item", "payload": M{"type": "message", "role": "user", "content": id}})
	}
	a.dispatch(M{"type": "project.sync", "projectId": p})
	if len(a.chats()) != 2 {
		t.Fatal("isolated native histories were merged")
	}
	a.exec("INSERT INTO runs(id,taskId,accountId,started) VALUES('run',?,'codex-a',1)", legacy)
	x := execution{app: a, task: legacy, run: "run", r: a.account("codex-a")}
	x.native("shared-native-id")
	a.dispatch(M{"type": "project.sync", "projectId": p})
	chats := a.chats()
	if len(chats) != 1 || chats[0]["title"] != "codex-b" {
		t.Fatal("runner suppressed another profile's conversation")
	}
	long := strings.Repeat("text", 8000)
	a.event(legacy, "run", "message", long, "")
	if a.one("SELECT text FROM events WHERE kind='message' AND taskId=?", legacy)["text"] != long {
		t.Fatal("assistant reply was truncated")
	}
}
func TestMessageSearch(t *testing.T) {
	a := fixture(t)
	p := str(a.dispatch(M{"type": "project.open", "path": t.TempDir()}))
	shown := str(a.dispatch(M{"type": "chat.create", "projectId": p}))
	archived := str(a.dispatch(M{"type": "chat.create", "projectId": p}))
	a.exec("INSERT INTO conversation_messages VALUES(?,0,'user','Where does splitRows drop blank lines?',10)", shown)
	a.exec("INSERT INTO conversation_messages VALUES(?,1,'assistant','splitRows keeps the original line numbers.',11)", shown)
	a.exec("INSERT INTO conversation_messages VALUES(?,2,'note','splitRows internal note',12)", shown)
	a.exec("INSERT INTO conversation_messages VALUES(?,0,'user','splitRows in an archived chat',13)", archived)
	a.dispatch(M{"type": "chat.archive", "chatId": archived, "value": true})
	hits := a.dispatch(M{"type": "chat.search", "query": "SPLITROWS"}).([]M)
	if len(hits) != 2 || hits[0]["chatId"] != shown || hits[0]["role"] != "assistant" || hits[1]["role"] != "user" {
		t.Fatalf("search should list visible user and assistant messages, newest first: %v", hits)
	}
	if empty := a.dispatch(M{"type": "chat.search", "query": "orchid-zipper-842"}).([]M); len(empty) != 0 {
		t.Fatalf("no match should return an empty list: %v", empty)
	}
}
