package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

func (a *App) dispatch(m M) any {
	kind := str(m["type"])
	id := str(m["accountId"])
	switch kind {
	case "update.prepare":
		a.jobsMu.Lock()
		defer a.jobsMu.Unlock()
		check(len(a.jobs) == 0, "任务正在运行，请在任务结束或暂停后安装更新")
		// The scheduler can wake a waiting task between the readiness check and sidecar shutdown.
		a.updating = true
		return true
	case "state":
		p := a.rows("SELECT p.*,s.checked,s.issue AS syncIssue FROM projects p LEFT JOIN project_sync s ON s.projectId=p.id WHERE NOT EXISTS(SELECT 1 FROM project_visibility v WHERE v.projectId=p.id) ORDER BY p.created DESC,p.rowid DESC")
		for _, r := range p {
			r["route"] = unpack(str(r["route"]))
			_, r["syncing"] = a.scans.Load(str(r["id"]))
		}
		a.jobsMu.Lock()
		ps := []M{}
		for _, v := range a.perms {
			ps = append(ps, v.info)
		}
		a.jobsMu.Unlock()
		return M{"accounts": a.accounts(), "projects": p, "conversations": a.chats(), "tasks": a.rows("SELECT " + taskFields + " FROM tasks WHERE NOT EXISTS(SELECT 1 FROM project_visibility v WHERE v.projectId=tasks.projectId) ORDER BY updated DESC,rowid DESC"), "approvals": ps}
	case "project.open":
		requested, e := filepath.Abs(str(m["path"]))
		must(e)
		dir, root, _ := locate(requested)
		var result string
		a.tx(func(q queries) {
			if prev := q.one("SELECT id FROM projects WHERE path=?", dir); prev != nil {
				result = str(prev["id"])
				q.exec("INSERT OR IGNORE INTO project_locations VALUES(?,?)", result, requested)
				q.exec("DELETE FROM project_visibility WHERE projectId=?", result)
				return
			}
			result = uid()
			route := []string{}
			for _, p := range []string{"codex", "claude", "gemini", "deepseek"} {
				if r := q.one("SELECT id FROM accounts WHERE provider=? AND connection='native' AND removedAt IS NULL ORDER BY (state='ready') DESC,localProfile DESC,rowid LIMIT 1", p); r != nil {
					route = append(route, str(r["id"]))
				}
			}
			q.exec("INSERT INTO projects VALUES(?,?,?,?,?,?)", result, filepath.Base(dir), dir, root, js(route), now())
			q.exec("INSERT OR IGNORE INTO project_locations VALUES(?,?)", result, requested)
		})
		a.syncProject(result)
		a.changed()
		return result
	case "project.sync", "project.hide", "project.rename", "chat.create", "chat.send", "chat.messages", "chat.archive", "chat.pin", "chat.rename":
		return a.conversationAction(m)
	case "project.route":
		a.tx(func(q queries) { q.route(str(m["projectId"]), list(m["route"])) })
	case "history.list", "history.import":
		return a.history(m)
	case "task.create":
		project := str(m["projectId"])
		title, goal, accept := strings.TrimSpace(str(m["title"])), strings.TrimSpace(str(m["goal"])), strings.TrimSpace(str(m["acceptance"]))
		check(title != "" && goal != "" && accept != "", "请填写任务名称、目标和验收条件")
		tid := uid()
		a.tx(func(q queries) {
			q.project(project)
			q.exec("INSERT INTO tasks(id,projectId,title,goal,acceptance,state,created,updated) VALUES(?,?,?,?,?,'draft',?,?)", tid, project, title, goal, accept, now(), now())
			q.event(tid, nil, "request", goal, "")
		})
		a.changed()
		return tid
	case "approval":
		a.answer(str(m["id"]), yes(m["allow"]))
	case "account.add":
		provider, conn := str(m["provider"]), str(m["connection"])
		check(oneOf(provider, "codex", "claude", "gemini", "deepseek") && (conn == "native" || provider == "deepseek" && conn == "api"), "请选择有效的服务和连接方式")
		id = provider + "-" + uid()
		a.tx(func(q queries) {
			label := q.label(str(m["label"]), "")
			local := conn == "native" && q.one("SELECT 1 FROM accounts WHERE provider=? AND connection='native' AND localProfile=1 AND removedAt IS NULL", provider) == nil
			q.exec("INSERT INTO accounts(id,provider,label,connection,localProfile) VALUES(?,?,?,?,?)", id, provider, label, conn, local)
		})
		a.changed()
		a.background(func() { a.refresh(id) })
		return id
	case "account.rename":
		a.tx(func(q queries) {
			q.account(id)
			q.exec("UPDATE accounts SET label=? WHERE id=?", q.label(str(m["label"]), id), id)
		})
	case "account.remove":
		a.tx(func(q queries) { q.remove(id) })
		a.changed()
		a.clearKeys()
		if a.one("SELECT 1 FROM pending_key_removal WHERE accountId=?", id) != nil {
			return "连接已移除，凭据清理将在下次启动时重试"
		}
		return ""
	case "account.refresh":
		r := a.refresh(id)
		a.refreshed(id)
		return r
	case "account.bind":
		v := identity(str(m["identity"]))
		check(emailRE.MatchString(v), "请输入有效的 Google 邮箱")
		a.tx(func(q queries) {
			r := q.account(id)
			q.idle(id)
			check(r["provider"] == "gemini", "仅 Gemini 支持绑定 Google 邮箱")
			check(q.one("SELECT 1 FROM accounts WHERE provider='gemini' AND id<>? AND removedAt IS NULL AND identity=? COLLATE NOCASE", id, v) == nil, "这个身份已绑定其他账号")
			if r["identity"] != v {
				q.exec("UPDATE accounts SET identity=?,state='unknown',buckets='[]',observed=NULL,quotaStale=1,detail='等待核对官方身份' WHERE id=?", v, id)
			}
		})
	case "account.desktopSources":
		return a.sources(id)
	case "account.desktopSource":
		key := str(m["key"])
		var hit bool
		for _, v := range a.sources(id) {
			if v["key"] == key {
				hit = true
				break
			}
		}
		check(hit, "请在本机选择可用的桌面用量记录")
		a.tx(func(q queries) {
			q.idle(id)
			r := q.account(id)
			check(yes(r["localProfile"]) && r["profile"] == "", "请选择本机 Claude 卡片")
			check(q.one("SELECT 1 FROM accounts WHERE id<>? AND removedAt IS NULL AND desktopOrg=?", id, key) == nil, "桌面记录已绑定其他账号")
			if key != r["desktopOrg"] {
				q.exec("UPDATE accounts SET desktopOrg=?,buckets='[]',observed=NULL,quotaSource='',quotaStale=1 WHERE id=?", key, id)
			}
		})
		a.changed()
		return a.refreshAfterEdit(id)
	case "account.mode":
		conn := str(m["connection"])
		a.tx(func(q queries) {
			r := q.account(id)
			q.idle(id)
			check(r["provider"] == "deepseek" && oneOf(conn, "api", "native"), "请选择 DeepSeek 连接方式")
			if r["connection"] == conn {
				return
			}
			local := conn == "native" && q.one("SELECT 1 FROM accounts WHERE provider='deepseek' AND id<>? AND removedAt IS NULL AND localProfile=1 AND connection='native'", id) == nil
			q.exec("UPDATE accounts SET connection=?,localProfile=?,identity='',nativeSubject='',executable='',buckets='[]',observed=NULL,state='unknown',quotaStale=1,quotaSource='' WHERE id=?", conn, local, id)
			q.exec("DELETE FROM api_projects WHERE accountId=?", id)
		})
		a.changed()
		return a.refreshAfterEdit(id)
	case "account.profile", "account.executable":
		path := real(str(m["path"]))
		a.tx(func(q queries) {
			q.idle(id)
			r := q.account(id)
			if kind == "account.executable" {
				check(executableFile(path), "请选择官方可执行文件")
				q.exec("UPDATE accounts SET executable=?,state='unknown',quotaStale=1 WHERE id=?", path, id)
				return
			}
			fi, e := os.Stat(path)
			must(e)
			check(fi.IsDir() && r["connection"] == "native", "请选择官方登录目录")
			for _, other := range q.accounts() {
				if other["id"] == id || other["provider"] != r["provider"] {
					continue
				}
				p := a.profile(other)
				if x, e := filepath.EvalSymlinks(p); e == nil {
					p = x
				}
				same := p == path
				if runtime.GOOS == "windows" {
					same = strings.EqualFold(p, path)
				}
				check(!same, "此登录目录已绑定其他账号")
			}
			q.exec("UPDATE accounts SET profile=?,identity='',nativeSubject='',desktopOrg='',quotaSource='',buckets='[]',observed=NULL,quotaStale=1,state='unknown' WHERE id=?", path, id)
		})
		a.changed()
		return a.refreshAfterEdit(id)
	case "account.login":
		r := a.account(id)
		a.idle(id)
		check(r["connection"] == "native", "请在凭据库中配置 API Key")
		bin := a.binary(r)
		check(bin != "", "请先安装或选择官方执行器")
		must(os.MkdirAll(a.profile(r), 0700))
		args := map[string][]string{"codex": codexArgs(r, "login"), "gemini": {"acp", "--login"}, "claude": {"auth", "login"}, "deepseek": {"web", "--host", "127.0.0.1", "--port", "0"}}[str(r["provider"])]
		must(openTerminal(bin, args, a.profileVars(r)))
		a.watchLogin(id)
		return "已打开官方登录，工作台会自动核对连接。"
	case "account.openDesktop":
		r := a.account(id)
		name := map[string]string{"claude": "Claude", "deepseek": "DeepSeek Harness"}[str(r["provider"])]
		check(name != "" && yes(r["localProfile"]) && r["profile"] == "", "请使用此账号的独立登录入口")
		path := desktop(name)
		check(path != "", "未找到本机客户端")
		must(openExternal(path))
		a.watchLogin(id)
	case "account.key":
		r := a.account(id)
		a.idle(id)
		check(r["provider"] == "deepseek" && r["connection"] == "api", "请选择 DeepSeek API 连接")
		key := strings.TrimSpace(str(m["key"]))
		check(keyRE.MatchString(key), "请输入有效的 API Key")
		_, e := platformKey("save", id, key)
		must(e)
		if a.one("SELECT 1 FROM accounts WHERE id=? AND removedAt IS NULL AND connection='api'", id) == nil {
			_, _ = platformKey("remove", id, "")
			panic(fmt.Errorf("连接已更改"))
		}
		r = a.refreshAfterEdit(id)
		a.refreshed(id)
		return r
	default:
		if strings.HasPrefix(kind, "task.") {
			return a.taskAction(m)
		}
		panic(fmt.Errorf("未知操作"))
	}
	a.changed()
	return nil
}

