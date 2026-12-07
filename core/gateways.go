package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type gatewayPreset struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	BaseURL       string   `json:"baseUrl"`
	WireProtocol  string   `json:"wireProtocol"`
	EnvHint       string   `json:"envHint,omitempty"`
	AllowEmptyKey bool     `json:"allowEmptyKey,omitempty"`
	DefaultModels []string `json:"defaultModels,omitempty"`
}

var gatewayPresets = []gatewayPreset{
	{ID: "openai", Name: "OpenAI", BaseURL: "https://api.openai.com/v1", WireProtocol: "openai-responses", EnvHint: "OPENAI_API_KEY", DefaultModels: []string{"gpt-5", "gpt-5-mini", "gpt-4.1", "o4-mini"}},
	{ID: "anthropic", Name: "Anthropic", BaseURL: "https://api.anthropic.com", WireProtocol: "anthropic", EnvHint: "ANTHROPIC_API_KEY", DefaultModels: []string{"claude-sonnet-4-5", "claude-opus-4-5", "claude-3-7-sonnet-latest"}},
	{ID: "google", Name: "Google Gemini", BaseURL: "https://generativelanguage.googleapis.com/v1beta", WireProtocol: "gemini", EnvHint: "GEMINI_API_KEY", DefaultModels: []string{"gemini-2.5-pro", "gemini-2.5-flash"}},
	{ID: "openrouter", Name: "OpenRouter", BaseURL: "https://openrouter.ai/api/v1", WireProtocol: "openai-chat", EnvHint: "OPENROUTER_API_KEY", DefaultModels: []string{"anthropic/claude-sonnet-4.5", "openai/gpt-5", "google/gemini-2.5-pro", "deepseek/deepseek-chat-v3-0324"}},
	{ID: "siliconflow", Name: "SiliconFlow（硅基流动）", BaseURL: "https://api.siliconflow.cn/v1", WireProtocol: "openai-chat", EnvHint: "SILICONFLOW_API_KEY", DefaultModels: []string{"deepseek-ai/DeepSeek-V3", "deepseek-ai/DeepSeek-R1", "Qwen/Qwen3-Coder-480B-A35B-Instruct"}},
	{ID: "deepseek", Name: "DeepSeek", BaseURL: "https://api.deepseek.com/v1", WireProtocol: "openai-chat", EnvHint: "DEEPSEEK_API_KEY", DefaultModels: []string{"deepseek-chat", "deepseek-reasoner"}},
	{ID: "zhipu", Name: "智谱 GLM（BigModel）", BaseURL: "https://open.bigmodel.cn/api/paas/v4", WireProtocol: "openai-chat", EnvHint: "ZHIPU_API_KEY", DefaultModels: []string{"glm-4.5", "glm-4.5-air", "glm-4-plus"}},
	{ID: "moonshotai", Name: "Moonshot AI（Kimi）", BaseURL: "https://api.moonshot.cn/v1", WireProtocol: "openai-chat", EnvHint: "MOONSHOT_API_KEY", DefaultModels: []string{"kimi-k2-0905-preview", "moonshot-v1-128k"}},
	{ID: "kimi-coding", Name: "Kimi For Coding", BaseURL: "https://api.kimi.com/coding", WireProtocol: "anthropic", EnvHint: "KIMI_API_KEY", DefaultModels: []string{"kimi-for-coding"}},
	{ID: "minimax-cn", Name: "MiniMax（国内）", BaseURL: "https://api.minimaxi.com/v1", WireProtocol: "openai-chat", EnvHint: "MINIMAX_API_KEY", DefaultModels: []string{"MiniMax-M2.5", "MiniMax-Text-01"}},
	{ID: "minimax", Name: "MiniMax（海外）", BaseURL: "https://api.minimax.io/v1", WireProtocol: "openai-chat", EnvHint: "MINIMAX_API_KEY", DefaultModels: []string{"MiniMax-M2.5", "MiniMax-Text-01"}},
	{ID: "dashscope", Name: "阿里云百炼（DashScope）", BaseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", WireProtocol: "openai-chat", EnvHint: "DASHSCOPE_API_KEY", DefaultModels: []string{"qwen3-coder-plus", "qwen-max-latest", "qwen-plus-latest"}},
	{ID: "volcengine", Name: "火山方舟（Ark）", BaseURL: "https://ark.cn-beijing.volces.com/api/v3", WireProtocol: "openai-chat", EnvHint: "ARK_API_KEY", DefaultModels: []string{}},
	{ID: "groq", Name: "Groq", BaseURL: "https://api.groq.com/openai/v1", WireProtocol: "openai-chat", EnvHint: "GROQ_API_KEY", DefaultModels: []string{"moonshotai/kimi-k2-instruct", "llama-3.3-70b-versatile"}},
	{ID: "fireworks", Name: "Fireworks AI", BaseURL: "https://api.fireworks.ai/inference/v1", WireProtocol: "openai-chat", EnvHint: "FIREWORKS_API_KEY", DefaultModels: []string{"accounts/fireworks/models/deepseek-v3"}},
	{ID: "mistral", Name: "Mistral AI", BaseURL: "https://api.mistral.ai/v1", WireProtocol: "openai-chat", EnvHint: "MISTRAL_API_KEY", DefaultModels: []string{"codestral-latest", "mistral-large-latest"}},
	{ID: "xai", Name: "xAI（Grok）", BaseURL: "https://api.x.ai/v1", WireProtocol: "openai-chat", EnvHint: "XAI_API_KEY", DefaultModels: []string{"grok-4", "grok-code-fast-1"}},
	{ID: "cerebras", Name: "Cerebras", BaseURL: "https://api.cerebras.ai/v1", WireProtocol: "openai-chat", EnvHint: "CEREBRAS_API_KEY", DefaultModels: []string{"qwen-3-coder-480b", "llama-3.3-70b"}},
	{ID: "ollama", Name: "本地 / 内网推理（Ollama · vLLM · SGLang）", BaseURL: "http://127.0.0.1:11434/v1", WireProtocol: "openai-chat", AllowEmptyKey: true, DefaultModels: []string{}},
}

var providerSlugRE = regexp.MustCompile("^[a-z][a-z0-9_-]{0,47}$")
var headerNameRE = regexp.MustCompile("^[A-Za-z0-9-]+$")
var keyStore = platformKey

func findPreset(id string) *gatewayPreset {
	for i := range gatewayPresets {
		if gatewayPresets[i].ID == id {
			return &gatewayPresets[i]
		}
	}
	return nil
}

func validWireProtocol(s string) bool {
	return oneOf(s, "openai-chat", "openai-responses", "anthropic", "gemini")
}

func protocolLabel(s string) string {
	switch s {
	case "openai-chat":
		return "OpenAI Chat Completions"
	case "openai-responses":
		return "OpenAI Responses"
	case "anthropic":
		return "Anthropic Messages"
	case "gemini":
		return "Google Gemini"
	default:
		return "自定义 API"
	}
}

func normalizeCustomHeaders(raw string) string {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	out := []string{}
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		k, v, ok := strings.Cut(trimmed, ":")
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		check(ok && headerNameRE.MatchString(k) && !strings.ContainsAny(v, "\r\n") && len(v) <= 1024, "自定义请求头格式应为 Header-Name: Value")
		out = append(out, k+": "+v)
	}
	check(len(out) <= 20, "自定义请求头最多支持 20 项")
	return strings.Join(out, "\n")
}

