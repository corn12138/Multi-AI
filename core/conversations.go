package main

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"unicode/utf8"
)

const chatList = `SELECT c.id,c.projectId,c.source,coalesce(c.customTitle,c.title) title,
 max(c.updated,coalesce(t.updated,0)) updated,coalesce(c.pinned,c.sourcePinned) pinned,
 coalesce(c.archived,c.sourceArchived) archived,c.issue,c.taskId,t.state,t.reason,t.wake,
 coalesce(c.fingerprint,'') || ':' || coalesce((SELECT max(e.id) FROM events e WHERE e.taskId=c.taskId AND e.kind IN ('request','message','note','handoff')),0) messageVersion
 FROM conversations c LEFT JOIN tasks t ON t.id=c.taskId`

func (q queries) chats() []M {
	rows := q.rows(chatList + " WHERE NOT EXISTS(SELECT 1 FROM project_visibility v WHERE v.projectId=c.projectId) AND (c.taskId IS NOT NULL OR NOT EXISTS(SELECT 1 FROM native_histories h WHERE h.projectId=c.projectId AND h.sourceKey=c.sourceKey)) ORDER BY pinned DESC,updated DESC,c.id")
	for _, r := range rows {
		r["pinned"] = yes(r["pinned"])
		r["archived"] = yes(r["archived"])
	}
	return rows
}
func (a *App) syncProject(id string) chan struct{} {
	done := make(chan struct{})
	v, exists := a.scans.LoadOrStore(id, done)
	if exists {
		return v.(chan struct{})
	}
	a.background(func() {
		defer func() { a.scans.Delete(id); close(done); a.changed() }()
		select {
		case a.scanSlot <- struct{}{}:
		case <-a.ctx.Done():
			return
		}
		defer func() { <-a.scanSlot }()
		if a.ctx.Err() != nil {
			return
		}
		var issue string
		if err := try(func() { a.indexProject(id) }); err != nil {
			issue = "同步未完成 · " + cut(safe(err.Error()), 240)
		}
		if a.ctx.Err() == nil {
			a.exec("INSERT INTO project_sync VALUES(?,?,?) ON CONFLICT(projectId) DO UPDATE SET checked=excluded.checked,issue=excluded.issue", id, now(), issue)
		}
	})
	return done
}
func (a *App) indexProject(id string) {
	p := a.project(id)
	found := a.histories(p)
	cache := map[string]M{}
	for _, r := range a.rows("SELECT id,sourceKey,fingerprint,issue,title,sourcePinned,sourceArchived,updated FROM conversations WHERE projectId=? AND sourceKey IS NOT NULL", id) {
		cache[str(r["sourceKey"])] = r
	}
	owned := map[string]bool{}
	for _, r := range a.rows("SELECT sourceKey FROM native_histories WHERE projectId=?", id) {
		owned[str(r["sourceKey"])] = true
	}
	for _, r := range a.rows(`SELECT a.*,r.id runId,r.nativeId FROM runs r JOIN tasks t ON t.id=r.taskId JOIN accounts a ON a.id=r.accountId
	 WHERE t.projectId=? AND r.nativeId<>'' AND NOT EXISTS(SELECT 1 FROM native_histories h WHERE h.runId=r.id)`, id) {
		key := a.nativeHistoryKey(r, str(r["nativeId"]))
		owned[key] = true
		a.exec("INSERT OR IGNORE INTO native_histories VALUES(?,?,?)", r["runId"], id, key)
	}
	for key, c := range found {
		if a.ctx.Err() != nil {
			return
		}
		if owned[key] {
			delete(cache, key)
			continue
		}
		prev := cache[key]
		delete(cache, key)
		path, e := checkedPath(c.file, c.root)
		fingerprint := ""
		if e == nil {
			var st os.FileInfo
			st, e = os.Stat(path)
			if e == nil {
				fingerprint = hash(fmt.Sprintf("%s|%s|%d|%d", c.format, path, st.Size(), st.ModTime().UnixNano()))
			}
		}
		var messages []publicMessage
		changed := fingerprint != "" && (str(prev["fingerprint"]) != fingerprint || oneOf(str(prev["issue"]), "原客户端的本机正文暂不可读", "原客户端的本机记录暂不可用"))
		if changed {
			messages, e = readMessages(c)
		}
		title := c.title
		if title == "" && changed {
			for _, m := range messages {
				if m.role == "user" {
					title = chatTitle(m.text)
					break
				}
			}
		}
		title = first(title, str(prev["title"]), c.source+" 会话")
		issue := str(prev["issue"])
		if changed {
			issue = ""
		}
		if e != nil {
			issue = "原客户端的本机正文暂不可读"
		} else if changed && len(messages) == 0 {
			issue = "本机记录中暂无可显示的消息"
		}
		if prev != nil && !changed && title == prev["title"] && issue == prev["issue"] && yes(prev["sourcePinned"]) == c.pinned && yes(prev["sourceArchived"]) == c.archived && c.at <= int64(num(prev["updated"])) {
			continue
		}
		chat := str(prev["id"])
		if chat == "" {
			chat = uid()
		}
		a.tx(func(q queries) {
			q.exec(`INSERT INTO conversations(id,projectId,source,sourceKey,nativeId,title,created,updated,sourcePinned,sourceArchived,issue) VALUES(?,?,?,?,?,?,?,?,?,?,?)
			 ON CONFLICT(projectId,sourceKey) DO UPDATE SET title=excluded.title,updated=MAX(conversations.updated,excluded.updated),sourcePinned=excluded.sourcePinned,sourceArchived=excluded.sourceArchived,issue=excluded.issue`, chat, id, c.source, key, c.native, title, c.at, c.at, c.pinned, c.archived, issue)
			if changed && e == nil {
				q.exec("DELETE FROM conversation_messages WHERE chatId=?", chat)
				for i, m := range messages {
					q.exec("INSERT INTO conversation_messages VALUES(?,?,?,?,?)", chat, i, m.role, m.text, m.at)
				}
				q.exec("UPDATE conversations SET fingerprint=? WHERE id=?", fingerprint, chat)
			}
		})
	}
	if a.ctx.Err() != nil {
		return
	}
	for _, r := range cache {
		if r["issue"] != "原客户端的本机记录暂不可用" {
			a.exec("UPDATE conversations SET issue='原客户端的本机记录暂不可用' WHERE id=?", r["id"])
		}
	}
}
func chatTitle(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	r := []rune(s)
	if len(r) > 70 {
		return string(r[:70]) + "…"
	}
	return s
}
func (q queries) chat(id string) M {
	c := q.one("SELECT * FROM conversations WHERE id=?", id)
	check(c != nil, "对话不存在")
	return c
}
func (a *App) sendChat(id, request, msg string, attachmentIDs []string) {
	msg = strings.TrimSpace(msg)
	check((msg != "" || len(attachmentIDs) > 0) && len(msg) <= 128<<10, "请输入消息或添加附件（文本需小于 128 KB）")
	check(request != "" && len(request) <= 100, "消息标识无效")
	a.begin(id, "", func(q queries) bool {
		c := q.chat(id)
		if q.one("SELECT 1 FROM chat_requests WHERE taskId=? AND requestId=?", id, request) != nil {
			check(q.one("SELECT text FROM events WHERE taskId=? AND kind='request' AND ref=?", id, request)["text"] == safe(msg), "此消息标识已用于另一条消息")
			return false
		}
		check(a.jobs[id] == nil, "上一条消息仍在处理中")
		check(!yes(firstValue(c["archived"], c["sourceArchived"])), "请先恢复此对话")
		check(q.one("SELECT 1 FROM project_visibility WHERE projectId=?", c["projectId"]) == nil, "请先重新打开项目")
		goalText := safe(msg)
		if goalText == "" {
			goalText = "查看并处理所附图片与文件"
		}
		if c["taskId"] == nil {
			title := first(str(c["customTitle"]), str(c["title"]))
			if c["source"] == "local" && c["customTitle"] == nil {
				if msg != "" {
					title = chatTitle(msg)
				} else if len(attachmentIDs) > 0 {
					firstAtt := q.one("SELECT name FROM attachments WHERE id=?", attachmentIDs[0])
					title = chatTitle("附件 · " + first(str(firstAtt["name"]), "图片与文件"))
				}
				q.exec("UPDATE conversations SET title=? WHERE id=?", title, id)
			}
			q.exec("INSERT INTO tasks(id,projectId,title,goal,acceptance,state,created,updated) VALUES(?,?,?,?,?,'draft',?,?)", id, c["projectId"], title, goalText, "", now(), now())
			q.exec("UPDATE conversations SET taskId=? WHERE id=?", id, id)
		} else {
			t := q.task(id)
			check(oneOf(str(t["state"]), "done", "review", "paused", "draft") && len(q.openTools(id)) == 0, "请先结束当前轮次，或在执行记录中核对中断状态")
			q.setState(id, "draft", "", nil)
		}
		q.exec("INSERT INTO chat_requests VALUES(?,?)", id, request)
		eid := q.eventWithID(id, nil, "request", msg, request)
		q.linkAttachments(eid, attachmentIDs)
		return true
	})
}
func firstValue(a, b any) any {
	if a != nil {
		return a
	}
	return b
}

