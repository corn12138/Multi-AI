package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type execution struct {
	app                            *App
	ctx                            context.Context
	task, run, dir, prompt, resume string
	r                              M
}

func (x execution) event(kind, text, ref string) {
	x.app.event(x.task, x.run, kind, text, ref)
	x.app.changed()
}
func (x execution) native(id string) {
	check(id != "", "官方客户端未返回会话 ID")
	sourceKey := x.app.nativeHistoryKey(x.r, id)
	x.app.tx(func(q queries) {
		q.exec("UPDATE runs SET nativeId=? WHERE id=? AND nativeId<>?", id, x.run, id)
		q.exec("INSERT INTO native_histories(runId,projectId,sourceKey) SELECT ?,projectId,? FROM tasks WHERE id=? ON CONFLICT(runId) DO UPDATE SET sourceKey=excluded.sourceKey WHERE sourceKey<>excluded.sourceKey", x.run, sourceKey, x.task)
	})
}
func (x execution) input(resumed string) string {
	if resumed == "" || resumed != x.resume {
		return x.prompt
	}
	// Only a consecutive completed turn in the same native session already has this context.
	last := x.app.one(`SELECT r.nativeId,r.accountId,r.outcome,old.fingerprint oldRevision,cur.fingerprint revision,
	  old.requestEvent oldRequest,cur.requestEvent request, e.text
	  FROM runs r LEFT JOIN chat_run_context old ON old.runId=r.id JOIN chat_run_context cur ON cur.runId=?
	  JOIN events e ON e.id=cur.requestEvent WHERE r.taskId=? AND r.rowid<(SELECT rowid FROM runs WHERE id=?)
	  ORDER BY r.rowid DESC LIMIT 1`, x.run, x.task, x.run)
	if last == nil || last["nativeId"] != resumed || last["accountId"] != x.r["id"] || last["outcome"] != "success" || last["oldRevision"] != last["revision"] || num(last["oldRequest"]) >= num(last["request"]) {
		return x.prompt
	}
	if x.app.one("SELECT 1 FROM events WHERE taskId=? AND kind IN ('note','review','request') AND id>? AND id<? LIMIT 1", x.task, last["oldRequest"], last["request"]) != nil {
		return x.prompt
	}
	return str(last["text"])
}
func (x execution) approve(title, description string) bool {
	return x.app.ask(x.ctx, x.task, x.run, title, description)
}
func (x execution) start(bin string, args, env []string) *wire {
	w := openWire(x.ctx, bin, args, env, x.dir)
	x.app.exec("UPDATE runs SET pid=? WHERE id=?", w.cmd.Process.Pid, x.run)
	return w
}

var hardQuota = regexp.MustCompile("(?i)usageLimitExceeded|insufficient_quota|quota_exhausted|insufficient_balance|quota exceeded for.{0,40}(day|week)|weekly (usage )?limit reached|usage limit (has been )?reached|terminal_quota_error")
var authFailure = regexp.MustCompile("(?i)unauthori[sz]ed|authentication.required|authentication_failed|invalid.api.key|not.logged.in|login.required|\\b401\\b|身份不符")
var temporary = regexp.MustCompile("(?i)rate.?limit|overload|ECONNRESET|ETIMEDOUT|network|temporar|HTTP 50[234]|\\b429\\b")

