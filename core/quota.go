package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	pty "github.com/aymanbagabas/go-pty"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

//go:embed harness-account-probe.mjs
var harnessPlugin []byte

//go:embed deepseek-models.json
var modelCatalog []byte
var emailRE = regexp.MustCompile("^[^@\\s]+@[^@\\s]+$")

func identity(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
func epoch(v any) any {
	if n, ok := v.(float64); ok {
		if n < 1e12 {
			n *= 1000
		}
		return int64(n)
	}
	s := str(v)
	if t, e := time.Parse(time.RFC3339Nano, s); e == nil {
		return t.UnixMilli()
	}
	return nil
}
func percent(n float64) float64 { return math.Round(math.Max(0, math.Min(100, n))*10) / 10 }
func bucket(label string, value float64, unit string, reset any) M {
	return M{"label": label, "remaining": value, "unit": unit, "reset": reset}
}
func codexBuckets(d M) []M {
	out := []M{}
	groups := obj(d["rateLimitsByLimitId"])
	if len(groups) == 0 {
		limits := obj(d["rateLimits"])
		groups = M{first(str(limits["limitId"]), "codex"): limits}
	}
	keys := []string{}
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		g := obj(groups[k])
		for i, name := range []string{"primary", "secondary"} {
			w := obj(g[name])
			used, ok := w["usedPercent"].(float64)
			if !ok {
				continue
			}
			m := int(num(w["windowDurationMins"]))
			label := []string{"主窗口", "次窗口"}[i]
			switch {
			case m == 10080:
				label = "7 天"
			case m > 0 && m%60 == 0:
				label = fmt.Sprintf("%d 小时", m/60)
			case m > 0:
				label = fmt.Sprintf("%d 分钟", m)
			}
			if k != "codex" {
				label = k + " " + label
			}
			b := bucket(label, percent(100-used), "%", epoch(w["resetsAt"]))
			if k == "codex" {
				b["blocksAccount"] = used >= 100
			}
			out = append(out, b)
		}
	}
	return out
}
func googleBuckets(d M) []M {
	out := []M{}
	if d["status"] != "SUCCESS" {
		return out
	}
	for _, raw := range arr(obj(obj(d["command"])["data"])["groups"]) {
		g := obj(raw)
		name := str(g["name"])
		label := first(map[string]string{"Gemini Models": "Gemini 模型", "Claude and GPT models": "Claude / GPT 模型"}[name], name)
		for _, v := range arr(g["buckets"]) {
			w := obj(v)
			n, ok := w["remaining_fraction"].(float64)
			unit := "%"
			if !ok {
				n, ok = w["remaining_amount"].(float64)
				unit = "次"
			}
			exhausted := n == 0
			if unit == "%" {
				n = percent(n * 100)
			}
			if !ok {
				continue
			}
			window := first(map[string]string{"weekly": "7 天", "5h": "5 小时"}[str(w["window"])], str(w["name"]), str(w["id"]), str(w["window"]))
			b := bucket(strings.Trim(label+" · "+window, " ·"), n, unit, epoch(w["reset_time"]))
			if name == "Gemini Models" {
				b["blocksAccount"] = exhausted
			}
			out = append(out, b)
		}
	}
	return out
}
func claudeBuckets(d M) []M {
	out := []M{}
	if d["rate_limits_available"] == false {
		return out
	}
	r := obj(d["usage_report"])
	if r == nil {
		r = d
	}
	limits := obj(r["rate_limits"])
	if items, ok := limits["limits"].([]any); ok {
		for _, x := range items {
			v := obj(x)
			n, ok := v["percent"].(float64)
			if !ok || n < 0 || n > 100 {
				continue
			}
			k := str(v["kind"])
			scope := obj(v["scope"])
			scopeName := first(str(obj(scope["model"])["display_name"]), str(obj(scope["surface"])["display_name"]))
			label := first(map[string]string{"session": "5 小时", "weekly_all": "7 天"}[k], str(v["label"]), scopeName, k)
			b := bucket(label, percent(100-n), "%", epoch(v["resets_at"]))
			if oneOf(k, "session", "weekly_all") && scopeName == "" {
				b["blocksAccount"] = n >= 100
			}
			out = append(out, b)
		}
		return out
	}
	for k, x := range limits {
		v := obj(x)
		for _, f := range []string{"used_percentage", "utilization_precise", "utilization"} {
			if n, ok := v[f].(float64); ok {
				b := bucket(first(map[string]string{"five_hour": "5 小时", "seven_day": "7 天"}[k], k), percent(100-n), "%", epoch(v["resets_at"]))
				if oneOf(k, "five_hour", "seven_day") {
					b["blocksAccount"] = n >= 100
				}
				out = append(out, b)
				break
			}
		}
	}
	return out
}
func desktopSamples() []M {
	file := filepath.Join(systemConfig(), "Claude", "plan-usage-history.json")
	info, e := os.Stat(file)
	if e != nil || info.Size() > 8<<20 {
		return nil
	}
	raw, e := os.ReadFile(file)
	if e != nil {
		return nil
	}
	return parseSamples(obj(unpack(string(raw))))
}
func parseSamples(d M) []M {
	latest := map[string]M{}
	if num(d["version"]) != 2 {
		return nil
	}
	for _, s := range arr(d["samples"]) {
		r := obj(s)
		org := identity(str(r["org"]))
		at := int64(num(r["t"]))
		key := hash(org)
		if org == "" || at <= 0 || at > now()+300000 || num(latest[key]["observed"]) > float64(at) {
			continue
		}
		bs := []M{}
		for _, f := range [][2]string{{"fh", "5 小时"}, {"sd", "7 天"}, {"so", "Opus · 7 天"}, {"sn", "Sonnet · 7 天"}, {"oa", "OAuth 应用 · 7 天"}, {"cw", "Cowork · 7 天"}} {
			if n, ok := obj(r["u"])[f[0]].(float64); ok && n >= 0 && n <= 100 {
				b := bucket(f[1], percent(100-n), "%", nil)
				if oneOf(f[0], "fh", "sd") {
					b["blocksAccount"] = n >= 100
				}
				bs = append(bs, b)
			}
		}
		if len(bs) > 0 {
			latest[key] = M{"key": key, "observed": at, "buckets": bs}
		}
	}
	out := []M{}
	for _, s := range latest {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return num(out[i]["observed"]) > num(out[j]["observed"]) })
	return out
}
func wallets(d M) []M {
	out := []M{}
	for _, currency := range []string{"CNY", "USD"} {
		total, bonus := 0., 0.
		found, hasBonus := false, false
		for _, group := range []string{"wallets", "bonus"} {
			for _, raw := range arr(d[group]) {
				w := obj(raw)
				n, e := strconv.ParseFloat(str(w["balance"]), 64)
				if e != nil || math.IsNaN(n) || math.IsInf(n, 0) || w["currency"] != currency {
					continue
				}
				total += n
				found = true
				if group == "bonus" {
					hasBonus = true
					bonus += n
				}
			}
		}
		if found {
			b := bucket("Harness 总余额", math.Round(total*1e8)/1e8, currency, nil)
			// A funded platform wallet can confirm recovery. An empty currency or bonus cannot block other funding.
			if total > 0 {
				b["blocksAccount"] = false
			}
			out = append(out, b)
			if hasBonus {
				out = append(out, bucket("其中赠金", math.Round(bonus*1e8)/1e8, currency, nil))
			}
		}
	}
	return out
}
func (a *App) googleEmail(ctx context.Context, r M, bin, dir string) string {
	path := filepath.Join(dir, uid()+".email")
	defer os.Remove(path)
	exe, e := os.Executable()
	must(e)
	cfg := js(M{"statusLine": M{"type": "command", "enabled": true, "command": statusCommand(exe, path)}})
	ctx, cancel := context.WithTimeout(ctx, 16*time.Second)
	defer cancel()
	term, e := pty.New()
	must(e)
	defer term.Close()
	must(term.Resize(100, 35))
	cmd := term.CommandContext(ctx, bin, "--settings", cfg)
	cmd.Env = append(a.env(r), "TERM=xterm-256color", "BROWSER=false")
	cmd.Dir = dir
	must(cmd.Start())
	release := ownProcess(cmd.Process)
	defer func() { cancel(); release(); cmd.Wait() }()
	go io.Copy(io.Discard, term)
	tick := time.NewTicker(150 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return ""
		case <-tick.C:
			b, _ := os.ReadFile(path)
			if s := identity(string(b)); emailRE.MatchString(s) {
				return s
			}
		}
	}
}

