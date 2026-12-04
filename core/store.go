package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	_ "modernc.org/sqlite"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

//go:embed schema.sql
var schema string

type M = map[string]any

func obj(v any) M      { m, _ := v.(map[string]any); return m }
func arr(v any) []any  { a, _ := v.([]any); return a }
func str(v any) string { s, _ := v.(string); return s }
func num(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int64:
		return float64(n)
	case int:
		return float64(n)
	}
	return 0
}
func yes(v any) bool { return v == true || num(v) == 1 }
func list(v any) []string {
	out := []string{}
	switch a := v.(type) {
	case []string:
		return a
	case []any:
		for _, x := range a {
			out = append(out, str(x))
		}
	}
	return out
}
func js(v any) string     { b, e := json.Marshal(v); must(e); return string(b) }
func unpack(s string) any { var v any; _ = json.Unmarshal([]byte(s), &v); return v }
func uid() string {
	b := make([]byte, 16)
	_, e := rand.Read(b)
	must(e)
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func now() int64           { return time.Now().UnixMilli() }
func hash(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
func must(e error) {
	if e != nil {
		panic(e)
	}
}
func check(ok bool, msg string) {
	if !ok {
		panic(fmt.Errorf("%s", msg))
	}
}
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n] + "…"
}

var secret = regexp.MustCompile("(?i)\\b(sk-(ant-)?[A-Za-z0-9_-]{15,}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9_]{22,})\\b")
var token = regexp.MustCompile("(?i)((?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token)\\s*[\"']?\\s*[:=]\\s*[\"']?(?:bearer\\s+)?)[^\\s\"',}]{12,}")

func safe(s string) string {
	return token.ReplaceAllString(secret.ReplaceAllString(s, "[已隐藏密钥]"), "$1[已隐藏]")
}
func first(ss ...string) string {
	for _, s := range ss {
		if s != "" {
			return s
		}
	}
	return ""
}
func oneOf(s string, opts ...string) bool {
	for _, o := range opts {
		if s == o {
			return true
		}
	}
	return false
}

type queryer interface {
	Query(string, ...any) (*sql.Rows, error)
	Exec(string, ...any) (sql.Result, error)
}
type queries struct{ queryer }

func (q queries) rows(query string, args ...any) []M {
	r, e := q.Query(query, args...)
	must(e)
	defer r.Close()
	cols, e := r.Columns()
	must(e)
	out := []M{}
	for r.Next() {
		vals := make([]any, len(cols))
		dest := make([]any, len(cols))
		for i := range vals {
			dest[i] = &vals[i]
		}
		must(r.Scan(dest...))
		v := M{}
		for i, c := range cols {
			v[c] = vals[i]
		}
		out = append(out, v)
	}
	must(r.Err())
	return out
}
func (q queries) one(query string, args ...any) M {
	r := q.rows(query, args...)
	if len(r) > 0 {
		return r[0]
	}
	return nil
}
func (q queries) exec(query string, args ...any) { _, e := q.Exec(query, args...); must(e) }
func (q queries) account(id string) M {
	a := q.one("SELECT * FROM accounts WHERE id=? AND removedAt IS NULL", id)
	check(a != nil, "账号不存在")
	return asAccount(a)
}
func asAccount(a M) M {
	a["buckets"] = unpack(str(a["buckets"]))
	a["localProfile"] = yes(a["localProfile"])
	a["quotaStale"] = yes(a["quotaStale"])
	delete(a, "removedAt")
	return a
}
func (q queries) accounts() []M {
	rows := q.rows("SELECT * FROM accounts WHERE removedAt IS NULL ORDER BY rowid")
	for _, a := range rows {
		asAccount(a)
	}
	return rows
}
func (q queries) project(id string) M {
	p := q.one("SELECT * FROM projects WHERE id=?", id)
	check(p != nil, "项目不存在")
	p["route"] = unpack(str(p["route"]))
	return p
}

const taskFields = "id,projectId,title,goal,acceptance,state,reason,wake,created,updated"

func (q queries) task(id string) M {
	t := q.one("SELECT "+taskFields+" FROM tasks WHERE id=?", id)
	check(t != nil, "任务不存在")
	return t
}
func (q queries) event(id string, run any, kind, body, ref string) {
	text := safe(body)
	if kind != "message" {
		text = cut(text, 24000)
	}
	q.exec("INSERT INTO events(taskId,runId,kind,text,ref,at) VALUES(?,?,?,?,?,?)", id, run, kind, text, ref, now())
}
func (q queries) setState(id, state, reason string, wake any) {
	q.exec("UPDATE tasks SET state=?,reason=?,wake=?,updated=? WHERE id=?", state, reason, wake, now(), id)
}
func (q queries) idle(id string) {
	check(q.one("SELECT 1 FROM runs WHERE accountId=? AND ended IS NULL", id) == nil, "此账号正在执行任务，请先暂停任务或回传桌面结果")
}

