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
	"slices"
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

const accountSelect = `SELECT a.*,c.accountId IS NOT NULL AS cooling,c.untilTime AS cooldownUntil
	FROM accounts a LEFT JOIN cooldowns c ON c.accountId=a.id AND (c.untilTime IS NULL OR c.untilTime>?)
	WHERE a.removedAt IS NULL`

func (q queries) lookupAccount(id string) M {
	r := q.one(accountSelect+" AND a.id=?", now(), id)
	if r != nil {
		asAccount(r)
	}
	return r
}
func (q queries) account(id string) M {
	r := q.lookupAccount(id)
	check(r != nil, "账号不存在")
	return r
}
func asAccount(a M) M {
	a["buckets"] = unpack(str(a["buckets"]))
	models := list(unpack(str(a["modelCatalog"])))
	if models == nil {
		models = []string{}
	}
	a["modelCatalog"] = models
	a["localProfile"] = yes(a["localProfile"])
	a["allowEmptyKey"] = yes(a["allowEmptyKey"])
	a["hasKey"] = yes(a["hasKey"])
	a["cooling"] = yes(a["cooling"])
	a["quotaStale"] = yes(a["quotaStale"])
	delete(a, "removedAt")
	return a
}
func (q queries) accounts() []M {
	rows := q.rows(accountSelect+" ORDER BY a.rowid", now())
	for _, a := range rows {
		asAccount(a)
	}
	return rows
}

const projectSelect = "SELECT p.*,coalesce((SELECT json_group_array(ap.accountId) FROM api_projects ap WHERE ap.projectId=p.id),'[]') AS paidAccountIds"
const projectFrom = " FROM projects p"

func (q queries) project(id string) M {
	p := q.one(projectSelect+projectFrom+" WHERE p.id=?", id)
	check(p != nil, "项目不存在")
	p["route"] = unpack(str(p["route"]))
	p["paidAccountIds"] = list(unpack(str(p["paidAccountIds"])))
	return p
}

const taskFields = "id,projectId,title,goal,acceptance,state,reason,wake,created,updated,retryAccountId"

