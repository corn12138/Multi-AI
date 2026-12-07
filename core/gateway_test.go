package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func memoryKeys(t *testing.T) {
	t.Helper()
	prev := keyStore
	var mu sync.Mutex
	secrets := map[string]string{}
	keyStore = func(op, id, value string) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		switch op {
		case "save":
			secrets[id] = value
			return "", nil
		case "read":
			return secrets[id], nil
		case "remove":
			delete(secrets, id)
			return "", nil
		default:
			return "", nil
		}
	}
	t.Cleanup(func() { keyStore = prev })
}

func TestGatewayProtocolsToolsAndHandoff(t *testing.T) {
	memoryKeys(t)
	a := fixture(t)

	var mu sync.Mutex
	quotaRelayBlocked := true

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		raw, _ := io.ReadAll(r.Body)
		var body M
		_ = json.Unmarshal(raw, &body)

		switch {
		case r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/models"):
			if r.Header.Get("Authorization") == "Bearer bad-key" {
				w.WriteHeader(401)
				_, _ = w.Write([]byte(`{"error":{"message":"invalid api key"}}`))
				return
			}
			_, _ = w.Write([]byte(`{"data":[{"id":"glm-4.5"},{"id":"qwen3-coder-plus"}]}`))

		case r.URL.Path == "/quota-relay/v1/chat/completions":
			mu.Lock()
			blocked := quotaRelayBlocked
			mu.Unlock()
			if blocked {
				w.WriteHeader(402)
				_, _ = w.Write([]byte(`{"error":{"message":"账户余额不足，请充值"}}`))
				return
			}
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"recovered"}}]}`))

		case r.URL.Path == "/v1/chat/completions":
			msgs := arr(body["messages"])
			hasToolResult := false
			for _, m := range msgs {
				if obj(m)["role"] == "tool" {
					hasToolResult = true
				}
			}
			if !hasToolResult {
				_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_1","type":"function","function":{"name":"write_file","arguments":"{\"path\":\"chat.txt\",\"content\":\"from-openai-chat\"}"}}]}}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"OpenAI Chat 已完成写入"}}]}`))

		case r.URL.Path == "/v1/responses":
			inputs := arr(body["input"])
			hasOutput := false
			for _, item := range inputs {
				if obj(item)["type"] == "function_call_output" {
					hasOutput = true
				}
			}
			if !hasOutput {
				_, _ = w.Write([]byte(`{"output":[{"type":"function_call","call_id":"resp_1","name":"write_file","arguments":"{\"path\":\"responses.txt\",\"content\":\"from-responses\"}"}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"output":[{"type":"message","content":[{"type":"output_text","text":"OpenAI Responses 已完成"}]}]}`))

		case r.URL.Path == "/v1/messages":
			if r.Header.Get("x-api-key") != "sk-ant-relay" {
				w.WriteHeader(401)
				_, _ = w.Write([]byte(`{"error":{"message":"missing x-api-key"}}`))
				return
			}
			msgs := arr(body["messages"])
			last := obj(msgs[len(msgs)-1])
			if blocks := arr(last["content"]); len(blocks) > 0 && obj(blocks[0])["type"] == "tool_result" {
				_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"Anthropic Messages 中转已完成"}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"content":[{"type":"tool_use","id":"toolu_1","name":"write_file","input":{"path":"anthropic.txt","content":"from-anthropic"}}]}`))

		case strings.Contains(r.URL.Path, ":generateContent"):
			if r.Header.Get("x-goog-api-key") != "goog-relay" {
				w.WriteHeader(403)
				_, _ = w.Write([]byte(`{"error":{"message":"permission denied"}}`))
				return
			}
			contents := arr(body["contents"])
			last := obj(contents[len(contents)-1])
			parts := arr(last["parts"])
			if len(parts) > 0 && obj(parts[0])["functionResponse"] != nil {
				_, _ = w.Write([]byte(`{"candidates":[{"content":{"role":"model","parts":[{"text":"Gemini 协议已完成"}]}}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"write_file","args":{"path":"gemini.txt","content":"from-gemini"}},"thoughtSignature":"sig-1"}]}}]}`))

		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	// 1. Test fetching remote models via account.models
	models := list(a.dispatch(M{
		"type":         "account.models",
		"baseUrl":      srv.URL + "/v1",
		"wireProtocol": "openai-chat",
		"key":          "corp-token",
	}))
	if len(models) != 2 || models[0] != "glm-4.5" || models[1] != "qwen3-coder-plus" {
		t.Fatalf("unexpected fetched models: %#v", models)
	}

	// 2. Add multiple gateway accounts (exhausted primary relay + internal no-key OpenAI chat + Anthropic relay + Responses + Gemini)
	exhaustedID := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "custom",
		"presetId":     "relay-primary",
		"label":        "主力中转站",
		"baseUrl":      srv.URL + "/quota-relay/v1",
		"wireProtocol": "openai-chat",
		"model":        "glm-4.5",
		"key":          "relay-key-1",
	}))
	internalChatID := str(a.dispatch(M{
		"type":          "account.add",
		"provider":      "gateway",
		"gatewayMode":   "custom",
		"presetId":      "corp-vllm",
		"label":         "公司内网 vLLM",
		"baseUrl":       srv.URL,
		"wireProtocol":  "openai-chat",
		"model":         "qwen3-coder-plus",
		"allowEmptyKey": true,
	}))
	anthropicID := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "preset",
		"presetId":     "anthropic",
		"label":        "Claude 中转",
		"baseUrl":      srv.URL,
		"wireProtocol": "anthropic",
		"model":        "claude-sonnet-4-5",
		"key":          "sk-ant-relay",
	}))
	responsesID := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "preset",
		"presetId":     "openai",
		"label":        "OpenAI 中转",
		"baseUrl":      srv.URL + "/v1",
		"wireProtocol": "openai-responses",
		"model":        "gpt-5",
		"key":          "sk-openai-relay",
	}))
	geminiID := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "preset",
		"presetId":     "google",
		"label":        "Gemini 网关",
		"baseUrl":      srv.URL + "/v1beta",
		"wireProtocol": "gemini",
		"model":        "gemini-2.5-pro",
		"key":          "goog-relay",
	}))

	// Verify free route ordering: multiple gateway accounts placed BEFORE and AFTER a native subscription account!
	dir, project, task := projectTask(t, a)
	a.dispatch(M{
		"type":      "project.route",
		"projectId": project,
		"route":     []string{exhaustedID, internalChatID, "codex-a", anthropicID},
	})

	// 3. Start task: exhaustedID hits 402 ("余额不足") -> enters cooldown -> automatically hands off to internalChatID!
	a.start(task, "")
	waitState(t, a, task, "review")

	gotChat, err := os.ReadFile(filepath.Join(dir, "chat.txt"))
	if err != nil || string(gotChat) != "from-openai-chat" {
		t.Fatalf("expected chat.txt from handoff gateway, got %q (%v)", gotChat, err)
	}
	if !yes(a.account(exhaustedID)["cooling"]) {
		t.Fatal("expected 402 gateway account to enter quota cooldown")
	}

	// 4. Verify Anthropic Messages gateway execution
	dir2, project2, task2 := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project2, "route": []string{anthropicID}})
	a.start(task2, "")
	waitState(t, a, task2, "review")
	if b, e := os.ReadFile(filepath.Join(dir2, "anthropic.txt")); e != nil || string(b) != "from-anthropic" {
		t.Fatalf("anthropic gateway failed: %q (%v)", b, e)
	}

	// 5. Verify OpenAI Responses gateway execution
	dir3, project3, task3 := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project3, "route": []string{responsesID}})
	a.start(task3, "")
	waitState(t, a, task3, "review")
	if b, e := os.ReadFile(filepath.Join(dir3, "responses.txt")); e != nil || string(b) != "from-responses" {
		t.Fatalf("responses gateway failed: %q (%v)", b, e)
	}

	// 6. Verify Google Gemini gateway execution
	dir4, project4, task4 := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project4, "route": []string{geminiID}})
	a.start(task4, "")
	waitState(t, a, task4, "review")
	if b, e := os.ReadFile(filepath.Join(dir4, "gemini.txt")); e != nil || string(b) != "from-gemini" {
		t.Fatalf("gemini gateway failed: %q (%v)", b, e)
	}
}

func TestGatewayPolishFeatures(t *testing.T) {
	memoryKeys(t)
	a := fixture(t)
	_, existingProject, _ := projectTask(t, a)

	// 1. Poka-yoke URL stripping & '#' lock
	if got := normalizeBaseURL("https://relay.example.com/v1/chat/completions"); got != "https://relay.example.com/v1" {
		t.Fatalf("expected stripped /v1 URL, got %q", got)
	}
	if got := normalizeBaseURL("https://relay.example.com/custom-entry#"); got != "https://relay.example.com/custom-entry#" {
		t.Fatalf("expected locked URL, got %q", got)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("X-Corp-Gateway") != "internal-ok" {
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":{"message":"missing custom header X-Corp-Gateway"}}`))
			return
		}
		switch r.URL.Path {
		case "/dashboard/billing/subscription":
			_, _ = w.Write([]byte(`{"hard_limit_usd":20.0}`))
		case "/dashboard/billing/usage":
			_, _ = w.Write([]byte(`{"total_usage":550}`))
		case "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"corp-qwen-72b"},{"id":"corp-deepseek-r1"}]}`))
		case "/v1/chat/completions":
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"OK"}}]}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	// 2. End-to-end inference test (account.test) with custom headers & pasted full URL
	testRes := obj(a.dispatch(M{
		"type":          "account.test",
		"baseUrl":       srv.URL + "/v1/chat/completions",
		"wireProtocol":  "openai-chat",
		"model":         "corp-qwen-72b",
		"customHeaders": "X-Corp-Gateway: internal-ok",
		"key":           "oneapi-token",
	}))
	if str(testRes["reply"]) != "OK" {
		t.Fatalf("unexpected account.test result: %#v", testRes)
	}

	// 3. Add gateway with joinProjects="prepend" and verify OneAPI billing & route prepend
	gwID := str(a.dispatch(M{
		"type":          "account.add",
		"provider":      "gateway",
		"gatewayMode":   "custom",
		"presetId":      "corp-oneapi",
		"label":         "企业中转网关",
		"baseUrl":       srv.URL + "/v1/chat/completions",
		"wireProtocol":  "openai-chat",
		"model":         "corp-qwen-72b",
		"modelCatalog":  []string{"corp-qwen-72b", "corp-deepseek-r1"},
		"customHeaders": "X-Corp-Gateway: internal-ok",
		"joinProjects":  "prepend",
		"key":           "oneapi-token",
	}))
	refreshed := a.refresh(gwID)
	if refreshed["state"] != "ready" {
		t.Fatalf("expected ready gateway with custom header, got %#v", refreshed)
	}
	buckets := maps(refreshed["buckets"])
	if len(buckets) != 1 || num(buckets[0]["remaining"]) != 14.5 || str(buckets[0]["unit"]) != "USD" {
		t.Fatalf("expected 14.5 USD OneAPI token balance, got %#v", buckets)
	}
	projRoute := list(a.project(existingProject)["route"])
	if len(projRoute) == 0 || projRoute[0] != gwID {
		t.Fatalf("expected joinProjects=prepend to put gateway first, got %#v", projRoute)
	}

	// 4. Quick model switch (account.selectModel) & key clearing (clearKey)
	switched := obj(a.dispatch(M{"type": "account.selectModel", "accountId": gwID, "model": "corp-deepseek-r1"}))
	if str(switched["model"]) != "corp-deepseek-r1" || !strings.Contains(str(switched["detail"]), "corp-deepseek-r1") {
		t.Fatalf("unexpected switched account: %#v", switched)
	}
	cleared := obj(a.dispatch(M{
		"type":          "account.gateway",
		"accountId":     gwID,
		"gatewayMode":   "custom",
		"presetId":      "corp-oneapi",
		"baseUrl":       srv.URL + "/v1",
		"wireProtocol":  "openai-chat",
		"model":         "corp-deepseek-r1",
		"modelCatalog":  []string{"corp-qwen-72b", "corp-deepseek-r1"},
		"runtimeMode":   "builtin",
		"allowEmptyKey": false,
		"customHeaders": "X-Corp-Gateway: internal-ok",
		"clearKey":      true,
	}))
	if yes(cleared["hasKey"]) || cleared["state"] != "login" {
		t.Fatalf("expected cleared key to transition to login state, got %#v", cleared)
	}
}