type App struct {
	queries
	db       *sql.DB
	lease    *os.File
	data     string
	ctx      context.Context
	cancel   context.CancelFunc
	output   io.Writer
	writeMu  sync.Mutex
	workers  sync.WaitGroup
	probes   sync.Map
	scans    sync.Map
	scanSlot chan struct{}
	jobsMu   sync.Mutex
	updating bool
	jobs     map[string]*job
	perms    map[string]*permission
}

func (a *App) tx(f func(queries)) {
	t, e := a.db.Begin()
	must(e)
	defer t.Rollback()
	f(queries{t})
	must(t.Commit())
}
func (a *App) send(m M) {
	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	_ = json.NewEncoder(a.output).Encode(m)
}
func (a *App) changed() { a.send(M{"event": "changed"}) }
func (a *App) background(f func()) {
	a.workers.Add(1)
	go func() {
		defer a.workers.Done()
		defer func() {
			if e := recover(); e != nil && a.ctx.Err() == nil {
				fmt.Fprintln(os.Stderr, cut(safe(fmt.Sprint(e)), 500))
			}
		}()
		f()
	}()
}
func openApp(dir string, out io.Writer) *App {
	must(os.MkdirAll(dir, 0700))
	// Recovery can mark active runs as interrupted, so only one controller may own a database.
	lease, e := os.OpenFile(filepath.Join(dir, "workbench.lock"), os.O_CREATE|os.O_RDWR, 0600)
	must(e)
	if e = lockDatabase(lease); e != nil {
		lease.Close()
		panic(fmt.Errorf("此数据目录已有工作台正在运行 · %w", e))
	}
	initialized := false
	defer func() {
		if !initialized {
			lease.Close()
		}
	}()
	db, e := sql.Open("sqlite", filepath.Join(dir, "workbench.sqlite"))
	must(e)
	db.SetMaxOpenConns(1)
	ctx, cancel := context.WithCancel(context.Background())
	a := &App{queries: queries{db}, db: db, lease: lease, scanSlot: make(chan struct{}, 1), data: dir, ctx: ctx, cancel: cancel, output: out, jobs: map[string]*job{}, perms: map[string]*permission{}}
	a.exec("PRAGMA busy_timeout=6000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
	a.tx(func(q queries) {
		prev := map[string]bool{}
		for _, col := range q.rows("PRAGMA table_info(accounts)") {
			prev[str(col["name"])] = true
		}
		paidTable := q.one("SELECT 1 FROM sqlite_master WHERE name='api_projects'") != nil
		q.exec(schema)
		for _, row := range q.rows("SELECT i.* FROM imports i WHERE NOT EXISTS(SELECT 1 FROM conversations c WHERE c.projectId=i.projectId AND c.sourceKey=i.sourceKey)") {
			id := uid()
			q.exec("INSERT INTO conversations(id,projectId,source,sourceKey,title,created,updated,fingerprint) VALUES(?,?,?,?,?,?,?,'legacy')", id, row["projectId"], row["source"], row["sourceKey"], row["title"], row["at"], row["at"])
			q.exec("INSERT INTO conversation_messages VALUES(?,0,'note',?,?)", id, row["body"], row["at"])
		}
		addColumn := func(table, name, def string) {
			for _, col := range q.rows("PRAGMA table_info(" + table + ")") {
				if col["name"] == name {
					return
				}
			}
			q.exec("ALTER TABLE " + table + " ADD COLUMN " + name + " " + def)
		}
		for n, d := range map[string]string{"connection": "TEXT NOT NULL DEFAULT 'native'", "removedAt": "INTEGER", "localProfile": "INTEGER NOT NULL DEFAULT 0", "desktopOrg": "TEXT NOT NULL DEFAULT ''", "quotaSource": "TEXT NOT NULL DEFAULT ''", "nativeSubject": "TEXT NOT NULL DEFAULT ''", "quotaStale": "INTEGER NOT NULL DEFAULT 1"} {
			addColumn("accounts", n, d)
		}
		addColumn("api_projects", "accountId", "TEXT NOT NULL DEFAULT 'deepseek'")
		addColumn("cooldowns", "blockedAt", "INTEGER NOT NULL DEFAULT 0")
		if !prev["connection"] {
			q.exec("UPDATE accounts SET connection='api' WHERE provider='deepseek' AND (observed IS NOT NULL OR state='ready')")
		}
		if !paidTable {
			q.exec("INSERT INTO api_projects(projectId) SELECT id FROM projects WHERE EXISTS(SELECT 1 FROM json_each(projects.route) WHERE value='deepseek') AND EXISTS(SELECT 1 FROM accounts WHERE id='deepseek' AND connection='api')")
		}
		// An empty list is user data once the account manager has been initialized.
		if !prev["localProfile"] {
			if q.one("SELECT 1 FROM accounts LIMIT 1") == nil {
				for _, s := range [][3]string{{"codex-a", "codex", "Codex A"}, {"codex-b", "codex", "Codex B"}, {"claude", "claude", "Claude"}, {"gemini-a", "gemini", "Gemini A"}, {"gemini-b", "gemini", "Gemini B"}, {"deepseek", "deepseek", "DeepSeek"}} {
					q.exec("INSERT INTO accounts(id,provider,label) VALUES(?,?,?)", s[0], s[1], s[2])
				}
			}
			q.exec("UPDATE accounts SET localProfile=1 WHERE id IN ('codex-a','claude','deepseek') OR id=(SELECT id FROM accounts WHERE provider='gemini' ORDER BY (state='ready') DESC, observed DESC,rowid LIMIT 1)")
			q.exec("UPDATE accounts SET quotaSource='claude-code' WHERE provider='claude' AND observed IS NOT NULL")
		}
		for _, t := range q.rows("SELECT id FROM tasks WHERE state='running'") {
			id := str(t["id"])
			q.setState(id, "attention", "上一次运行中断，请核对旧进程与当前改动", nil)
			q.event(id, nil, "system", "重新打开工作台，保留未确认操作", "")
		}
		q.exec("UPDATE runs SET ended=?,outcome='interrupted' WHERE ended IS NULL AND outcome='running'", now())
		q.exec("DELETE FROM locks WHERE taskId IN (SELECT id FROM tasks WHERE state IN ('done','review','paused','draft','waiting'))")
	})
	initialized = true
	return a
}
func (a *App) close() { a.cancel(); a.workers.Wait(); a.db.Close(); a.lease.Close() }
func (q queries) label(s, id string) string {
	s = strings.TrimSpace(s)
	check(s != "" && utf8.RuneCountInString(s) <= 64, "账号名称需要 1 至 64 个字符")
	check(q.one("SELECT 1 FROM accounts WHERE label=? COLLATE NOCASE AND id<>? AND removedAt IS NULL", s, id) == nil, "已有同名账号")
	return s
}
func (q queries) route(id string, route []string) {
	q.project(id)
	check(len(route) > 0, "请至少启用一家服务")
	seen := map[string]bool{}
	paid := ""
	for i, k := range route {
		a := q.account(k)
		p := str(a["provider"])
		check(!seen[p], "每家服务请选择一个身份")
		seen[p] = true
		if a["connection"] == "api" {
			check(i == len(route)-1, "按量计费的 API 应排在订阅之后")
			paid = k
		}
	}
	q.exec("UPDATE projects SET route=? WHERE id=?", js(route), id)
	q.exec("DELETE FROM api_projects WHERE projectId=?", id)
	if paid != "" {
		q.exec("INSERT INTO api_projects(projectId,accountId) VALUES(?,?)", id, paid)
	}
}
func (q queries) remove(id string) {
	a := q.account(id)
	q.idle(id)
	for _, p := range q.rows("SELECT id,route FROM projects") {
		var route []string
		for _, v := range list(unpack(str(p["route"]))) {
			if v != id {
				route = append(route, v)
			}
		}
		if route == nil {
			route = []string{}
		}
		q.exec("UPDATE projects SET route=? WHERE id=?", js(route), p["id"])
	}
	q.exec("UPDATE accounts SET removedAt=?,state='unknown',identity='',profile='',executable='',detail='',buckets='[]',observed=NULL,desktopOrg='',nativeSubject='',quotaSource='' WHERE id=?", now(), id)
	q.exec("DELETE FROM api_projects WHERE accountId=?", id)
	if a["provider"] == "deepseek" {
		q.exec("INSERT OR IGNORE INTO pending_key_removal VALUES(?)", id)
	}
}