func parseCustomHeaders(raw string) [][2]string {
	var pairs [][2]string
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), ":")
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if ok && headerNameRE.MatchString(k) && !strings.ContainsAny(v, "\r\n") {
			pairs = append(pairs, [2]string{k, v})
		}
	}
	return pairs
}

func normalizeBaseURL(raw string) string {
	s := strings.TrimSpace(raw)
	check(s != "", "请填写 API 地址")
	forceExact := strings.HasSuffix(s, "#")
	rawNoHash := strings.TrimRight(strings.TrimSuffix(s, "#"), "/")
	u, err := url.Parse(rawNoHash)
	check(err == nil && oneOf(strings.ToLower(u.Scheme), "http", "https") && u.Host != "", "请填写有效的 http 或 https API 地址")
	u.RawQuery = ""
	u.Fragment = ""
	// Poka-yoke: strip full endpoint suffixes if user pasted a complete curl URL unless locked with '#'.
	if !forceExact {
		for _, suffix := range []string{"/chat/completions", "/responses", "/messages", "/models"} {
			if strings.HasSuffix(u.Path, suffix) {
				u.Path = strings.TrimSuffix(u.Path, suffix)
				break
			}
		}
	}
	cleaned := strings.TrimRight(u.String(), "/")
	if forceExact {
		return cleaned + "#"
	}
	return cleaned
}