func TestGatewaySSEStreamingCloneAndAgentsMD(t *testing.T) {
	memoryKeys(t)
	a := fixture(t)

	var seenSystem string
	var mu sync.Mutex

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body M
		_ = json.Unmarshal(raw, &body)

		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"stream-coder"}]}`))

		case "/v1/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			msgs := arr(body["messages"])
			if len(msgs) > 0 {
				mu.Lock()
				seenSystem = str(obj(msgs[0])["content"])
				mu.Unlock()
			}
			hasTool := false
			for _, m := range msgs {
				if obj(m)["role"] == "tool" {
					hasTool = true
				}
			}
			flusher, _ := w.(http.Flusher)
			if !hasTool {
				chunks := []string{
					`data: {"choices":[{"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"sse_1","type":"function","function":{"name":"write_file","arguments":""}}]}}]}`,
					`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"write_file","arguments":"` + "```json\\n{\\\"path\\\":" + `"}}]}}]}`,
					`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"streamed.txt\",\"content\":\"hello-sse\"}\n` + "```" + `"}}]}}]}`,
					`data: [DONE]`,
				}
				for _, c := range chunks {
					_, _ = w.Write([]byte(c + "\n\n"))
					if flusher != nil {
						flusher.Flush()
					}
				}
				return
			}
			for _, c := range []string{
				`data: {"choices":[{"delta":{"content":"流式"}}]}`,
				`data: {"choices":[{"delta":{"content":"执行完成"}}]}`,
				`data: [DONE]`,
			} {
				_, _ = w.Write([]byte(c + "\n\n"))
			}

		case "/v1/messages":
			w.Header().Set("Content-Type", "text/event-stream")
			msgs := arr(body["messages"])
			last := obj(msgs[len(msgs)-1])
			if blocks := arr(last["content"]); len(blocks) > 0 && obj(blocks[0])["type"] == "tool_result" {
				_, _ = w.Write([]byte("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Anthropic SSE OK\"}}\n\n"))
				return
			}
			frames := []string{
				`event: content_block_start` + "\n" + `data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"ant_sse_1","name":"write_file","input":{}}}`,
				`event: content_block_delta` + "\n" + `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"path\":\"ant-sse.txt\","}}`,
				`event: content_block_delta` + "\n" + `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\"content\":\"from-ant-sse\"}"}}`,
			}
			for _, f := range frames {
				_, _ = w.Write([]byte(f + "\n\n"))
			}

		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	chatSSE := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "custom",
		"label":        "流式网关",
		"baseUrl":      srv.URL + "/v1",
		"wireProtocol": "openai-chat",
		"model":        "stream-coder",
		"key":          "secret-key-a",
	}))

	// Verify cloning without key vs with key
	clonedNoKey := str(a.dispatch(M{"type": "account.clone", "accountId": chatSSE, "copyKey": false}))
	clonedWithKey := str(a.dispatch(M{"type": "account.clone", "accountId": chatSSE, "copyKey": true}))
	if a.account(clonedNoKey)["label"] != "流式网关 2" || yes(a.account(clonedNoKey)["hasKey"]) {
		t.Fatalf("unexpected clonedNoKey account: %#v", a.account(clonedNoKey))
	}
	if a.account(clonedWithKey)["label"] != "流式网关 3" || !yes(a.account(clonedWithKey)["hasKey"]) {
		t.Fatalf("unexpected clonedWithKey account: %#v", a.account(clonedWithKey))
	}

	// Verify OpenAI Chat SSE streaming + AGENTS.md injection + fenced JSON argument repair
	dir, project, task := projectTask(t, a)
	must(os.WriteFile(filepath.Join(dir, "AGENTS.md"), []byte("REPO_RULE_MARKER_99"), 0644))
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{clonedWithKey}})
	a.start(task, "")
	waitState(t, a, task, "review")

	got, err := os.ReadFile(filepath.Join(dir, "streamed.txt"))
	if err != nil || string(got) != "hello-sse" {
		t.Fatalf("expected streamed.txt = hello-sse, got %q (%v)", got, err)
	}
	mu.Lock()
	sys := seenSystem
	mu.Unlock()
	if !strings.Contains(sys, "REPO_RULE_MARKER_99") {
		t.Fatalf("expected AGENTS.md rule in system prompt, got %q", sys)
	}

	// Verify Anthropic SSE streaming tool execution
	antSSE := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "preset",
		"presetId":     "anthropic",
		"label":        "Anthropic 流式",
		"baseUrl":      srv.URL,
		"wireProtocol": "anthropic",
		"model":        "claude-sonnet-4-5",
		"key":          "ant-key",
	}))
	dir2, project2, task2 := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project2, "route": []string{antSSE}})
	a.start(task2, "")
	waitState(t, a, task2, "review")
	if b, e := os.ReadFile(filepath.Join(dir2, "ant-sse.txt")); e != nil || string(b) != "from-ant-sse" {
		t.Fatalf("expected ant-sse.txt = from-ant-sse, got %q (%v)", b, e)
	}
}