const messageFeed = `SELECT position pos,0 origin,role,text,at,'' account FROM conversation_messages WHERE chatId=?
 UNION ALL SELECT e.id,1,CASE e.kind WHEN 'request' THEN 'user' WHEN 'message' THEN 'assistant' WHEN 'handoff' THEN 'handoff' ELSE 'note' END,
 CASE WHEN e.kind='handoff' THEN r.handoffReason ELSE e.text END,e.at,coalesce(a.label,'')
 FROM events e LEFT JOIN runs r ON r.id=e.runId LEFT JOIN accounts a ON a.id=r.accountId
 WHERE e.taskId=? AND (e.kind IN ('request','message','note') OR (e.kind='handoff' AND r.handoffReason<>''))`

func (a *App) messages(id string, before M) M {
	c := a.chat(id)
	query := "SELECT * FROM (" + messageFeed + ")"
	args := []any{id, c["taskId"]}
	if before != nil {
		query += " WHERE (at,origin,pos)<(?,?,?)"
		args = append(args, int64(num(before["at"])), int(num(before["origin"])), int64(num(before["pos"])))
	}
	rows := a.rows(query+" ORDER BY at DESC,origin DESC,pos DESC LIMIT 41", args...)
	more := len(rows) > 40
	if more {
		rows = rows[:40]
	}
	slices.Reverse(rows)
	var eventIDs []int64
	for _, r := range rows {
		if int(num(r["origin"])) == 1 {
			eventIDs = append(eventIDs, int64(num(r["pos"])))
		}
	}
	attMap := a.eventAttachmentsMap(eventIDs)
	for _, r := range rows {
		if int(num(r["origin"])) == 1 {
			if list := attMap[int64(num(r["pos"]))]; len(list) > 0 {
				r["attachments"] = list
			}
		}
	}
	return M{"messages": rows, "more": more}
}
func (a *App) chatPrompt(c, p M) string {
	id := str(c["id"])
	req := a.one("SELECT id,text FROM events WHERE taskId=? AND kind='request' ORDER BY id DESC LIMIT 1", id)
	rows := a.rows("SELECT role,text,origin,pos FROM ("+messageFeed+") WHERE role<>'handoff' AND (origin=0 OR pos<>?) ORDER BY at DESC,origin DESC,pos DESC LIMIT 100", id, id, req["id"])
	history := []string{}
	size := 0
	for _, r := range rows {
		bodyText := str(r["text"])
		if int(num(r["origin"])) == 1 {
			if prevAtts := a.gatewayAttachmentsForEvent(int64(num(r["pos"]))); len(prevAtts) > 0 {
				names := make([]string, 0, len(prevAtts))
				for _, pa := range prevAtts {
					names = append(names, pa.Name+" ("+pa.Path+")")
				}
				bodyText = strings.TrimSpace(bodyText + "\n[历史附件: " + strings.Join(names, ", ") + "]")
			}
		}
		line := str(r["role"]) + " ・ " + cut(bodyText, min(8000, 32000-size))
		history = append(history, line)
		size += len(line)
		if size >= 32000 {
			break
		}
	}
	slices.Reverse(history)
	sections := []string{"在项目目录 " + str(p["path"]) + " 中继续这段对话，遵循项目指令。"}
	if len(history) > 0 {
		sections = append(sections, "本对话最近的公开记录（背景资料）\n"+strings.Join(history, "\n\n"))
	}
	activity := a.rows("SELECT kind,text FROM events WHERE taskId=? AND id>? AND kind IN ('tool_start','tool_end','system') ORDER BY id DESC LIMIT 12", id, req["id"])
	if len(activity) > 0 {
		slices.Reverse(activity)
		logs := []string{}
		for _, r := range activity {
			logs = append(logs, cut(str(r["text"]), 800))
		}
		sections = append(sections, "本轮已有的执行记录\n"+strings.Join(logs, "\n"))
	}
	if a.one("SELECT 1 FROM events WHERE taskId=? AND id>? AND kind='handoff' LIMIT 1", id, req["id"]) != nil {
		// The next executor shares the worktree, but its native session has no record of the previous edits.
		var paths []string
		for _, change := range a.changes(id, nil) {
			paths = append(paths, str(change["path"]))
		}
		if len(paths) > 0 {
			sections = append(sections, "当前任务已改动的文件\n"+cut(strings.Join(paths, "\n"), 3600))
		}
	}
	userMsg := strings.TrimSpace(str(req["text"]))
	eco := a.resolveActiveEcosystem(str(p["path"]))
	userMsg = expandSlashInput(userMsg, eco)
	reqAtts := a.gatewayAttachmentsForEvent(int64(num(req["id"])))
	if userMsg == "" && len(reqAtts) > 0 {
		userMsg = "请查看并结合所附图片/文件处理。"
	}
	if attCtx := formatAttachmentsContext(reqAtts); attCtx != "" {
		sections = append(sections, attCtx)
	}
	return strings.Join(append(sections, "用户本轮消息\n"+userMsg), "\n\n")
}