func endpointURL(rawBase, wireProtocol, leaf string) string {
	raw := strings.TrimSpace(rawBase)
	forceExact := strings.HasSuffix(raw, "#")
	base := strings.TrimRight(strings.TrimSuffix(raw, "#"), "/")
	u, err := url.Parse(base)
	if err != nil {
		return base + leaf
	}
	path := strings.TrimRight(u.Path, "/")
	switch wireProtocol {
	case "anthropic":
		if strings.HasSuffix(path, leaf) {
			return base
		}
		if forceExact || strings.HasSuffix(path, "/v1") {
			return base + leaf
		}
		return base + "/v1" + leaf
	case "gemini":
		if strings.HasSuffix(path, leaf) {
			return base
		}
		if forceExact || strings.HasSuffix(path, "/v1beta") || strings.HasSuffix(path, "/v1") {
			return base + leaf
		}
		return base + "/v1beta" + leaf
	default:
		if strings.HasSuffix(path, leaf) {
			return base
		}
		if forceExact || (path != "" && path != "/") {
			return base + leaf
		}
		return base + "/v1" + leaf
	}
}

func gatewayHost(rawBase string) string {
	u, err := url.Parse(strings.TrimSuffix(strings.TrimSpace(rawBase), "#"))
	if err != nil || u.Host == "" {
		return rawBase
	}
	return u.Host
}

