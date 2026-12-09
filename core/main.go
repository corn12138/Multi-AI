package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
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
		a.jobsMu.Lock()
		ps := []M{}
		for _, v := range a.perms {
			ps = append(ps, v.info)
		}
		a.jobsMu.Unlock()
		var snapshot M
		a.tx(func(q queries) {
			accounts := q.accounts()
			byID := make(map[string]M, len(accounts))
			for _, r := range accounts {
				byID[str(r["id"])] = r
			}
			projects := q.rows(projectSelect + ",s.checked,s.issue AS syncIssue" + projectFrom + " LEFT JOIN project_sync s ON s.projectId=p.id WHERE NOT EXISTS(SELECT 1 FROM project_visibility v WHERE v.projectId=p.id) ORDER BY p.created DESC,p.rowid DESC")
			for _, p := range projects {
				p["route"] = unpack(str(p["route"]))
				p["paidAccountIds"] = list(unpack(str(p["paidAccountIds"])))
				p["preview"] = routePreview(p, byID)
				delete(p, "paidAccountIds")
				_, p["syncing"] = a.scans.Load(str(p["id"]))
			}
			snapshot = M{"accounts": accounts, "presets": gatewayPresets, "projects": projects, "conversations": q.chats(), "tasks": q.rows("SELECT " + taskFields + " FROM tasks WHERE NOT EXISTS(SELECT 1 FROM project_visibility v WHERE v.projectId=tasks.projectId) ORDER BY updated DESC,rowid DESC"), "approvals": ps}
		})
		return snapshot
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
			paid := []string{}
			if len(route) == 0 {
				for _, r := range q.rows("SELECT id FROM accounts WHERE connection='api' AND removedAt IS NULL ORDER BY (state='ready') DESC,rowid") {
					aid := str(r["id"])
					route = append(route, aid)
					paid = append(paid, aid)
				}
			}
			q.exec("INSERT INTO projects VALUES(?,?,?,?,?,?)", result, filepath.Base(dir), dir, root, js(route), now())
			for _, aid := range paid {
				q.exec("INSERT OR IGNORE INTO api_projects(projectId,accountId) VALUES(?,?)", result, aid)
			}
			q.exec("INSERT OR IGNORE INTO project_locations VALUES(?,?)", result, requested)
		})
		a.syncProject(result)
		a.changed()
		return result
	case "project.sync", "project.hide", "project.rename", "chat.create", "chat.send", "chat.messages", "chat.search", "chat.archive", "chat.pin", "chat.rename":
		return a.conversationAction(m)
	case "project.route":
		project := str(m["projectId"])
		a.tx(func(q queries) { q.route(project, list(m["route"])) })
		a.wakeWaiting(project)
	case "history.list", "history.import":
		return a.history(m)
	case "task.create":
		project := str(m["projectId"])
		title, goal, accept := strings.TrimSpace(str(m["title"])), strings.TrimSpace(str(m["goal"])), strings.TrimSpace(str(m["acceptance"]))
		atts := list(m["attachments"])
		check(title != "" && (goal != "" || len(atts) > 0) && accept != "", "请填写任务名称、目标和验收条件")
		if goal == "" {
			goal = "请结合所附图片与文件完成开发目标。"
		}
		tid := uid()
		a.tx(func(q queries) {
			q.project(project)
			q.exec("INSERT INTO tasks(id,projectId,title,goal,acceptance,state,created,updated) VALUES(?,?,?,?,?,'draft',?,?)", tid, project, title, goal, accept, now(), now())
			eid := q.eventWithID(tid, nil, "request", goal, "")
			q.linkAttachments(eid, atts)
		})
		a.changed()
		return tid
	case "approval":
		a.answer(str(m["id"]), yes(m["allow"]))
	case "account.add":
		provider, conn := str(m["provider"]), str(m["connection"])
		if provider == "gateway" {
			conn = "api"
			mode := first(str(m["gatewayMode"]), "custom")
			check(oneOf(mode, "preset", "custom"), "请选择提供商类型")
			presetID := strings.ToLower(strings.TrimSpace(str(m["presetId"])))
			var preset *gatewayPreset
			if mode == "preset" {
				preset = findPreset(presetID)
				check(preset != nil, "请选择内置模型提供商")
			} else if presetID != "" {
				check(providerSlugRE.MatchString(presetID), "Provider ID 需以小写字母开头，仅含小写字母、数字、连字符或下划线")
			}
			rawURL := strings.TrimSpace(str(m["baseUrl"]))
			if rawURL == "" && preset != nil {
				rawURL = preset.BaseURL
			}
			baseURL := normalizeBaseURL(rawURL)
			wire := str(m["wireProtocol"])
			if wire == "" && preset != nil {
				wire = preset.WireProtocol
			}
			wire = first(wire, "openai-chat")
			check(validWireProtocol(wire), "请选择有效的 API 协议")
			runtimeMode := first(str(m["runtimeMode"]), "builtin")
			check(oneOf(runtimeMode, "builtin", "cli"), "请选择有效的执行器模式")
			customHeaders := normalizeCustomHeaders(str(m["customHeaders"]))
			allowEmpty := yes(m["allowEmptyKey"]) || (preset != nil && preset.AllowEmptyKey)
			catalog := cleanModelList(list(m["modelCatalog"]))
			if len(catalog) == 0 && preset != nil {
				catalog = cleanModelList(preset.DefaultModels)
			}
			model := strings.TrimSpace(str(m["model"]))
			if model == "" && len(catalog) > 0 {
				model = catalog[0]
			}
			if model != "" && !slices.Contains(catalog, model) {
				catalog = append([]string{model}, catalog...)
			}
			key := strings.TrimSpace(str(m["key"]))
			if key != "" {
				check(!strings.ContainsAny(key, " \t\r\n") && len(key) <= 1024, "请输入有效的 API 密钥")
			}
			joinProjects := str(m["joinProjects"])
			check(oneOf(joinProjects, "", "append", "prepend"), "无效的项目路由加入方式")
			id = "gateway-" + uid()
			hasKey := 0
			keyRev := 0
			if key != "" {
				_, e := keyStore("save", id, key)
				must(e)
				hasKey = 1
				keyRev = 1
			}
			a.tx(func(q queries) {
				label := q.label(str(m["label"]), "")
				q.exec(`INSERT INTO accounts(id,provider,label,connection,localProfile,gatewayMode,presetId,baseUrl,wireProtocol,model,modelCatalog,runtimeMode,allowEmptyKey,hasKey,keyRevision,customHeaders)
					VALUES(?,?,?,'api',0,?,?,?,?,?,?,?,?,?,?,?)`,
					id, provider, label, mode, presetID, baseURL, wire, model, js(catalog), runtimeMode, allowEmpty, hasKey, keyRev, customHeaders)
				if joinProjects != "" {
					for _, proj := range q.rows("SELECT id,route FROM projects WHERE NOT EXISTS(SELECT 1 FROM project_visibility v WHERE v.projectId=projects.id)") {
						pid := str(proj["id"])
						curRoute := list(unpack(str(proj["route"])))
						if slices.Contains(curRoute, id) {
							continue
						}
						if joinProjects == "prepend" {
							curRoute = append([]string{id}, curRoute...)
						} else {
							curRoute = append(curRoute, id)
						}
						q.exec("UPDATE projects SET route=? WHERE id=?", js(curRoute), pid)
						q.exec("INSERT OR IGNORE INTO api_projects(projectId,accountId) VALUES(?,?)", pid, id)
						q.routeChanged(pid, curRoute)
					}
				}
			})
			if joinProjects != "" {
				a.wakeWaiting("")
			}
			a.changed()
			a.background(func() { a.refresh(id) })
			return id
		}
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
	case "account.gateway":
		key := strings.TrimSpace(str(m["key"]))
		clearKey := yes(m["clearKey"])
		if key != "" {
			check(!strings.ContainsAny(key, " \t\r\n") && len(key) <= 1024, "请输入有效的 API 密钥")
		}
		a.tx(func(q queries) {
			r := q.account(id)
			q.idle(id)
			check(r["provider"] == "gateway", "请选择模型 API 账号")
			mode := first(str(m["gatewayMode"]), str(r["gatewayMode"]), "custom")
			check(oneOf(mode, "preset", "custom"), "请选择提供商类型")
			presetID := strings.ToLower(strings.TrimSpace(first(str(m["presetId"]), str(r["presetId"]))))
			var preset *gatewayPreset
			if mode == "preset" {
				preset = findPreset(presetID)
				check(preset != nil, "请选择内置模型提供商")
			} else if presetID != "" {
				check(providerSlugRE.MatchString(presetID), "Provider ID 需以小写字母开头，仅含小写字母、数字、连字符或下划线")
			}
			rawURL := strings.TrimSpace(str(m["baseUrl"]))
			if rawURL == "" && preset != nil {
				rawURL = preset.BaseURL
			}
			baseURL := normalizeBaseURL(rawURL)
			wire := first(str(m["wireProtocol"]), str(r["wireProtocol"]), "openai-chat")
			check(validWireProtocol(wire), "请选择有效的 API 协议")
			runtimeMode := first(str(m["runtimeMode"]), str(r["runtimeMode"]), "builtin")
			check(oneOf(runtimeMode, "builtin", "cli"), "请选择有效的执行器模式")
			customHeaders := normalizeCustomHeaders(str(m["customHeaders"]))
			allowEmpty := yes(m["allowEmptyKey"])
			catalog := cleanModelList(list(m["modelCatalog"]))
			model := strings.TrimSpace(str(m["model"]))
			if model != "" && !slices.Contains(catalog, model) {
				catalog = append([]string{model}, catalog...)
			}
			hasKey := yes(r["hasKey"])
			keyRev := int(num(r["keyRevision"]))
			if key != "" {
				_, e := keyStore("save", id, key)
				must(e)
				hasKey = true
				keyRev++
			} else if clearKey {
				_, e := keyStore("remove", id, "")
				must(e)
				hasKey = false
				keyRev++
			}
			changedEndpoint := baseURL != r["baseUrl"] || wire != r["wireProtocol"] || model != r["model"] || runtimeMode != r["runtimeMode"] || customHeaders != r["customHeaders"] || key != "" || clearKey
			if changedEndpoint {
				q.exec(`UPDATE accounts SET gatewayMode=?,presetId=?,baseUrl=?,wireProtocol=?,model=?,modelCatalog=?,runtimeMode=?,allowEmptyKey=?,hasKey=?,keyRevision=?,customHeaders=?,state='unknown',buckets='[]',observed=NULL,quotaStale=1 WHERE id=?`,
					mode, presetID, baseURL, wire, model, js(catalog), runtimeMode, allowEmpty, hasKey, keyRev, customHeaders, id)
				q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
			} else {
				q.exec(`UPDATE accounts SET gatewayMode=?,presetId=?,modelCatalog=?,allowEmptyKey=?,customHeaders=? WHERE id=?`,
					mode, presetID, js(catalog), allowEmpty, customHeaders, id)
			}
		})
		a.changed()
		return a.refreshAfterEdit(id)
	case "account.clone":
		copyKey := yes(m["copyKey"])
		src := a.account(id)
		check(src["provider"] == "gateway", "仅模型 API 账号支持复制网关配置")
		newID := "gateway-" + uid()
		hasKey := 0
		keyRev := 0
		if copyKey && yes(src["hasKey"]) {
			k, e := keyStore("read", id, "")
			must(e)
			if k != "" {
				_, e = keyStore("save", newID, k)
				must(e)
				hasKey = 1
				keyRev = 1
			}
		}
		a.tx(func(q queries) {
			baseLabel := strings.TrimSpace(str(src["label"]))
			candidate := baseLabel + " 2"
			for n := 2; q.one("SELECT 1 FROM accounts WHERE label=? COLLATE NOCASE AND removedAt IS NULL", candidate) != nil; n++ {
				candidate = fmt.Sprintf("%s %d", baseLabel, n+1)
			}
			q.exec(`INSERT INTO accounts(id,provider,label,connection,localProfile,gatewayMode,presetId,baseUrl,wireProtocol,model,modelCatalog,runtimeMode,allowEmptyKey,hasKey,keyRevision,customHeaders)
				VALUES(?, 'gateway', ?, 'api', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				newID, candidate, src["gatewayMode"], src["presetId"], src["baseUrl"], src["wireProtocol"], src["model"], js(list(src["modelCatalog"])), src["runtimeMode"], yes(src["allowEmptyKey"]), hasKey, keyRev, src["customHeaders"])
		})
		a.changed()
		a.background(func() { a.refresh(newID) })
		return newID
	case "account.selectModel":
		nextModel := strings.TrimSpace(str(m["model"]))
		check(nextModel != "" && len(nextModel) <= 200, "请选择有效的模型")
		a.tx(func(q queries) {
			r := q.account(id)
			q.idle(id)
			check(r["provider"] == "gateway", "仅模型 API 账号支持直接切换模型")
			catalog := cleanModelList(list(r["modelCatalog"]))
			if !slices.Contains(catalog, nextModel) {
				catalog = append([]string{nextModel}, catalog...)
			}
			wire := first(str(r["wireProtocol"]), "openai-chat")
			modeTag := "内置执行器"
			if r["runtimeMode"] == "cli" {
				modeTag = "本机 CLI"
			}
			identityText := str(r["identity"])
			if r["state"] == "ready" && str(r["baseUrl"]) != "" {
				identityText = gatewayHost(str(r["baseUrl"])) + " · " + nextModel
			}
			detail := r["detail"]
			if r["state"] == "ready" {
				detail = protocolLabel(wire) + " · " + modeTag + " · " + nextModel
			}
			q.exec("UPDATE accounts SET model=?,modelCatalog=?,identity=?,detail=? WHERE id=?", nextModel, js(catalog), identityText, detail, id)
		})
		a.changed()
		return a.account(id)
	case "account.test":
		rawURL := strings.TrimSpace(str(m["baseUrl"]))
		if rawURL == "" && str(m["presetId"]) != "" {
			if preset := findPreset(str(m["presetId"])); preset != nil {
				rawURL = preset.BaseURL
			}
		}
		baseURL := normalizeBaseURL(rawURL)
		wire := first(str(m["wireProtocol"]), "openai-chat")
		check(validWireProtocol(wire), "请选择有效的 API 协议")
		model := strings.TrimSpace(str(m["model"]))
		customHeaders := normalizeCustomHeaders(str(m["customHeaders"]))
		key := strings.TrimSpace(str(m["key"]))
		if key == "" && id != "" {
			var e error
			key, e = keyStore("read", id, "")
			must(e)
		}
		res := testGatewayInference(a.ctx, baseURL, wire, model, key, customHeaders)
		if id != "" && strings.TrimSpace(str(m["key"])) == "" {
			a.tx(func(q queries) {
				cur := q.lookupAccount(id)
				if cur != nil && cur["provider"] == "gateway" && cur["baseUrl"] == baseURL && cur["wireProtocol"] == wire && cur["model"] == model {
					detail := fmt.Sprintf("%s · 实测连通 %d ms · %s", protocolLabel(wire), res["latencyMs"], model)
					q.exec("UPDATE accounts SET state='ready',identity=?,detail=?,observed=? WHERE id=?", gatewayHost(baseURL)+" · "+model, detail, now(), id)
				}
			})
			a.changed()
		}
		return res
	case "account.models":
		rawURL := strings.TrimSpace(str(m["baseUrl"]))
		if rawURL == "" && str(m["presetId"]) != "" {
			if preset := findPreset(str(m["presetId"])); preset != nil {
				rawURL = preset.BaseURL
			}
		}
		baseURL := normalizeBaseURL(rawURL)
		wire := first(str(m["wireProtocol"]), "openai-chat")
		check(validWireProtocol(wire), "请选择有效的 API 协议")
		customHeaders := normalizeCustomHeaders(str(m["customHeaders"]))
		key := strings.TrimSpace(str(m["key"]))
		if key == "" && id != "" {
			var e error
			key, e = keyStore("read", id, "")
			must(e)
			if customHeaders == "" {
				customHeaders = str(a.lookupAccount(id)["customHeaders"])
			}
		}
		cctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
		defer cancel()
		models, status, err := fetchGatewayModels(cctx, baseURL, wire, key, customHeaders)
		if err != nil {
			if status == 401 || status == 403 {
				panic(fmt.Errorf("API 密钥鉴权失败 (HTTP %d)，请核对密钥", status))
			}
			if status == 404 || status == 405 {
				panic(fmt.Errorf("该网关未开放 /models 模型列表接口 (HTTP %d)，请直接手动添加模型 ID", status))
			}
			panic(fmt.Errorf("获取可用模型失败 · %s", err))
		}
		check(len(models) > 0, "接口未返回可用模型列表，请直接手动添加模型 ID")
		return models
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
		return a.refresh(id)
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
				q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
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
				q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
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
			q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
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
			if a.profile(r) != path {
				q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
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
		key := strings.TrimSpace(str(m["key"]))
		a.tx(func(q queries) {
			r := q.account(id)
			q.idle(id)
			if r["provider"] == "gateway" {
				check(!strings.ContainsAny(key, " \t\r\n") && len(key) >= 1 && len(key) <= 1024, "请输入有效的 API Key")
			} else {
				check(r["provider"] == "deepseek" && r["connection"] == "api", "请选择 API 连接")
				check(keyRE.MatchString(key), "请输入有效的 API Key")
			}
			_, e := keyStore("save", id, key)
			must(e)
			// The balance API supplies no identity. A new key starts a new scope for observations and native sessions.
			q.exec("UPDATE accounts SET hasKey=1,keyRevision=keyRevision+1,state='unknown',buckets='[]',observed=NULL,quotaStale=1 WHERE id=?", id)
			q.exec("DELETE FROM cooldowns WHERE accountId=?", id)
		})
		return a.refreshAfterEdit(id)
	default:
		if strings.HasPrefix(kind, "plugin.") {
			return a.pluginAction(m)
		}
		if strings.HasPrefix(kind, "attachment.") {
			return a.attachmentAction(m)
		}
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
		if _, e := keyStore("remove", id, ""); e == nil {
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
						_ = try(func() { a.refresh(id) })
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
				a.wakeWaiting("")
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