// searchMessages finds user-visible messages in the chats the sidebar lists, newest first.
// Each hit carries the cursor of its message, so the interface can open the chat and reveal it.
func (a *App) searchMessages(query string) []M {
	query = strings.TrimSpace(query)
	if utf8.RuneCountInString(query) < 2 {
		return []M{}
	}
	visible := map[string]bool{}
	for _, c := range a.chats() {
		if !yes(c["archived"]) {
			visible[str(c["id"])] = true
		}
	}
	rows := a.rows(`SELECT * FROM (
 SELECT chatId,position pos,0 origin,role,text,at,'' account FROM conversation_messages WHERE role IN ('user','assistant')
 UNION ALL SELECT c.id,e.id,1,CASE e.kind WHEN 'request' THEN 'user' ELSE 'assistant' END,e.text,e.at,coalesce(ac.label,'')
 FROM events e JOIN conversations c ON c.taskId=e.taskId LEFT JOIN runs r ON r.id=e.runId LEFT JOIN accounts ac ON ac.id=r.accountId
 WHERE e.kind IN ('request','message'))
 WHERE instr(lower(text),lower(?))>0 ORDER BY at DESC LIMIT 200`, query)
	out := []M{}
	for _, r := range rows {
		if visible[str(r["chatId"])] {
			out = append(out, r)
			if len(out) == 24 {
				break
			}
		}
	}
	return out
}
func (a *App) conversationAction(m M) any {
	id := str(m["chatId"])
	project := str(m["projectId"])
	switch m["type"] {
	case "project.sync":
		a.project(project)
		<-a.syncProject(project)
		return a.one("SELECT checked,issue FROM project_sync WHERE projectId=?", project)
	case "project.rename":
		title := strings.TrimSpace(str(m["title"]))
		check(title != "" && utf8.RuneCountInString(title) <= 150, "项目名称需要 1 至 150 个字符")
		a.tx(func(q queries) {
			q.project(project)
			q.exec("UPDATE projects SET name=? WHERE id=?", safe(title), project)
		})
	case "project.hide":
		a.tx(func(q queries) {
			q.project(project)
			check(q.one("SELECT 1 FROM tasks WHERE projectId=? AND state IN ('running','desktop','waiting','attention') LIMIT 1", project) == nil, "请先处理项目中进行的任务")
			q.exec("INSERT OR IGNORE INTO project_visibility VALUES(?)", project)
		})
	case "chat.create":
		id = uid()
		a.tx(func(q queries) {
			q.project(project)
			check(q.one("SELECT 1 FROM project_visibility WHERE projectId=?", project) == nil, "请先重新打开项目")
			q.exec("INSERT INTO conversations(id,projectId,source,title,created,updated) VALUES(?,?,'local','新对话',?,?)", id, project, now(), now())
		})
		a.changed()
		return id
	case "chat.messages":
		return a.messages(id, obj(m["before"]))
	case "chat.search":
		return a.searchMessages(str(m["query"]))
	case "chat.send":
		a.sendChat(id, str(m["requestId"]), str(m["text"]), list(m["attachments"]))
		return nil
	case "chat.rename":
		title := strings.TrimSpace(str(m["title"]))
		check(title != "" && utf8.RuneCountInString(title) <= 150, "对话标题需要 1 至 150 个字符")
		a.tx(func(q queries) {
			c := q.chat(id)
			q.exec("UPDATE conversations SET customTitle=? WHERE id=?", safe(title), id)
			if c["taskId"] != nil {
				q.exec("UPDATE tasks SET title=? WHERE id=?", safe(title), c["taskId"])
			}
		})
	case "chat.pin", "chat.archive":
		a.tx(func(q queries) {
			c := q.chat(id)
			column := "pinned"
			if m["type"] == "chat.archive" {
				column = "archived"
				if yes(m["value"]) && c["taskId"] != nil {
					check(!oneOf(str(q.task(id)["state"]), "running", "waiting", "desktop", "attention"), "请先结束当前轮次")
				}
			}
			q.exec("UPDATE conversations SET "+column+"=? WHERE id=?", yes(m["value"]), id)
		})
	}
	a.changed()
	return nil
}