func gatewayOrigin(rawBase string) string {
	u, err := url.Parse(strings.TrimSuffix(strings.TrimSpace(rawBase), "#"))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func cleanModelList(items []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, item := range items {
		m := strings.TrimSpace(item)
		if m == "" || len(m) > 200 || seen[m] {
			continue
		}
		seen[m] = true
		out = append(out, m)
	}
	return out
}

func applyGatewayHeaders(req *http.Request, wireProtocol, key, customHeaders string) {
	req.Header.Set("Accept", "application/json")
	switch wireProtocol {
	case "anthropic":
		req.Header.Set("anthropic-version", "2023-06-01")
		if key != "" {
			req.Header.Set("x-api-key", key)
			req.Header.Set("Authorization", "Bearer "+key)
		}
	case "gemini":
		if key != "" {
			req.Header.Set("x-goog-api-key", key)
		}
	default:
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
	}
	for _, kv := range parseCustomHeaders(customHeaders) {
		req.Header.Set(kv[0], kv[1])
	}
}

func fetchGatewayModels(ctx context.Context, baseURL, wireProtocol, key, customHeaders string) ([]string, int, error) {
	target := endpointURL(baseURL, wireProtocol, "/models")
	req, err := http.NewRequestWithContext(ctx, "GET", target, nil)
	if err != nil {
		return nil, 0, err
	}
	applyGatewayHeaders(req, wireProtocol, key, customHeaders)
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != 200 {
		return nil, resp.StatusCode, fmt.Errorf("HTTP %d · %s", resp.StatusCode, cut(safe(strings.TrimSpace(string(body))), 240))
	}
	var parsed M
	if json.Unmarshal(body, &parsed) != nil {
		return nil, resp.StatusCode, fmt.Errorf("模型目录响应不是有效的 JSON")
	}
	rawList := arr(parsed["data"])
	if len(rawList) == 0 {
		rawList = arr(parsed["models"])
	}
	models := []string{}
	for _, raw := range rawList {
		if s, ok := raw.(string); ok {
			models = append(models, s)
			continue
		}
		item := obj(raw)
		id := first(str(item["id"]), str(item["model"]), strings.TrimPrefix(str(item["name"]), "models/"))
		if id != "" {
			models = append(models, id)
		}
	}
	models = cleanModelList(models)
	sort.Strings(models)
	return models, 200, nil
}

func fetchGatewayBalance(ctx context.Context, presetID, baseURL, key, customHeaders string) ([]M, string) {
	if key == "" {
		return nil, ""
	}
	host := strings.ToLower(gatewayHost(baseURL))
	getJSON := func(endpoint string, timeout time.Duration) (M, bool) {
		cctx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		req, err := http.NewRequestWithContext(cctx, "GET", endpoint, nil)
		if err != nil {
			return nil, false
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Accept", "application/json")
		for _, kv := range parseCustomHeaders(customHeaders) {
			req.Header.Set(kv[0], kv[1])
		}
		resp, err := (&http.Client{}).Do(req)
		if err != nil {
			return nil, false
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return nil, false
		}
		var d M
		if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&d) != nil {
			return nil, false
		}
		return d, true
	}

	switch {
	case presetID == "deepseek" || strings.Contains(host, "api.deepseek.com"):
		if d, ok := getJSON("https://api.deepseek.com/user/balance", 8*time.Second); ok {
			out := []M{}
			for _, x := range arr(d["balance_infos"]) {
				v := obj(x)
				n, e := strconv.ParseFloat(str(v["total_balance"]), 64)
				if e == nil && oneOf(str(v["currency"]), "CNY", "USD") {
					b := bucket("账户余额", n, str(v["currency"]), nil)
					if avail, is := d["is_available"].(bool); is {
						b["blocksAccount"] = !avail
					}
					out = append(out, b)
				}
			}
			if len(out) > 0 {
				return out, "DeepSeek 开放平台"
			}
		}
	case presetID == "openrouter" || strings.Contains(host, "openrouter.ai"):
		if d, ok := getJSON("https://openrouter.ai/api/v1/credits", 8*time.Second); ok {
			data := obj(d["data"])
			total, ok1 := data["total_credits"].(float64)
			used, ok2 := data["total_usage"].(float64)
			if ok1 && ok2 {
				rem := math.Round(math.Max(0, total-used)*100) / 100
				b := bucket("OpenRouter 余额", rem, "USD", nil)
				b["blocksAccount"] = rem <= 0
				return []M{b}, "OpenRouter"
			}
		}
	case presetID == "siliconflow" || strings.Contains(host, "siliconflow.cn"):
		if d, ok := getJSON("https://api.siliconflow.cn/v1/user/info", 8*time.Second); ok {
			data := obj(d["data"])
			if n, err := strconv.ParseFloat(str(data["totalBalance"]), 64); err == nil {
				rem := math.Round(n*100) / 100
				b := bucket("硅基流动余额", rem, "CNY", nil)
				b["blocksAccount"] = rem <= 0
				return []M{b}, "SiliconFlow"
			}
		}
	case presetID == "moonshotai" || strings.Contains(host, "api.moonshot.cn"):
		if d, ok := getJSON("https://api.moonshot.cn/v1/users/me/balance", 8*time.Second); ok {
			data := obj(d["data"])
			if n, ok := data["available_balance"].(float64); ok {
				rem := math.Round(n*100) / 100
				b := bucket("Moonshot 余额", rem, "CNY", nil)
				b["blocksAccount"] = rem <= 0
				return []M{b}, "Moonshot AI"
			}
		}
	default:
		// Graceful detection for OneAPI / NewAPI / VoAPI / Sub2API compatible relay stations.
		origin := gatewayOrigin(baseURL)
		if origin != "" && !oneOf(presetID, "openai", "anthropic", "google", "ollama") {
			if sub, ok := getJSON(origin+"/dashboard/billing/subscription", 2500*time.Millisecond); ok {
				limitUSD, hasLimit := sub["hard_limit_usd"].(float64)
				if hasLimit && limitUSD > 0 && limitUSD < 1e7 {
					usedUSD := 0.0
					if usage, okU := getJSON(origin+"/dashboard/billing/usage", 2500*time.Millisecond); okU {
						if cents, okC := usage["total_usage"].(float64); okC && cents >= 0 {
							usedUSD = cents / 100.0
						}
					}
					rem := math.Round(math.Max(0, limitUSD-usedUSD)*100) / 100
					var reset any
					if until, okT := sub["access_until"].(float64); okT && until > 0 {
						reset = epoch(until)
					}
					b := bucket("令牌剩余额度", rem, "USD", reset)
					b["blocksAccount"] = rem <= 0
					return []M{b}, "中转站令牌额度"
				}
			}
		}
	}
	return nil, ""
}

func testGatewayInference(ctx context.Context, baseURL, wireProtocol, model, key, customHeaders string) M {
	check(strings.TrimSpace(model) != "", "请先选择或填写要测试的模型 ID")
	var target string
	var payload M
	prompt := "Reply with OK only."

	switch wireProtocol {
	case "anthropic":
		target = endpointURL(baseURL, "anthropic", "/messages")
		payload = M{"model": model, "max_tokens": 16, "messages": []M{{"role": "user", "content": prompt}}}
	case "gemini":
		target = endpointURL(baseURL, "gemini", "/models/"+url.PathEscape(model)+":generateContent")
		payload = M{"contents": []M{{"role": "user", "parts": []M{{"text": prompt}}}}, "generationConfig": M{"maxOutputTokens": 16}}
	case "openai-responses":
		target = endpointURL(baseURL, "openai-responses", "/responses")
		payload = M{"model": model, "input": prompt, "max_output_tokens": 16}
	default:
		target = endpointURL(baseURL, "openai-chat", "/chat/completions")
		payload = M{"model": model, "max_tokens": 16, "messages": []M{{"role": "user", "content": prompt}}}
	}

	reqBody, err := json.Marshal(payload)
	must(err)
	cctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, "POST", target, bytes.NewReader(reqBody))
	must(err)
	applyGatewayHeaders(req, wireProtocol, key, customHeaders)
	req.Header.Set("Content-Type", "application/json")

	started := time.Now()
	resp, err := (&http.Client{}).Do(req)
	must(err)
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	latencyMs := time.Since(started).Milliseconds()
	bodyText := strings.TrimSpace(string(raw))

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		hint := ""
		lower := strings.ToLower(bodyText)
		if resp.StatusCode == 404 {
			hint = "（请核对 API 地址与所选 API 协议是否匹配，或模型 ID 是否存在）"
		} else if strings.Contains(lower, "anthropic-version") && wireProtocol != "anthropic" {
			hint = "（该网关疑似使用 Anthropic Messages 协议，请切换 API 协议）"
		} else if strings.Contains(lower, "messages: field required") && wireProtocol == "openai-responses" {
			hint = "（该网关不支持 Responses 接口，请切换为 OpenAI Chat Completions）"
		}
		panic(fmt.Errorf("测试未通过 HTTP %d%s · %s", resp.StatusCode, hint, cut(safe(bodyText), 260)))
	}

	trimmedBytes := bytes.TrimSpace(raw)
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	var sample string
	if strings.Contains(ct, "text/event-stream") || bytes.HasPrefix(trimmedBytes, []byte("data:")) || bytes.HasPrefix(trimmedBytes, []byte("event:")) {
		parsed, sErr := parseGatewaySSEStream(bytes.NewReader(raw), wireProtocol, nil)
		must(sErr)
		sample = parsed.Content
	} else {
		var data M
		check(json.Unmarshal(raw, &data) == nil, "网关返回了非 JSON 内容（请检查地址是否指向了网页前端而非 API 入口）")
		parsed, jErr := parseGatewayJSONResponse(wireProtocol, data, raw)
		must(jErr)
		sample = parsed.Content
		if sample == "" && wireProtocol == "openai-chat" {
			if choices := arr(data["choices"]); len(choices) > 0 {
				sample = str(obj(obj(choices[0])["message"])["reasoning_content"])
			}
		}
	}
	sample = strings.Join(strings.Fields(sample), " ")
	return M{
		"latencyMs": latencyMs,
		"endpoint":  target,
		"model":     model,
		"reply":     cut(sample, 60),
	}
}