type receipt struct {
	state, detail, email, subject, org, source string
	buckets                                    []M
	observed                                   int64
}

func (a *App) probe(ctx context.Context, r M) (p receipt) {
	p.state = "offline"
	p.observed = now()
	defer func() {
		if e := recover(); e != nil {
			p = receipt{state: "offline", detail: cut(safe(fmt.Sprint(e)), 550)}
		}
	}()
	bin := a.binary(r)
	id := str(r["id"])
	dir := filepath.Join(a.data, "quota-probe", id)
	must(os.MkdirAll(dir, 0700))
	if !yes(r["localProfile"]) {
		must(os.MkdirAll(a.profile(r), 0700))
	}
	env := a.env(r)
	provider := str(r["provider"])
	if provider == "gateway" {
		return a.probeGateway(ctx, r)
	}
	if r["connection"] == "api" {
		key, e := keyStore("read", id, "")
		must(e)
		if key == "" {
			p.state = "login"
			p.detail = "请保存开放平台 API Key"
			return
		}
		req, e := http.NewRequestWithContext(ctx, "GET", "https://api.deepseek.com/user/balance", nil)
		must(e)
		req.Header.Set("Authorization", "Bearer "+key)
		resp, e := (&http.Client{Timeout: 12 * time.Second}).Do(req)
		must(e)
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			p.state = "offline"
			if resp.StatusCode == 401 || resp.StatusCode == 403 {
				p.state = "login"
			}
			p.detail = fmt.Sprintf("DeepSeek 余额查询 HTTP %d", resp.StatusCode)
			return
		}
		var d M
		must(json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&d))
		p.state = "ready"
		p.email = "DeepSeek 开放平台"
		p.detail = "已连接开放平台"
		for _, x := range arr(d["balance_infos"]) {
			v := obj(x)
			n, e := strconv.ParseFloat(str(v["total_balance"]), 64)
			if e == nil && oneOf(str(v["currency"]), "CNY", "USD") {
				b := bucket("开放平台余额", n, str(v["currency"]), nil)
				if ok, is := d["is_available"].(bool); is {
					b["blocksAccount"] = !ok
				}
				p.buckets = append(p.buckets, b)
			}
		}
		return
	}
	if bin == "" {
		p.state = "missing"
		p.detail = "未找到官方执行器，请选择可执行文件"
		if provider == "claude" && yes(r["localProfile"]) && r["profile"] == "" && desktop("Claude") != "" {
			p.state = "desktop"
			p.detail = "可通过 Claude Desktop 接手任务"
		}
		return
	}
	switch provider {
	case "codex":
		must(os.MkdirAll(a.profile(r), 0700))
		w := openWire(ctx, bin, codexArgs(r, "app-server", "--stdio"), env, dir)
		defer w.stop()
		w.codex()
		read := func() M { return obj(w.rpc("account/read", M{"refreshToken": false}, 16*time.Second)["account"]) }
		acct := read()
		if acct["type"] != "chatgpt" {
			p.state = "login"
			p.detail = "请使用 ChatGPT 账号登录此配置目录"
			return
		}
		who := func(m M) string { return identity(first(str(m["email"]), str(m["accountId"]))) }
		p.email = who(acct)
		p.state = "ready"
		p.detail = "ChatGPT · " + first(str(acct["planType"]), "已登录")
		if try(func() { p.buckets = codexBuckets(w.rpc("account/rateLimits/read", nil, 16*time.Second)) }) != nil {
			p.detail += " · 本次未取得新额度"
		} else if who(read()) != p.email {
			p.state = "login"
			p.email = ""
			p.buckets = nil
			p.detail = "采集期间登录已切换"
		}
	case "gemini":
		usage := func() (string, error) {
			c, end := context.WithTimeout(ctx, 20*time.Second)
			defer end()
			return command(c, bin, []string{"usage", "--json"}, env, dir)
		}
		out, e := usage()
		if e != nil {
			m := strings.ToLower(out + e.Error())
			for _, key := range []string{"please sign in", "unauthenticated", "not logged in", "login required", "not authenticated", "no credentials", "authentication required"} {
				if strings.Contains(m, key) {
					p.state = "login"
					p.detail = "请登录此账号的 Antigravity CLI"
					return
				}
			}
		}
		before := a.googleEmail(ctx, r, bin, dir)
		check(emailRE.MatchString(before), "暂未取得当前 Google 邮箱")
		out, e = usage()
		if e == nil {
			p.buckets = googleBuckets(obj(unpack(out)))
		}
		// The quota receipt has no identity field. A second check excludes switches during collection.
		if len(p.buckets) > 0 && a.googleEmail(ctx, r, bin, dir) != before {
			p.buckets = nil
			p.state = "login"
			p.detail = "采集期间 Google 登录已切换"
			return
		}
		p.email = before
		p.state = "ready"
		p.detail = "Antigravity · 已核对身份"
	case "claude":
		c, end := context.WithTimeout(ctx, 15*time.Second)
		defer end()
		out, _ := command(c, bin, []string{"auth", "status", "--json"}, env, dir)
		d := obj(unpack(out))
		if d["loggedIn"] != true || !oneOf(str(d["authMethod"]), "claude.ai", "oauth", "claudeAi", "subscription") {
			p.state = "login"
			p.detail = "请登录官方 Claude Code 订阅"
			if yes(r["localProfile"]) && r["profile"] == "" && desktop("Claude") != "" {
				p.state = "desktop"
				p.detail = "桌面端可接手任务，后台运行需 Claude Code 授权"
			}
			return
		}
		p.email = identity(str(d["email"]))
		if org := identity(str(d["orgId"])); org != "" {
			p.org = hash(org)
		}
		p.state = "ready"
		p.detail = "Claude Code · " + first(str(d["subscriptionType"]), "已登录")
		p.source = "claude-code"
		_ = try(func() {
			w := openWire(ctx, bin, append(claudeArgs(), "--no-session-persistence", "--tools", ""), env, dir)
			defer w.stop()
			info := w.control(M{"subtype": "initialize"})
			if identity(str(obj(info["account"])["email"])) == p.email {
				p.buckets = claudeBuckets(w.control(M{"subtype": "get_usage", "skip_behaviors": true}))
			}
		})
	case "deepseek":
		w := openWire(ctx, bin, []string{"--profile", "acp"}, env, dir)
		func() { defer w.stop(); check(num(w.acp()["protocolVersion"]) == 1, "Harness ACP 版本不兼容") }()
		p.state = "local"
		p.detail = "Harness 执行器可用，本次未取得平台余额"
		if str(r["nativeSubject"]) != "" || !yes(r["localProfile"]) {
			p.state = "offline"
		}
		tmp, e := os.MkdirTemp("", "multi-ai-usage-")
		must(e)
		defer os.RemoveAll(tmp)
		plugin := filepath.Join(tmp, "account.mjs")
		patch := filepath.Join(tmp, "usage.yml")
		must(os.WriteFile(plugin, harnessPlugin, 0600))
		must(os.WriteFile(patch, []byte("- insert:\n    - id: multi-ai-account-usage\n      name: "+js(plugin)+"\n"), 0600))
		_ = try(func() {
			c, end := context.WithTimeout(ctx, 42*time.Second)
			defer end()
			w := openWire(c, bin, []string{"--profile", "acp", "--patch", patch}, env, tmp)
			defer w.stop()
			for {
				m := w.next(c)
				if m["method"] != "multi-ai/account" {
					continue
				}
				d := obj(m["params"])
				if d["state"] == "signed-in" && validHash.MatchString(str(d["subject"])) {
					p.subject = str(d["subject"])
					p.email = str(d["label"])
					p.state = "ready"
					p.buckets = wallets(d)
					p.source = "harness"
					p.detail = "已核对 Harness 平台账号与钱包"
				} else if d["state"] == "signed-out" {
					if p.state != "local" {
						p.state = "login"
					}
					p.detail = "Harness 平台账号待登录"
				}
				break
			}
		})
	}
	p.observed = now()
	return
}

