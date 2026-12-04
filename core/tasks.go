package main

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"
)

type job struct {
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
	again  bool
}
type permission struct {
	info   M
	answer chan bool
}

func (a *App) ask(ctx context.Context, task, run, title, body string) bool {
	id := uid()
	p := &permission{M{"id": id, "taskId": task, "title": title, "description": cut(safe(body), 6000)}, make(chan bool, 1)}
	a.event(task, run, "approval", title+"\n"+body, id)
	a.jobsMu.Lock()
	a.perms[id] = p
	a.jobsMu.Unlock()
	a.changed()
	defer func() { a.jobsMu.Lock(); delete(a.perms, id); a.jobsMu.Unlock(); a.changed() }()
	select {
	case v := <-p.answer:
		return v
	case <-ctx.Done():
		return false
	}
}
func (a *App) answer(id string, allow bool) {
	a.jobsMu.Lock()
	p := a.perms[id]
	delete(a.perms, id)
	a.jobsMu.Unlock()
	check(p != nil, "权限请求已结束")
	text := "已拒绝该操作"
	if allow {
		text = "已允许该操作"
	}
	a.event(str(p.info["taskId"]), nil, "system", text, id)
	p.answer <- allow
}
func (q queries) openTools(id string) []M {
	return q.rows("SELECT s.* FROM events s WHERE s.taskId=? AND s.kind='tool_start' AND NOT EXISTS(SELECT 1 FROM events e WHERE e.taskId=s.taskId AND e.runId=s.runId AND e.ref=s.ref AND e.kind='tool_end' AND e.id>s.id) ORDER BY s.id", id)
}
func (q queries) claim(root, id string) {
	row := q.one("SELECT taskId FROM locks WHERE root=?", root)
	check(row == nil || row["taskId"] == id, "该工作目录已有任务占用")
	q.exec("INSERT OR IGNORE INTO locks(root,taskId) VALUES(?,?)", root, id)
}
func (a *App) detail(id string) M {
	t := a.task(id)
	b := obj(unpack(str(a.one("SELECT baseline FROM tasks WHERE id=?", id)["baseline"])))
	var changes []M
	if v := a.one("SELECT changes FROM reviews WHERE taskId=?", id); v != nil && oneOf(str(t["state"]), "review", "done") {
		changes = maps(unpack(str(v["changes"])))
	} else {
		changes = a.changes(id, nil)
	}
	files := sortedKeys(obj(b["files"]))
	return M{"task": t, "changes": changes, "startChanges": files, "baselineCount": len(files), "unresolved": a.openTools(id), "events": a.rows("SELECT * FROM events WHERE taskId=? ORDER BY id", id), "runs": a.rows("SELECT r.*,a.label AS accountLabel FROM runs r JOIN accounts a ON a.id=r.accountId WHERE r.taskId=? ORDER BY r.started,r.rowid", id)}
}
func (a *App) checkpoint(t, p M) string {
	id := str(t["id"])
	if c := a.one("SELECT id FROM conversations WHERE taskId=?", id); c != nil {
		return a.chatPrompt(c, p)
	}
	b := obj(unpack(str(a.one("SELECT baseline FROM tasks WHERE id=?", id)["baseline"])))
	sections := []string{"在选定工作目录中继续同一开发任务，遵循项目指令。", "工作目录 " + str(p["path"]), "任务 " + str(t["title"]), "目标\n" + str(t["goal"]), "验收条件\n" + str(t["acceptance"])}
	add := func(label string, items []string, limit int) {
		sections = append(sections, label+"\n"+first(cut(strings.Join(items, "\n"), limit), "暂无"))
	}
	notes, tools, history, diffs := []string{}, []string{}, []string{}, []string{}
	for _, e := range a.rows("SELECT kind,text FROM events WHERE taskId=? ORDER BY id", id) {
		v := str(e["text"])
		switch e["kind"] {
		case "note", "review":
			notes = append(notes, v)
		case "system":
			if strings.HasPrefix(v, "暂停期间") {
				notes = append(notes, v)
			}
		case "tool_start", "tool_end", "message":
			tools = append(tools, str(e["kind"])+" · "+cut(v, 750))
		}
	}
	for _, h := range a.rows("SELECT title,body FROM imports WHERE projectId=? ORDER BY at", p["id"]) {
		history = append(history, str(h["title"])+"\n"+cut(str(h["body"]), 2500))
	}
	for _, f := range a.changes(id, nil) {
		diffs = append(diffs, str(f["path"])+"\n"+str(f["patch"]))
	}
	add("用户补充与验收反馈", notes[max(0, len(notes)-12):], 6000)
	add("任务开始前已有改动", sortedKeys(obj(b["files"])), 3600)
	add("本任务当前改动", diffs, 11500)
	add("最近公开工作记录与验证结果", tools[max(0, len(tools)-18):], 11000)
	add("用户选择的历史资料（仅供查证）", history, 6500)
	return safe(strings.Join(append(sections, "请按需核对相关文件，结束时列明已完成事项、测试和待确认事项。"), "\n\n"))
}
func (a *App) start(id, manual string) { a.begin(id, manual, nil) }
func (a *App) begin(id, manual string, prepare func(queries) bool) {
	a.jobsMu.Lock()
	defer a.jobsMu.Unlock()
	if a.jobs[id] != nil && prepare == nil {
		return
	}
	check(a.ctx.Err() == nil, "工作台正在退出")
	check(!a.updating, "工作台正在安装更新，请在重启后继续")
	var t, p M
	a.tx(func(q queries) {
		if prepare != nil && !prepare(q) {
			return
		}
		t = q.task(id)
		p = q.project(str(t["projectId"]))
		check(!oneOf(str(t["state"]), "done", "review", "desktop"), "请先处理桌面回传或验收")
		check(t["state"] != "attention" || len(q.openTools(id)) == 0 && !strings.Contains(str(t["reason"]), "核对"), "请先核对中断状态并记录结果")
		if manual == "" {
			check(len(list(p["route"])) > 0, "请先选择项目接手账号")
		} else {
			check(desktopReady(q.account(manual)), "请选择当前已核对的 Claude Desktop 账号")
		}
		q.claim(str(p["root"]), id)
		q.setState(id, "running", "正在准备交接上下文", nil)
	})
	if t == nil {
		return
	}
	ctx, cancel := context.WithCancel(a.ctx)
	j := &job{ctx: ctx, cancel: cancel, done: make(chan struct{})}
	a.jobs[id] = j
	a.changed()
	a.background(func() {
		e := try(func() {
			a.beginSegment(id, str(p["path"]))
			if manual != "" {
				a.desktopRun(t, p, manual)
				return
			}
			a.drive(j, t, p)
		})
		if e != nil {
			a.setState(id, "attention", "请核对运行状态 · "+cut(safe(e.Error()), 1000), nil)
		}
		state := str(a.task(id)["state"])
		if !oneOf(state, "desktop", "running") {
			if err := try(func() { a.freeze(id) }); err != nil {
				a.setState(id, "attention", "请核对工作目录 · "+safe(err.Error()), nil)
				state = "attention"
			}
		}
		if !oneOf(state, "attention", "desktop") {
			a.exec("DELETE FROM locks WHERE taskId=?", id)
		}
		a.jobsMu.Lock()
		again := j.again && state == "paused" && a.ctx.Err() == nil
		delete(a.jobs, id)
		close(j.done)
		a.jobsMu.Unlock()
		cancel()
		a.changed()
		if state == "review" || state == "attention" {
			a.send(M{"event": "notification", "body": str(t["title"]) + " · " + str(a.task(id)["reason"])})
		}
		if again {
			a.start(id, "")
		}
	})
}
func (a *App) drive(j *job, t, p M) {
	id := str(t["id"])
	reasons := []string{}
	var earliest int64
	for _, acct := range list(p["route"]) {
		if j.ctx.Err() != nil {
			break
		}
		if a.one("SELECT 1 FROM accounts WHERE id=? AND removedAt IS NULL", acct) == nil {
			continue
		}
		original := a.account(acct)
		if original["connection"] == "api" && a.one("SELECT 1 FROM api_projects WHERE projectId=? AND accountId=?", p["id"], acct) == nil {
			reasons = append(reasons, "项目尚未启用此付费 API")
			continue
		}
		c := a.one("SELECT * FROM cooldowns WHERE taskId=? AND provider=?", id, original["provider"])
		if c != nil && (c["untilTime"] == nil || int64(num(c["untilTime"])) > now()) {
			at := int64(num(c["untilTime"]))
			if at > 0 && (earliest == 0 || at < earliest) {
				earliest = at
			}
			reasons = append(reasons, str(original["label"])+" 额度冷却中")
			continue
		}
		r := a.refresh(acct)
		if j.ctx.Err() != nil {
			break
		}
		if r["state"] == "desktop" && desktopReady(r) {
			a.desktopRun(t, p, acct)
			return
		}
		if r["state"] != "ready" && !(r["state"] == "local" && r["provider"] == "deepseek" && yes(r["localProfile"]) && r["nativeSubject"] == "") {
			reasons = append(reasons, str(r["label"])+" · "+str(r["detail"]))
			continue
		}
		var reset any
		blocked := false
		for _, b := range maps(r["buckets"]) {
			if b["blocksAccount"] == true && (b["reset"] == nil || int64(num(b["reset"])) > now()) {
				blocked = true
				if num(b["reset"]) > num(reset) {
					reset = b["reset"]
				}
			}
		}
		cool := func() {
			a.exec("INSERT OR REPLACE INTO cooldowns(taskId,provider,accountId,untilTime,blockedAt) VALUES(?,?,?,?,?)", id, r["provider"], acct, reset, now())
			if n := int64(num(reset)); n > 0 && (earliest == 0 || n < earliest) {
				earliest = n
			}
		}
		if blocked && !yes(r["quotaStale"]) && now()-int64(num(r["observed"])) < 120000 {
			cool()
			reasons = append(reasons, str(r["label"])+" 可用额度已耗尽")
			continue
		}
		prompt := a.checkpoint(t, p)
		run := uid()
		resume := str(a.one("SELECT nativeId FROM runs WHERE taskId=? AND accountId=? AND nativeId<>'' ORDER BY started DESC,rowid DESC LIMIT 1", id, acct)["nativeId"])
		a.tx(func(q queries) {
			cur := q.account(acct)
			check(settingsKey(cur) == settingsKey(r), "账号身份已更改，请核对后继续")
			if cur["connection"] == "api" {
				check(q.one("SELECT 1 FROM api_projects WHERE projectId=? AND accountId=?", p["id"], acct) != nil, "项目尚未启用此 API")
			}
			q.exec("DELETE FROM cooldowns WHERE taskId=? AND provider=?", id, r["provider"])
			q.exec("INSERT INTO runs(id,taskId,accountId,started) VALUES(?,?,?,?)", run, id, acct, now())
			q.exec(`INSERT INTO chat_run_context(runId,requestEvent,fingerprint)
			 SELECT ?, (SELECT max(id) FROM events WHERE taskId=? AND kind='request'), coalesce(fingerprint,'') FROM conversations WHERE taskId=?`, run, id, id)
			q.event(id, run, "handoff", "交给 "+str(r["label"])+"\n"+prompt, "")
			q.setState(id, "running", str(r["label"])+" 正在执行", nil)
		})
		a.changed()
		result, msg := (execution{a, j.ctx, id, run, str(p["path"]), prompt, resume, r}).execute()
		a.tx(func(q queries) {
			q.exec("UPDATE runs SET ended=?,outcome=? WHERE id=?", now(), result, run)
			q.event(id, run, "system", msg, "")
		})
		if result == "quota" {
			cool()
		}
		if len(a.openTools(id)) > 0 {
			a.setState(id, "attention", "工具操作缺少结束结果，请核对后继续", nil)
			return
		}
		switch result {
		case "paused":
			a.setState(id, "paused", "任务进度已保存", nil)
			return
		case "auth", "quota":
			reasons = append(reasons, str(r["label"])+" · "+msg)
			continue
		case "success":
			changes := a.changes(id, nil)
			a.tx(func(q queries) {
				q.exec("INSERT OR REPLACE INTO reviews VALUES(?,?)", id, js(changes))
				q.setState(id, "review", "等待查看改动和验证结果", nil)
			})
			return
		case "retry":
			recent := a.rows("SELECT outcome FROM runs WHERE taskId=? AND accountId=? ORDER BY started DESC,rowid DESC LIMIT 3", id, acct)
			all := len(recent) == 3
			for _, v := range recent {
				all = all && v["outcome"] == "retry"
			}
			if !all {
				a.setState(id, "waiting", "服务暂时繁忙，稍后重试 "+str(r["label"]), now()+30000)
				return
			}
		}
		a.setState(id, "attention", msg, nil)
		return
	}
	if j.ctx.Err() != nil {
		a.setState(id, "paused", "任务进度已保存", nil)
		return
	}
	var wake any
	if earliest > 0 {
		wake = earliest
	}
	a.setState(id, "waiting", first(strings.Join(reasons, "\n"), "请核对账号连接与额度"), wake)
}
func (a *App) desktopRun(t, p M, acct string) {
	id := str(t["id"])
	prompt := a.checkpoint(t, p)
	run := uid()
	a.tx(func(q queries) {
		check(desktopReady(q.account(acct)), "桌面登录归属尚待核对")
		q.exec("INSERT INTO runs(id,taskId,accountId,started,outcome) VALUES(?,?,?,?,'desktop')", run, id, acct, now())
		q.setState(id, "desktop", "请在 Claude Desktop 确认项目并发送任务，结束后回传结果", nil)
		q.event(id, run, "handoff", "交给 Claude Desktop\n"+prompt, "")
	})
	a.changed()
	v := url.Values{"folder": {str(p["path"])}, "q": {cut(prompt, 13500)}}
	if e := openExternal("claude://code/new?" + v.Encode()); e != nil {
		a.event(id, run, "system", "打开 Claude Desktop 失败，请核对桌面状态", "")
	}
}
func (a *App) pause(id string) {
	a.jobsMu.Lock()
	j := a.jobs[id]
	if j != nil {
		j.again = false
		j.cancel()
	}
	a.jobsMu.Unlock()
	if j != nil {
		<-j.done
		return
	}
	a.tx(func(q queries) {
		if oneOf(str(q.task(id)["state"]), "paused", "draft", "waiting") {
			q.setState(id, "paused", "已手动暂停", nil)
			q.exec("DELETE FROM locks WHERE taskId=?", id)
		}
	})
}
func (a *App) taskAction(m M) any {
	id := str(m["taskId"])
	s := strings.TrimSpace(str(m["text"]))
	switch m["type"] {
	case "task.detail":
		return a.detail(id)
	case "task.start":
		a.start(id, "")
	case "task.pause":
		a.pause(id)
	case "task.desktop":
		acct := str(m["accountId"])
		if acct == "" {
			for _, r := range a.accounts() {
				if desktopReady(r) {
					acct = str(r["id"])
					break
				}
			}
		}
		check(acct != "" && desktop("Claude") != "", "本机未找到已核对的 Claude Desktop 账号")
		a.start(id, acct)
	case "task.note":
		check(s != "", "请填写补充内容")
		a.tx(func(q queries) {
			check(q.task(id)["state"] != "done", "请通过返工重新打开")
			q.event(id, nil, "note", s, "")
		})
		a.jobsMu.Lock()
		if j := a.jobs[id]; j != nil {
			j.again = true
			j.cancel()
		}
		a.jobsMu.Unlock()
	case "task.accept":
		a.tx(func(q queries) {
			check(q.task(id)["state"] == "review", "任务尚未进入验收")
			q.event(id, nil, "review", "用户接受本次交付", "")
			q.setState(id, "done", "已由用户验收", nil)
			q.exec("DELETE FROM locks WHERE taskId=?", id)
		})
	case "task.revise":
		a.tx(func(q queries) {
			check(s != "" && oneOf(str(q.task(id)["state"]), "done", "review"), "请在验收页填写返工要求")
			q.event(id, nil, "review", "返工要求 · "+s, "")
			q.setState(id, "paused", "已记录返工要求", nil)
		})
		a.start(id, "")
	case "task.reconcile":
		a.tx(func(q queries) {
			check(s != "" && q.task(id)["state"] == "attention", "请填写实际核对结果")
			r := q.one("SELECT pid,outcome FROM runs WHERE taskId=? ORDER BY started DESC,rowid DESC LIMIT 1", id)
			if pid := int(num(r["pid"])); r["outcome"] == "interrupted" && pid > 0 {
				check(!pidAlive(pid), "旧执行器仍在运行，请先核对并结束旧进程")
			}
			for _, v := range q.openTools(id) {
				q.event(id, v["runId"], "tool_end", "用户核对 · "+s, str(v["ref"]))
			}
			q.event(id, nil, "note", s, "")
			q.setState(id, "paused", "已记录核对结果", nil)
			q.exec("DELETE FROM locks WHERE taskId=?", id)
		})
	case "task.desktopReturn":
		check(s != "" && a.task(id)["state"] == "desktop", "请填写桌面执行结果")
		a.freeze(id)
		delta := a.changes(id, nil)
		a.tx(func(q queries) {
			check(q.task(id)["state"] == "desktop", "桌面结果已处理")
			complete := yes(m["complete"])
			outcome, state := "paused", "paused"
			if complete {
				state = "review"
				outcome = "success"
				q.exec("INSERT OR REPLACE INTO reviews VALUES(?,?)", id, js(delta))
			}
			q.exec("UPDATE runs SET ended=?,outcome=? WHERE taskId=? AND outcome='desktop' AND ended IS NULL", now(), outcome, id)
			q.event(id, nil, "note", s, "")
			q.setState(id, state, "桌面结果已回传", nil)
			q.exec("DELETE FROM locks WHERE taskId=?", id)
		})
	default:
		panic(fmt.Errorf("未知任务操作"))
	}
	a.changed()
	return nil
}
func (a *App) tick() {
	for _, r := range a.rows("SELECT id FROM tasks WHERE state='waiting' AND wake IS NOT NULL AND wake<=?", now()) {
		_ = try(func() { a.start(str(r["id"]), "") })
	}
}
func (a *App) refreshed(id string) {
	a.tx(func(q queries) {
		r := q.account(id)
		if r["state"] != "ready" || yes(r["quotaStale"]) {
			return
		}
		for _, v := range maps(r["buckets"]) {
			if yes(v["blocksAccount"]) {
				return
			}
		}
		q.exec("DELETE FROM cooldowns WHERE accountId=? AND untilTime IS NULL AND blockedAt<?", id, r["observed"])
		q.exec("UPDATE tasks SET wake=? WHERE state='waiting' AND wake IS NULL AND EXISTS (SELECT 1 FROM projects,json_each(projects.route) WHERE projects.id=tasks.projectId AND json_each.value=?) AND NOT EXISTS(SELECT 1 FROM cooldowns WHERE taskId=tasks.id AND accountId=?)", now(), id, id)
	})
}
func delay(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return true
	case <-ctx.Done():
		return false
	}
}