func (a *App) probeGateway(ctx context.Context, r M) (p receipt) {
	p.observed = now()
	id := str(r["id"])
	baseURL := strings.TrimSpace(str(r["baseUrl"]))
	wire := first(str(r["wireProtocol"]), "openai-chat")
	model := strings.TrimSpace(str(r["model"]))
	runtimeMode := first(str(r["runtimeMode"]), "builtin")
	customHeaders := str(r["customHeaders"])

	if baseURL == "" {
		p.state = "login"
		p.detail = "请配置 API 地址"
		return
	}
	if runtimeMode == "cli" && a.binary(r) == "" {
		p.state = "missing"
		p.detail = "未找到所选本机 CLI 执行器，请安装或切换为内置执行器"
		return
	}
	key, err := keyStore("read", id, "")
	must(err)
	if key == "" && !yes(r["allowEmptyKey"]) {
		p.state = "login"
		p.detail = "请保存 API 密钥（内网免密网关可开启免密钥连接）"
		return
	}
	if model == "" {
		models, status, fetchErr := fetchGatewayModels(ctx, baseURL, wire, key, customHeaders)
		if fetchErr != nil && (status == 401 || status == 403) {
			p.state = "login"
			p.detail = "API 密钥鉴权未通过，请核对密钥"
			return
		}
		if len(models) > 0 {
			p.detail = fmt.Sprintf("接口已连通（发现 %d 个模型），请选择默认模型", len(models))
		} else {
			p.detail = "请选择或手动添加默认模型"
		}
		p.state = "login"
		return
	}

	buckets, source := fetchGatewayBalance(ctx, str(r["presetId"]), baseURL, key, customHeaders)
	_, status, fetchErr := fetchGatewayModels(ctx, baseURL, wire, key, customHeaders)
	if fetchErr != nil {
		if status == 401 || status == 403 {
			p.state = "login"
			p.detail = fmt.Sprintf("API 密钥鉴权未通过 (HTTP %d)", status)
			return
		}
		// Many corporate reverse-proxies and Anthropic-compatible relays do not expose GET /models (404/405).
		if status != 404 && status != 405 {
			p.state = "offline"
			p.detail = "网关连接异常 · " + fetchErr.Error()
			return
		}
	}
	p.state = "ready"
	p.email = gatewayHost(baseURL) + " · " + model
	p.buckets = buckets
	p.source = source
	modeTag := "内置执行器"
	if runtimeMode == "cli" {
		modeTag = "本机 CLI"
	}
	p.detail = protocolLabel(wire) + " · " + modeTag + " · " + model
	return
}

func slicesEqualUnordered(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	ac := slices.Clone(a)
	bc := slices.Clone(b)
	slices.Sort(ac)
	slices.Sort(bc)
	return slices.Equal(ac, bc)
}