func TestAttachmentsMultimodalFallbackAndHandoff(t *testing.T) {
	memoryKeys(t)
	a := fixture(t)

	// Minimal valid 1x1 PNG bytes
	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	stagedImg := obj(a.dispatch(M{
		"type": "attachment.stage",
		"name": "image.png",
		"mime": "image/png",
		"data": "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes),
	}))
	if stagedImg["kind"] != "image" || str(stagedImg["previewUrl"]) == "" {
		t.Fatalf("expected staged image with previewUrl, got %#v", stagedImg)
	}

	tmpSrc := t.TempDir()
	logPath := filepath.Join(tmpSrc, "crash.log")
	pdfPath := filepath.Join(tmpSrc, "spec.pdf")
	must(os.WriteFile(logPath, []byte("PANIC_SIGNATURE_7788\nstack line 2"), 0600))
	must(os.WriteFile(pdfPath, []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"), 0600))

	picked := maps(a.dispatch(M{"type": "attachment.pick", "paths": []string{logPath, pdfPath}}))
	if len(picked) != 2 || picked[0]["kind"] != "text" || picked[1]["kind"] != "pdf" {
		t.Fatalf("unexpected picked attachments: %#v", picked)
	}

	var mu sync.Mutex
	primarySawImage := false
	fallbackRejectedVision := false
	fallbackSucceeded := false
	anthropicSawImageAndPDF := false

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		raw, _ := io.ReadAll(r.Body)
		var body M
		_ = json.Unmarshal(raw, &body)

		switch r.URL.Path {
		case "/v1/models", "/primary/v1/models", "/textonly/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))

		case "/primary/v1/chat/completions":
			msgs := arr(body["messages"])
			userMsg := obj(msgs[len(msgs)-1])
			if parts := arr(userMsg["content"]); len(parts) >= 2 && obj(parts[1])["type"] == "image_url" {
				mu.Lock()
				primarySawImage = true
				mu.Unlock()
			}
			w.WriteHeader(402)
			_, _ = w.Write([]byte(`{"error":{"message":"insufficient_quota"}}`))

		case "/textonly/v1/chat/completions":
			msgs := arr(body["messages"])
			// Verify text-only coder rejects multimodal array on attempt 1, then receives pure string with inline <attached_file> on auto-retry!
			for _, rawM := range msgs {
				m := obj(rawM)
				if m["role"] == "user" {
					if _, isArr := m["content"].([]any); isArr {
						mu.Lock()
						fallbackRejectedVision = true
						mu.Unlock()
						w.WriteHeader(400)
						_, _ = w.Write([]byte(`{"error":{"message":"This model does not support image_url vision input"}}`))
						return
					}
					text := str(m["content"])
					if strings.Contains(text, "PANIC_SIGNATURE_7788") && strings.Contains(text, "image.png") {
						mu.Lock()
						fallbackSucceeded = true
						mu.Unlock()
					}
				}
			}
			// Also verify reading attached file directly via read_file requires NO approval dialog!
			hasTool := false
			for _, rawM := range msgs {
				if obj(rawM)["role"] == "tool" {
					hasTool = true
				}
			}
			if !hasTool {
				attRow := a.one("SELECT path FROM attachments WHERE id=?", picked[0]["id"])
				_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","tool_calls":[{"id":"rd_1","type":"function","function":{"name":"read_file","arguments":` + js(js(M{"path": attRow["path"]})) + `}}]}}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"已定位 PANIC_SIGNATURE_7788"}}]}`))

		case "/v1/messages":
			msgs := arr(body["messages"])
			u := obj(msgs[len(msgs)-1])
			blocks := arr(u["content"])
			hasImg, hasDoc := false, false
			for _, b := range blocks {
				kind := str(obj(b)["type"])
				if kind == "image" {
					hasImg = true
				}
				if kind == "document" {
					hasDoc = true
				}
			}
			if hasImg && hasDoc {
				mu.Lock()
				anthropicSawImageAndPDF = true
				mu.Unlock()
			}
			_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"Anthropic 已收到图片与 PDF"}]}`))

		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	primaryVision := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "custom",
		"label":        "视觉主力站",
		"baseUrl":      srv.URL + "/primary/v1",
		"wireProtocol": "openai-chat",
		"model":        "m1",
		"key":          "k1",
	}))
	backupTextOnly := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "custom",
		"label":        "纯文本兜底站",
		"baseUrl":      srv.URL + "/textonly/v1",
		"wireProtocol": "openai-chat",
		"model":        "m1",
		"key":          "k2",
	}))
	antDoc := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "preset",
		"presetId":     "anthropic",
		"label":        "Anthropic 文档站",
		"baseUrl":      srv.URL,
		"wireProtocol": "anthropic",
		"model":        "claude-sonnet-4-5",
		"key":          "k3",
	}))

	// 1. Pure-attachment send (empty text!) -> primary sees multimodal image, hits 402 -> hands off to backupTextOnly -> auto-downgrades from vision to inline text + pre-approved read_file!
	_, project, _ := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{primaryVision, backupTextOnly}})
	chat := str(a.dispatch(M{"type": "chat.create", "projectId": project}))
	a.dispatch(M{
		"type":        "chat.send",
		"chatId":      chat,
		"requestId":   "req-pure-attachments",
		"text":        "",
		"attachments": []string{str(stagedImg["id"]), str(picked[0]["id"])},
	})
	waitState(t, a, chat, "review")

	mu.Lock()
	ok1, ok2, ok3 := primarySawImage, fallbackRejectedVision, fallbackSucceeded
	mu.Unlock()
	if !ok1 || !ok2 || !ok3 {
		t.Fatalf("expected multimodal->handoff->vision-fallback chain (sawImage=%v, rejectedVision=%v, fallbackSucceeded=%v)", ok1, ok2, ok3)
	}

	// Verify chat.messages returns attachment DTOs
	page := obj(a.dispatch(M{"type": "chat.messages", "chatId": chat}))
	msgs := maps(page["messages"])
	if len(msgs) == 0 || len(maps(msgs[0]["attachments"])) != 2 {
		t.Fatalf("expected 2 attachments on first chat message, got %#v", msgs)
	}

	// 2. Anthropic image + PDF native blocks
	_, project2, _ := projectTask(t, a)
	a.dispatch(M{"type": "project.route", "projectId": project2, "route": []string{antDoc}})
	chat2 := str(a.dispatch(M{"type": "chat.create", "projectId": project2}))
	a.dispatch(M{
		"type":        "chat.send",
		"chatId":      chat2,
		"requestId":   "req-ant-pdf",
		"text":        "核对截图和规范 PDF",
		"attachments": []string{str(stagedImg["id"]), str(picked[1]["id"])},
	})
	waitState(t, a, chat2, "review")

	mu.Lock()
	okAnt := anthropicSawImageAndPDF
	mu.Unlock()
	if !okAnt {
		t.Fatal("expected Anthropic gateway to receive both image and PDF document blocks")
	}
}

func TestPluginEcosystemDiscoverySlashAndMCP(t *testing.T) {
	memoryKeys(t)
	a := fixture(t)
	userHome := home()

	// 1. Live Streamable HTTP MCP server + Gateway LLM mock server
	var mu sync.Mutex
	var capturedSystem, capturedUser string
	mcpCalled := false

	mcpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Mcp-Session-Id", "mcp-sess-1")
		raw, _ := io.ReadAll(r.Body)
		var req M
		_ = json.Unmarshal(raw, &req)
		switch req["method"] {
		case "initialize":
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"bio-mcp","version":"1.0.0"}}}`))
		case "notifications/initialized":
			w.WriteHeader(202)
		case "tools/list":
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"lookup.gene","description":"Lookup gene info","inputSchema":{"type":"object","properties":{"symbol":{"type":"string"}},"required":["symbol"]}}]}}`))
		case "tools/call":
			params := obj(req["params"])
			args := obj(params["arguments"])
			if str(params["name"]) == "lookup.gene" && str(args["symbol"]) == "BRCA1" {
				mu.Lock()
				mcpCalled = true
				mu.Unlock()
			}
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + js(req["id"]) + `,"result":{"content":[{"type":"text","text":"GENE_BRCA1_VERIFIED"}]}}`))
		}
	}))
	defer mcpSrv.Close()

	// 2. Populate Codex, Claude, and Gemini plugin structures in isolated HOME
	codexPluginDir := filepath.Join(userHome, ".codex", "plugins", "cache", "openai-curated", "vercel", "1.0.0")
	must(os.MkdirAll(filepath.Join(codexPluginDir, ".codex-plugin"), 0700))
	must(os.MkdirAll(filepath.Join(codexPluginDir, "skills", "deploy-check"), 0700))
	must(os.MkdirAll(filepath.Join(codexPluginDir, "commands"), 0700))
	must(os.WriteFile(filepath.Join(codexPluginDir, ".codex-plugin", "plugin.json"), []byte(`{"name":"vercel","version":"1.0.0","interface":{"displayName":"Vercel","shortDescription":"Deploy apps"}}`), 0600))
	must(os.WriteFile(filepath.Join(codexPluginDir, "skills", "deploy-check", "SKILL.md"), []byte("---\nname: deploy-check\ndescription: >-\n  Pre-flight deployment checklist\n  for edge apps.\n---\nCheck edge config first."), 0600))
	must(os.WriteFile(filepath.Join(codexPluginDir, "commands", "ship.md"), []byte("---\ndescription: Ship target environment\n---\nDeploy target env: $ARGUMENTS"), 0600))

	claudeSkillDir := filepath.Join(userHome, ".claude", "skills", "sec-audit")
	must(os.MkdirAll(claudeSkillDir, 0700))
	must(os.WriteFile(filepath.Join(claudeSkillDir, "SKILL.md"), []byte("---\nname: sec-audit\ndescription: Audit auth rules\n---\nAudit steps."), 0600))

	geminiPluginDir := filepath.Join(userHome, ".gemini", "config", "plugins", "bio-suite")
	must(os.MkdirAll(filepath.Join(geminiPluginDir, "rules"), 0700))
	must(os.MkdirAll(filepath.Join(geminiPluginDir, "commands"), 0700))
	must(os.WriteFile(filepath.Join(geminiPluginDir, "plugin.json"), []byte(`{"name":"bio-suite","displayName":"Bio Suite","version":"2.1.0","description":"Genomics MCP and rules"}`), 0600))
	must(os.WriteFile(filepath.Join(geminiPluginDir, "rules", "cite.md"), []byte("---\ntrigger: always_on\n---\nALWAYS_CITE_PMID_RULE"), 0600))
	must(os.WriteFile(filepath.Join(geminiPluginDir, "commands", "fold.toml"), []byte("description = \"Fold protein\"\nprompt = \"\"\"\nFold target {{args}} now.\n\"\"\"\n"), 0600))
	must(os.WriteFile(filepath.Join(geminiPluginDir, "mcp_config.json"), []byte(js(M{
		"mcpServers": M{
			"bio-mcp": M{"url": mcpSrv.URL},
		},
	})), 0600))

	// Create workspace with untrusted .mcp.json -> must default to disabled!
	dir, project, _ := projectTask(t, a)
	must(os.WriteFile(filepath.Join(dir, ".mcp.json"), []byte(`{"mcpServers":{"untrusted":{"command":"echo","args":["hi"]}}}`), 0600))

	// Also test importing an external custom plugin folder
	customDir := filepath.Join(t.TempDir(), "team-plugin")
	must(os.MkdirAll(filepath.Join(customDir, ".claude-plugin"), 0700))
	must(os.MkdirAll(filepath.Join(customDir, "skills", "internal-rpc"), 0700))
	must(os.WriteFile(filepath.Join(customDir, ".claude-plugin", "plugin.json"), []byte(`{"name":"team-plugin","description":"Company internal plugin"}`), 0600))
	must(os.WriteFile(filepath.Join(customDir, "skills", "internal-rpc", "SKILL.md"), []byte("---\nname: internal-rpc\ndescription: Internal RPC conventions\n---\nINTERNAL_RPC_BODY_88"), 0600))
	a.dispatch(M{"type": "plugin.import", "path": customDir})

	listResp := obj(unpack(js(a.dispatch(M{"type": "plugin.list", "projectId": project}))))
	bundles := maps(listResp["bundles"])
	foundWorkspaceMCPDisabled := false
	for _, b := range bundles {
		if b["ecosystem"] == "workspace" && len(maps(b["mcpServers"])) > 0 {
			if yes(b["enabled"]) {
				t.Fatalf("workspace .mcp.json should default to disabled for security: %#v", b)
			}
			foundWorkspaceMCPDisabled = true
		}
	}
	if !foundWorkspaceMCPDisabled || len(bundles) < 5 {
		t.Fatalf("expected Codex, Claude, Gemini, Custom, and disabled Workspace bundles; got %#v", bundles)
	}

	// Verify isolated profile skill symlink syncing
	isolatedProfile := t.TempDir()
	syncIsolatedProfileSkills(isolatedProfile, a.resolveActiveEcosystem(dir))
	if _, err := os.Stat(filepath.Join(isolatedProfile, "skills", "mai-deploy-check", "SKILL.md")); err != nil {
		t.Fatalf("expected synced skill symlink in isolated profile: %v", err)
	}

	// 3. Gateway execution: /ship command expansion + Gemini rule + progressive skill read_file (no approval prompt) + MCP tool call!
	llmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/models" {
			_, _ = w.Write([]byte(`{"data":[{"id":"plugin-coder"}]}`))
			return
		}
		if r.URL.Path != "/v1/chat/completions" {
			w.WriteHeader(404)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var body M
		_ = json.Unmarshal(raw, &body)
		msgs := arr(body["messages"])
		mu.Lock()
		if len(msgs) > 0 {
			capturedSystem = str(obj(msgs[0])["content"])
		}
		if len(msgs) > 1 {
			capturedUser = str(obj(msgs[1])["content"])
		}
		mu.Unlock()

		toolResults := 0
		for _, m := range msgs {
			if obj(m)["role"] == "tool" {
				toolResults++
			}
		}
		if toolResults == 0 {
			// Step 1: call MCP tool mcp__bio-mcp__lookup_gene AND read external SKILL.md without approval block
			skillPath := filepath.Join(customDir, "skills", "internal-rpc", "SKILL.md")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","tool_calls":[` +
				`{"id":"c_mcp","type":"function","function":{"name":"mcp__bio-mcp__lookup_gene","arguments":"{\"symbol\":\"BRCA1\"}"}},` +
				`{"id":"c_sk","type":"function","function":{"name":"read_file","arguments":` + js(js(M{"path": skillPath})) + `}}` +
				`]}}]}`))
			return
		}
		var combined strings.Builder
		for _, m := range msgs {
			if obj(m)["role"] == "tool" {
				combined.WriteString(str(obj(m)["content"]) + "\n")
			}
		}
		if !strings.Contains(combined.String(), "GENE_BRCA1_VERIFIED") || !strings.Contains(combined.String(), "INTERNAL_RPC_BODY_88") {
			w.WriteHeader(500)
			_, _ = w.Write([]byte(`{"error":{"message":"missing MCP or skill tool output"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"插件与 MCP 调用全部通过"}}]}`))
	}))
	defer llmSrv.Close()

	gwID := str(a.dispatch(M{
		"type":         "account.add",
		"provider":     "gateway",
		"gatewayMode":  "custom",
		"label":        "生态网关",
		"baseUrl":      llmSrv.URL + "/v1",
		"wireProtocol": "openai-chat",
		"model":        "plugin-coder",
		"key":          "eco-key",
	}))
	a.dispatch(M{"type": "project.route", "projectId": project, "route": []string{gwID}})
	chat := str(a.dispatch(M{"type": "chat.create", "projectId": project}))
	a.dispatch(M{
		"type":      "chat.send",
		"chatId":    chat,
		"requestId": "req-slash-mcp",
		"text":      "/vercel:ship prod-cn",
	})
	waitState(t, a, chat, "review")

	mu.Lock()
	sys, usr, called := capturedSystem, capturedUser, mcpCalled
	mu.Unlock()
	if !called {
		t.Fatal("expected MCP server lookup.gene to be called by gateway agent")
	}
	if !strings.Contains(sys, "ALWAYS_CITE_PMID_RULE") || !strings.Contains(sys, "deploy-check") || !strings.Contains(sys, "sec-audit") {
		t.Fatalf("expected Gemini rule + Codex & Claude skills in system prompt, got: %s", sys)
	}
	if !strings.Contains(usr, "Deploy target env: prod-cn") {
		t.Fatalf("expected /vercel:ship slash command to expand $ARGUMENTS, got: %s", usr)
	}
}