var keyRE = regexp.MustCompile("^[A-Za-z0-9._-]{8,256}$")

func (a *App) refreshAfterEdit(id string) M {
	if v, ok := a.probes.Load(id); ok {
		select {
		case <-v.(*flight).done:
		case <-a.ctx.Done():
		}
	}
	return a.refresh(id)
}
func (a *App) clearKeys() {
	for _, r := range a.rows("SELECT accountId FROM pending_key_removal") {
		id := str(r["accountId"])
		if _, e := platformKey("remove", id, ""); e == nil {
			a.exec("DELETE FROM pending_key_removal WHERE accountId=?", id)
		}
	}
}
func (a *App) watchLogin(id string) {
	a.background(func() {
		end := time.Now().Add(5 * time.Minute)
		for delay(a.ctx, 4*time.Second) && time.Now().Before(end) {
			if a.one("SELECT 1 FROM accounts WHERE id=? AND removedAt IS NULL", id) == nil {
				return
			}
			r := a.refresh(id)
			if r["state"] == "ready" {
				a.refreshed(id)
				return
			}
			if !delay(a.ctx, 5*time.Second) {
				return
			}
		}
	})
}
func (a *App) monitor() {
	for _, p := range a.rows("SELECT id FROM projects WHERE id NOT IN (SELECT projectId FROM project_visibility)") {
		a.syncProject(str(p["id"]))
	}
	a.background(func() {
		a.clearKeys()
		for a.ctx.Err() == nil {
			items := a.accounts()
			queue := make(chan string, len(items))
			for _, r := range items {
				queue <- str(r["id"])
			}
			close(queue)
			var group sync.WaitGroup
			for i := 0; i < 2; i++ {
				group.Add(1)
				go func() {
					defer group.Done()
					for id := range queue {
						if a.ctx.Err() != nil {
							return
						}
						_ = try(func() { a.refresh(id); a.refreshed(id) })
					}
				}()
			}
			group.Wait()
			if !delay(a.ctx, 5*time.Minute) {
				return
			}
		}
	})
	a.background(func() {
		var stamp int64
		var tick int
		for delay(a.ctx, 4*time.Second) {
			tick++
			if tick%4 == 0 {
				a.tick()
			}
			f, e := os.Stat(filepath.Join(systemConfig(), "Claude", "plan-usage-history.json"))
			if e != nil || f.ModTime().UnixNano() == stamp {
				continue
			}
			previous := stamp
			stamp = f.ModTime().UnixNano()
			if previous != 0 {
				for _, r := range a.accounts() {
					if r["provider"] == "claude" && yes(r["localProfile"]) && r["profile"] == "" {
						a.refresh(str(r["id"]))
					}
				}
			}
		}
	})
}
func main() {
	if len(os.Args) == 3 && os.Args[1] == "--google-status" {
		var s struct{ Email string }
		if json.NewDecoder(io.LimitReader(os.Stdin, 1<<20)).Decode(&s) == nil && emailRE.MatchString(s.Email) {
			_ = os.WriteFile(os.Args[2], []byte(s.Email), 0600)
		}
		fmt.Print("Multi-AI")
		return
	}
	dir := first(os.Getenv("MULTI_AI_DATA"), filepath.Join(systemConfig(), "Multi-AI"))
	app := openApp(dir, os.Stdout)
	if len(os.Args) < 2 || os.Args[1] != "--request-only" {
		app.monitor()
	}
	var requests sync.WaitGroup
	s := bufio.NewScanner(os.Stdin)
	s.Buffer(make([]byte, 8192), 4<<20)
	for s.Scan() {
		var msg M
		if json.Unmarshal(s.Bytes(), &msg) != nil || msg["id"] == nil {
			continue
		}
		requests.Add(1)
		go func(m M) {
			defer requests.Done()
			reply := M{"id": m["id"]}
			if e := try(func() { reply["result"] = app.dispatch(obj(m["action"])) }); e != nil {
				reply["error"] = cut(safe(e.Error()), 1200)
			}
			app.send(reply)
		}(msg)
	}
	app.cancel()
	requests.Wait()
	app.close()
}