func classify(s string) string {
	switch {
	case hardQuota.MatchString(s):
		return "quota"
	case authFailure.MatchString(s):
		return "auth"
	case temporary.MatchString(s):
		return "retry"
	default:
		return "error"
	}
}
func (x execution) execute() (kind, msg string) {
	e := try(func() {
		bin := x.app.binary(x.r)
		check(bin != "", "官方执行器不可用")
		switch {
		case x.r["provider"] == "codex" || x.r["connection"] == "api":
			x.codex(bin)
		case x.r["provider"] == "claude":
			x.claude(bin)
		default:
			x.acp(bin)
		}
	})
	if x.ctx.Err() != nil {
		return "paused", "运行已中断"
	}
	if e != nil {
		s := cut(safe(e.Error()), 2000)
		return classify(s), s
	}
	return "success", "执行结束，等待核对改动与验收条件"
}
func (x execution) codex(bin string) {
	args := codexArgs(x.r, "app-server", "--stdio")
	env := x.app.env(x.r)
	model := "deepseek-v4-pro"
	if x.r["connection"] == "api" {
		key, e := platformKey("read", str(x.r["id"]), "")
		must(e)
		check(key != "", "login required")
		env = append(env, "DEEPSEEK_API_KEY="+key)
		dir := x.app.profile(x.r)
		must(os.MkdirAll(dir, 0700))
		file := filepath.Join(dir, "workbench-models.json")
		tmp, e := os.CreateTemp(dir, ".models-")
		must(e)
		defer os.Remove(tmp.Name())
		_, e = tmp.Write(modelCatalog)
		must(e)
		must(tmp.Close())
		must(os.Rename(tmp.Name(), file))
		args = append(args, "-c", "model_provider=\"deepseek\"", "-c", "model="+js(model), "-c", "model_catalog_json="+js(file), "-c", "model_providers.deepseek={name=\"DeepSeek\",base_url=\"https://api.deepseek.com\",env_key=\"DEEPSEEK_API_KEY\",wire_api=\"responses\",requires_openai_auth=false}")
	}
	w := x.start(bin, args, env)
	defer w.stop()
	w.codex()
	if x.r["provider"] == "codex" {
		acct := obj(w.rpc("account/read", M{"refreshToken": false}, 15*time.Second)["account"])
		check(acct["type"] == "chatgpt" && identity(first(str(acct["email"]), str(acct["accountId"]))) == identity(str(x.r["identity"])), "运行时登录身份不符")
		model = ""
		for _, v := range arr(w.rpc("model/list", M{"includeHidden": false}, 15*time.Second)["data"]) {
			m := obj(v)
			if yes(m["hidden"]) || str(m["model"]) == "" {
				continue
			}
			if model == "" || yes(m["isDefault"]) {
				model = str(m["model"])
			}
			if yes(m["isDefault"]) {
				break
			}
		}
		check(model != "", "订阅没有返回可用模型")
	}
	x.event("system", "使用模型 "+model, "")
	params := M{"cwd": x.dir, "model": model, "sandbox": "workspace-write", "approvalPolicy": "on-request"}
	var th M
	if x.resume != "" {
		params["threadId"] = x.resume
		e := try(func() { th = w.rpc("thread/resume", params, 20*time.Second) })
		if e != nil && !missingSession(e.Error()) {
			panic(e)
		}
		delete(params, "threadId")
	}
	resumed := ""
	if th != nil {
		resumed = str(obj(th["thread"])["id"])
	}
	if th == nil {
		th = w.rpc("thread/start", params, 20*time.Second)
	}
	thread := str(obj(th["thread"])["id"])
	x.native(thread)
	w.ask = func(m string, p M) M {
		switch m {
		case "item/commandExecution/requestApproval", "item/fileChange/requestApproval":
			decision := "decline"
			if x.approve("执行器请求授权", first(str(p["command"]), str(p["reason"]), js(p))) {
				decision = "accept"
			}
			return M{"decision": decision}
		case "item/permissions/requestApproval":
			permissions := M{}
			if x.approve("扩展本轮权限", js(p["permissions"])) {
				permissions = obj(p["permissions"])
			}
			return M{"permissions": permissions, "scope": "turn"}
		}
		return nil
	}
	var finished M
	w.on = func(m M) {
		p := obj(m["params"])
		if id := str(p["threadId"]); id != "" && id != thread {
			return
		}
		method := str(m["method"])
		item := obj(p["item"])
		switch method {
		case "turn/completed":
			finished = obj(p["turn"])
		case "account/rateLimits/updated":
			if x.r["provider"] == "codex" {
				if b := codexBuckets(p); len(b) > 0 {
					x.app.exec("UPDATE accounts SET buckets=?,observed=?,quotaStale=0 WHERE id=? AND identity=?", js(b), now(), x.r["id"], x.r["identity"])
					x.app.changed()
				}
			}
		case "item/started", "item/completed":
			kind := str(item["type"])
			if kind == "agentMessage" && method == "item/completed" {
				x.event("message", str(item["text"]), "")
			}
			if oneOf(kind, "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "command", "execCommand") {
				label := first(str(item["command"]), str(item["tool"]), kind)
				if method == "item/started" {
					x.event("tool_start", label, str(item["id"]))
				} else {
					x.event("tool_end", label+" "+str(item["status"])+"\n"+cut(str(item["aggregatedOutput"]), 3500), str(item["id"]))
				}
			}
		}
	}
	w.rpc("turn/start", M{"threadId": thread, "model": model, "input": []M{{"type": "text", "text": x.input(resumed), "text_elements": []any{}}}}, 25*time.Second)
	for finished == nil {
		w.dispatch(w.next(x.ctx))
	}
	check(finished["status"] == "completed", js(finished["error"]))
}
func missingSession(s string) bool {
	s = strings.ToLower(s)
	return strings.Contains(s, "not found") || strings.Contains(s, "no rollout") || strings.Contains(s, "unknown session") || strings.Contains(s, "unknown thread")
}
func (x execution) acp(bin string) {
	harness := x.r["provider"] == "deepseek"
	args := []string{"acp", "--sandbox"}
	if harness {
		args = []string{"--profile", "acp"}
	}
	w := x.start(bin, args, x.app.env(x.r))
	defer w.stop()
	cap := obj(w.acp()["agentCapabilities"])
	sid := ""
	if x.resume != "" && (yes(cap["loadSession"]) || yes(obj(cap["sessionCapabilities"])["resume"])) {
		method := "session/resume"
		if yes(cap["loadSession"]) {
			method = "session/load"
		}
		e := try(func() {
			w.rpc(method, M{"sessionId": x.resume, "cwd": x.dir, "mcpServers": []any{}}, 30*time.Second)
			sid = x.resume
		})
		if e != nil && !missingSession(e.Error()) {
			panic(e)
		}
	}
	resumed := sid
	if sid == "" {
		session := w.rpc("session/new", M{"cwd": x.dir, "mcpServers": []any{}}, 30*time.Second)
		sid = str(session["sessionId"])
		if !harness {
			for _, raw := range arr(session["configOptions"]) {
				v := obj(raw)
				if (v["category"] == "model" || v["id"] == "model") && !strings.HasPrefix(strings.ToLower(str(v["currentValue"])), "gemini") {
					model := ""
					for _, o := range arr(v["options"]) {
						if val := str(obj(o)["value"]); strings.HasPrefix(strings.ToLower(val), "gemini") {
							model = val
							break
						}
					}
					check(model != "", "账号没有公布可选的 Gemini 模型")
					w.rpc("session/set_config_option", M{"sessionId": sid, "configId": v["id"], "value": model}, 20*time.Second)
				}
			}
		}
	}
	x.native(sid)
	seen := map[string]bool{}
	ended := map[string]bool{}
	var text strings.Builder
	flush := func() {
		if text.Len() > 0 {
			x.event("message", text.String(), "")
			text.Reset()
		}
	}
	defer flush()
	w.on = func(m M) {
		p := obj(m["params"])
		if m["method"] != "session/update" || p["sessionId"] != sid {
			return
		}
		u := obj(p["update"])
		switch u["sessionUpdate"] {
		case "agent_message_chunk":
			if c := obj(u["content"]); c["type"] == "text" {
				text.WriteString(str(c["text"]))
				if text.Len() > 20000 {
					flush()
				}
			}
		case "tool_call", "tool_call_update":
			flush()
			id := str(u["toolCallId"])
			if id == "" {
				return
			}
			title := first(str(u["title"]), str(u["kind"]), "工具调用")
			if !seen[id] {
				seen[id] = true
				x.event("tool_start", title, id)
			}
			if !ended[id] && oneOf(str(u["status"]), "completed", "failed") {
				ended[id] = true
				x.event("tool_end", title+" · "+str(u["status"]), id)
			}
		}
	}
	w.ask = func(m string, p M) M {
		if m != "session/request_permission" || p["sessionId"] != sid {
			return nil
		}
		tool := obj(p["toolCall"])
		allow := x.approve("执行器请求授权", str(tool["title"])+"\n"+cut(js(tool["rawInput"]), 1600))
		kind := "reject_once"
		if allow {
			kind = "allow_once"
		}
		for _, o := range arr(p["options"]) {
			v := obj(o)
			if v["kind"] == kind {
				return M{"outcome": M{"outcome": "selected", "optionId": v["optionId"]}}
			}
		}
		return M{"outcome": M{"outcome": "cancelled"}}
	}
	result := w.rpc("session/prompt", M{"sessionId": sid, "prompt": []M{{"type": "text", "text": x.input(resumed)}}}, 0)
	check(result["stopReason"] == "end_turn", js(result))
}
func (x execution) claude(bin string) {
	args := claudeArgs()
	if x.resume != "" {
		args = append(args, "--resume", x.resume)
	}
	w := x.start(bin, args, x.app.env(x.r))
	defer w.stop()
	init := w.control(M{"subtype": "initialize"})
	check(identity(str(obj(init["account"])["email"])) == identity(str(x.r["identity"])) && str(x.r["identity"]) != "", "Claude 登录身份不符")
	w.send(M{"type": "user", "message": M{"role": "user", "content": x.input(x.resume)}, "session_id": "", "parent_tool_use_id": nil})
	for {
		m := w.next(x.ctx)
		if s := str(m["session_id"]); s != "" {
			x.native(s)
		}
		switch m["type"] {
		case "control_request":
			r := obj(m["request"])
			if r["subtype"] != "can_use_tool" {
				w.send(M{"type": "control_response", "response": M{"subtype": "error", "request_id": m["request_id"], "error": "Unsupported control request"}})
				continue
			}
			result := M{"behavior": "deny", "message": "用户拒绝执行"}
			if x.approve("Claude 请求授权", str(r["tool_name"])+"\n"+cut(js(r["input"]), 1800)) {
				result = M{"behavior": "allow", "updatedInput": r["input"]}
			}
			w.send(M{"type": "control_response", "response": M{"subtype": "success", "request_id": m["request_id"], "response": result}})
		case "assistant", "user":
			for _, c := range arr(obj(m["message"])["content"]) {
				v := obj(c)
				switch v["type"] {
				case "tool_use":
					x.event("tool_start", str(v["name"]), str(v["id"]))
				case "tool_result":
					x.event("tool_end", cut(publicText(v["content"]), 3500), str(v["tool_use_id"]))
				case "text":
					if m["type"] == "assistant" {
						x.event("message", str(v["text"]), "")
					}
				}
			}
		case "result":
			if m["is_error"] == true || m["subtype"] != "success" {
				panic(fmt.Errorf("%s", first(str(m["result"]), js(m["errors"]), str(m["subtype"]))))
			}
			return
		}
	}
}