func (q queries) task(id string) M {
	t := q.one("SELECT "+taskFields+" FROM tasks WHERE id=?", id)
	check(t != nil, "任务不存在")
	return t
}
func (q queries) event(id string, run any, kind, body, ref string) {
	_ = q.eventWithID(id, run, kind, body, ref)
}
func (q queries) eventWithID(id string, run any, kind, body, ref string) int64 {
	text := safe(body)
	if kind != "message" {
		text = cut(text, 24000)
	}
	res, e := q.Exec("INSERT INTO events(taskId,runId,kind,text,ref,at) VALUES(?,?,?,?,?,?)", id, run, kind, text, ref, now())
	must(e)
	eid, _ := res.LastInsertId()
	return eid
}
func (q queries) setState(id, state, reason string, wake any) {
	q.exec("UPDATE tasks SET state=?,reason=?,wake=?,retryAccountId=NULL,updated=? WHERE id=?", state, reason, wake, now(), id)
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
		legacyCooldowns := q.one("SELECT 1 FROM pragma_table_info('cooldowns') WHERE name='taskId'") != nil
		if legacyCooldowns {
			q.exec("ALTER TABLE cooldowns RENAME TO task_cooldowns")
		}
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
		for n, d := range map[string]string{
			"connection": "TEXT NOT NULL DEFAULT 'native'", "removedAt": "INTEGER", "localProfile": "INTEGER NOT NULL DEFAULT 0",
			"desktopOrg": "TEXT NOT NULL DEFAULT ''", "quotaSource": "TEXT NOT NULL DEFAULT ''", "nativeSubject": "TEXT NOT NULL DEFAULT ''",
			"quotaStale": "INTEGER NOT NULL DEFAULT 1", "gatewayMode": "TEXT NOT NULL DEFAULT ''", "presetId": "TEXT NOT NULL DEFAULT ''",
			"baseUrl": "TEXT NOT NULL DEFAULT ''", "wireProtocol": "TEXT NOT NULL DEFAULT ''", "model": "TEXT NOT NULL DEFAULT ''",
			"modelCatalog": "TEXT NOT NULL DEFAULT '[]'", "runtimeMode": "TEXT NOT NULL DEFAULT 'builtin'",
			"allowEmptyKey": "INTEGER NOT NULL DEFAULT 0", "hasKey": "INTEGER NOT NULL DEFAULT 0",
			"customHeaders": "TEXT NOT NULL DEFAULT ''", "checked": "INTEGER",
			"checkResult": "TEXT NOT NULL DEFAULT ''", "checkDetail": "TEXT NOT NULL DEFAULT ''",
		} {
			addColumn("accounts", n, d)
		}
		addColumn("api_projects", "accountId", "TEXT NOT NULL DEFAULT 'deepseek'")
		if q.one("SELECT 1 FROM pragma_table_info('api_projects') WHERE pk=2") == nil {
			q.exec("CREATE TABLE api_projects_multi(projectId TEXT NOT NULL REFERENCES projects(id), accountId TEXT NOT NULL DEFAULT 'deepseek', PRIMARY KEY(projectId, accountId))")
			q.exec("INSERT OR IGNORE INTO api_projects_multi(projectId, accountId) SELECT projectId, accountId FROM api_projects")
			q.exec("DROP TABLE api_projects")
			q.exec("ALTER TABLE api_projects_multi RENAME TO api_projects")
		}
		addColumn("tasks", "retryAccountId", "TEXT REFERENCES accounts(id)")
		addColumn("runs", "sessionScope", "TEXT NOT NULL DEFAULT ''")
		addColumn("runs", "handoffReason", "TEXT NOT NULL DEFAULT ''")
		addColumn("accounts", "keyRevision", "INTEGER NOT NULL DEFAULT 0")
		if !prev["hasKey"] {
			q.exec("UPDATE accounts SET hasKey=1 WHERE connection='api' AND (keyRevision>0 OR observed IS NOT NULL)")
		}
		if legacyCooldowns {
			addColumn("task_cooldowns", "blockedAt", "INTEGER NOT NULL DEFAULT 0")
			// Several tasks may have observed the same account. A window without a reset needs a fresh receipt.
			q.exec(`INSERT INTO cooldowns(accountId,untilTime,blockedAt)
				SELECT c.accountId,CASE WHEN count(c.untilTime)=count(*) THEN max(c.untilTime) END,max(c.blockedAt)
				FROM task_cooldowns c JOIN accounts a ON a.id=c.accountId
				WHERE a.removedAt IS NULL AND (c.untilTime IS NULL OR c.untilTime>?) GROUP BY c.accountId`, now())
			q.exec("DROP TABLE task_cooldowns")
			q.exec(`UPDATE tasks SET retryAccountId=(SELECT accountId FROM runs WHERE taskId=tasks.id ORDER BY started DESC,rowid DESC LIMIT 1)
				WHERE state='waiting' AND wake IS NOT NULL AND reason LIKE '服务暂时繁忙，稍后重试 %'`)
		}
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
	project := q.project(id)
	check(len(route) > 0, "请至少启用一个接手账号")
	seenProvider := map[string]bool{}
	seenAccount := map[string]bool{}
	paid := []string{}
	for _, k := range route {
		check(!seenAccount[k], "同一账号不能重复加入接手顺序")
		seenAccount[k] = true
		a := q.account(k)
		p := str(a["provider"])
		if a["connection"] == "native" {
			check(!seenProvider[p], "每家订阅服务请选择一个身份")
			seenProvider[p] = true
		} else {
			paid = append(paid, k)
		}
	}
	q.exec("UPDATE projects SET route=? WHERE id=?", js(route), id)
	oldPaid := list(project["paidAccountIds"])
	q.exec("DELETE FROM api_projects WHERE projectId=?", id)
	for _, k := range paid {
		q.exec("INSERT INTO api_projects(projectId,accountId) VALUES(?,?)", id, k)
	}
	if !slicesEqualUnordered(oldPaid, paid) || !slices.Equal(list(project["route"]), route) {
		q.routeChanged(id, route)
	}
}
func (q queries) routeChanged(project string, route []string) {
	if len(route) == 0 {
		q.exec("UPDATE tasks SET wake=NULL,retryAccountId=NULL,reason='请选择项目接手账号',updated=? WHERE projectId=? AND state='waiting'", now(), project)
		return
	}
	at := now()
	q.exec(`UPDATE tasks SET wake=?,updated=?,reason='项目接手顺序已更新，等待重新核对',retryAccountId=NULL WHERE projectId=? AND state='waiting'
		AND (retryAccountId IS NULL OR retryAccountId NOT IN (SELECT value FROM json_each(?)))`, at, at, project, js(route))
}
func (q queries) remove(id string) {
	a := q.account(id)
	q.idle(id)
	for _, p := range q.rows("SELECT id,route FROM projects") {
		route := list(unpack(str(p["route"])))
		if !slices.Contains(route, id) {
			continue
		}
		route = slices.DeleteFunc(route, func(v string) bool { return v == id })
		q.exec("UPDATE projects SET route=? WHERE id=?", js(route), p["id"])
		q.routeChanged(str(p["id"]), route)
	}
	q.exec("UPDATE accounts SET removedAt=?,state='unknown',identity='',profile='',executable='',detail='',buckets='[]',observed=NULL,desktopOrg='',nativeSubject='',quotaSource='' WHERE id=?", now(), id)
	q.exec("DELETE FROM api_projects WHERE accountId=?", id)
	q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
	if a["provider"] == "deepseek" || a["provider"] == "gateway" || a["connection"] == "api" {
		q.exec("INSERT OR IGNORE INTO pending_key_removal VALUES(?)", id)
	}
}