var validHash = regexp.MustCompile("^[a-f0-9]{64}$")

func claudeArgs() []string {
	return []string{"--print", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--permission-prompt-tool", "stdio"}
}
func settingsKey(r M) string {
	parts := []any{}
	for _, k := range []string{"connection", "profile", "localProfile", "identity", "executable", "desktopOrg", "nativeSubject", "keyRevision", "baseUrl", "wireProtocol", "model", "runtimeMode", "allowEmptyKey", "customHeaders"} {
		parts = append(parts, r[k])
	}
	return js(parts)
}

type flight struct{ done chan struct{} }

func (a *App) refresh(id string) M {
	f := &flight{make(chan struct{})}
	if v, loaded := a.probes.LoadOrStore(id, f); loaded {
		select {
		case <-v.(*flight).done:
		case <-a.ctx.Done():
		}
		return a.account(id)
	}
	defer func() { a.probes.Delete(id); close(f.done) }()
	original := a.account(id)
	ctx, cancel := context.WithTimeout(a.ctx, 100*time.Second)
	defer cancel()
	started := now()
	p := a.probe(ctx, original)
	samples := []M(nil)
	if original["provider"] == "claude" && (p.state == "desktop" || p.org != "") {
		samples = desktopSamples()
	}
	a.tx(func(q queries) {
		r := q.account(id)
		// An edit or rebind can finish while the official client is collecting an observation.
		if settingsKey(r) != settingsKey(original) {
			return
		}
		if p.state == "ready" && r["connection"] != "api" {
			dup := q.one("SELECT id FROM accounts WHERE id<>? AND provider=? AND removedAt IS NULL AND ((?<>'' AND identity=? COLLATE NOCASE) OR (?<>'' AND nativeSubject=?))", id, r["provider"], p.email, p.email, p.subject, p.subject)
			conflict := dup != nil
			if p.subject != "" {
				conflict = conflict || (r["nativeSubject"] != "" && r["nativeSubject"] != p.subject)
			} else if p.email != "" {
				conflict = conflict || (r["identity"] != "" && !strings.EqualFold(str(r["identity"]), p.email))
			}
			if conflict {
				p = receipt{state: "mismatch", detail: "当前官方登录与卡片绑定身份不符，请切换账号后重新核对"}
			} else if p.email == "" {
				p = receipt{state: "login", detail: "未能确认当前登录身份，请重新核对"}
			}
		}
		stale := true
		if p.state == "ready" {
			r["identity"] = p.email
			if p.subject != "" {
				r["nativeSubject"] = p.subject
			}
		}
		if len(p.buckets) > 0 {
			if int64(num(r["observed"])) <= started {
				r["buckets"] = p.buckets
				r["quotaSource"] = p.source
				r["observed"] = p.observed
				stale = false
			} else {
				// A live executor can deliver a newer observation while the probe is collecting its sample.
				stale = yes(r["quotaStale"])
			}
		}
		if len(samples) > 0 && len(p.buckets) == 0 && (p.state == "desktop" || p.state == "ready" && p.org != "") {
			key := first(str(r["desktopOrg"]), p.org)
			if key == "" && len(samples) == 1 && r["identity"] == "" && yes(r["localProfile"]) && r["profile"] == "" {
				key = str(samples[0]["key"])
			}
			for _, s := range samples {
				if s["key"] != key || (p.org != "" && p.org != key) || q.one("SELECT id FROM accounts WHERE id<>? AND removedAt IS NULL AND desktopOrg=?", id, key) != nil {
					continue
				}
				if num(s["observed"]) >= num(r["observed"]) {
					r["buckets"] = s["buckets"]
					r["observed"] = s["observed"]
					r["quotaSource"] = "claude-desktop"
					r["desktopOrg"] = key
					stale = false
				}
				break
			}
			if p.state == "desktop" && len(samples) > 1 && samples[0]["key"] != r["desktopOrg"] {
				p.state = "login"
				p.detail = "请在 Claude Desktop 核对当前组织"
				stale = true
			}
		}
		// The provider's observation time and this attempt are kept apart, so a failed or offline
		// check never moves the reading's time or replaces it.
		result := "same"
		switch {
		case !stale && num(r["observed"]) > num(original["observed"]):
			result = "new"
		case p.state == "offline":
			result = "offline"
		case p.state != "ready" && p.state != "desktop" && p.state != "local":
			result = "failed"
		}
		q.exec("UPDATE accounts SET state=?,detail=?,identity=?,buckets=?,observed=?,quotaStale=?,nativeSubject=?,desktopOrg=?,quotaSource=?,checked=?,checkResult=?,checkDetail=? WHERE id=? AND removedAt IS NULL", p.state, p.detail, r["identity"], js(r["buckets"]), r["observed"], stale, r["nativeSubject"], r["desktopOrg"], r["quotaSource"], now(), result, p.detail, id)
		q.observeAvailability(id, started)
	})
	a.changed()
	return a.account(id)
}
func (a *App) sources(id string) []M {
	check(a.account(id)["provider"] == "claude", "请选择 Claude 账号")
	out := []M{}
	for _, s := range desktopSamples() {
		owner := a.one("SELECT id FROM accounts WHERE removedAt IS NULL AND desktopOrg=?", s["key"])
		out = append(out, M{"key": s["key"], "observed": s["observed"], "owner": owner["id"]})
	}
	return out
}
func desktopReady(r M) bool {
	return r["provider"] == "claude" && yes(r["localProfile"]) && r["profile"] == "" && oneOf(str(r["state"]), "desktop", "ready")
}
func sortedKeys(m M) []string {
	k := make([]string, 0, len(m))
	for name := range m {
		k = append(k, name)
	}
	slices.Sort(k)
	return k
}
