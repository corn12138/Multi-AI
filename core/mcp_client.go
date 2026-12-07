package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type mcpBoundTool struct {
	SyntheticName string
	ServerName    string
	OriginalName  string
	Spec          gatewayToolSpec
	callFn        func(ctx context.Context, args M) (string, error)
}

type mcpHub struct {
	tools   map[string]mcpBoundTool
	ordered []gatewayToolSpec
	closers []func()
}

func sanitizeMCPIdent(s string, maxLen int) string {
	out := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			return r
		}
		return '_'
	}, strings.TrimSpace(s))
	out = strings.Trim(out, "_")
	if out == "" {
		out = "tool"
	}
	if len(out) > maxLen {
		out = out[:maxLen]
	}
	return out
}

func normalizeMCPSchema(raw any) M {
	schema := obj(raw)
	if len(schema) == 0 {
		return M{"type": "object", "properties": M{}}
	}
	out := M{"type": "object"}
	if props := obj(schema["properties"]); props != nil {
		out["properties"] = props
	} else {
		out["properties"] = M{}
	}
	if req := arr(schema["required"]); len(req) > 0 {
		out["required"] = req
	}
	return out
}

func formatMCPCallResult(res M) string {
	var parts []string
	for _, rawItem := range arr(res["content"]) {
		item := obj(rawItem)
		switch item["type"] {
		case "text":
			if t := str(item["text"]); t != "" {
				parts = append(parts, t)
			}
		case "resource":
			resObj := obj(item["resource"])
			if t := str(resObj["text"]); t != "" {
				parts = append(parts, t)
			}
		default:
			parts = append(parts, js(item))
		}
	}
	out := strings.TrimSpace(strings.Join(parts, "\n"))
	if out == "" {
		out = js(res)
	}
	if yes(res["isError"]) {
		return "MCP 工具返回错误:\n" + cut(out, 12000)
	}
	return cut(out, 16000)
}

func connectStdioMCPServer(ctx context.Context, srv mcpServerSpec, workdir string) ([]mcpBoundTool, func(), error) {
	env := os.Environ()
	for k, v := range srv.Env {
		env = append(env, k+"="+v)
	}
	cwd := first(srv.Cwd, workdir)
	var w *wire
	err := try(func() {
		w = openWire(ctx, srv.Command, srv.Args, env, cwd)
	})
	if err != nil || w == nil {
		return nil, nil, firstErr(err, fmt.Errorf("无法启动 MCP 进程"))
	}
	var mu sync.Mutex
	closed := false
	closeFn := func() {
		mu.Lock()
		if closed {
			mu.Unlock()
			return
		}
		closed = true
		mu.Unlock()
		w.stop()
	}

	var listRes M
	initErr := try(func() {
		_ = w.rpc("initialize", M{
			"protocolVersion": "2024-11-05",
			"capabilities":    M{},
			"clientInfo":      M{"name": "multi-ai", "version": "0.3.1"},
		}, 8*time.Second)
		w.send(M{"jsonrpc": "2.0", "method": "notifications/initialized"})
		listRes = w.rpc("tools/list", M{}, 8*time.Second)
	})
	if initErr != nil {
		closeFn()
		return nil, nil, initErr
	}

	var bound []mcpBoundTool
	srvPrefix := sanitizeMCPIdent(srv.Name, 22)
	for _, rawT := range arr(listRes["tools"]) {
		tObj := obj(rawT)
		origName := strings.TrimSpace(str(tObj["name"]))
		if origName == "" {
			continue
		}
		synName := "mcp__" + srvPrefix + "__" + sanitizeMCPIdent(origName, 34)
		desc := fmt.Sprintf("[MCP %s] %s", srv.Name, first(str(tObj["description"]), origName))
		schema := normalizeMCPSchema(firstValue(tObj["inputSchema"], tObj["parameters"]))
		toolNameCopy := origName
		bound = append(bound, mcpBoundTool{
			SyntheticName: synName,
			ServerName:    srv.Name,
			OriginalName:  origName,
			Spec: gatewayToolSpec{
				Name:        synName,
				Description: cut(desc, 500),
				Parameters:  schema,
			},
			callFn: func(callCtx context.Context, args M) (string, error) {
				mu.Lock()
				defer mu.Unlock()
				if closed {
					return "", fmt.Errorf("MCP 服务已关闭")
				}
				var res M
				cErr := try(func() {
					res = w.rpc("tools/call", M{"name": toolNameCopy, "arguments": args}, 60*time.Second)
				})
				if cErr != nil {
					return "", cErr
				}
				return formatMCPCallResult(res), nil
			},
		})
	}
	return bound, closeFn, nil
}

func mcpHTTPRequest(ctx context.Context, endpoint string, headers map[string]string, sessionID *string, payload M, timeout time.Duration) (M, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, "POST", endpoint, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if sessionID != nil && *sessionID != "" {
		req.Header.Set("Mcp-Session-Id", *sessionID)
	}
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if sid := strings.TrimSpace(resp.Header.Get("Mcp-Session-Id")); sid != "" && sessionID != nil {
		*sessionID = sid
	}
	if resp.StatusCode == 202 || resp.StatusCode == 204 {
		return M{}, nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("MCP HTTP %d", resp.StatusCode)
	}
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "text/event-stream") || bytes.HasPrefix(bytes.TrimSpace(raw), []byte("data:")) || bytes.HasPrefix(bytes.TrimSpace(raw), []byte("event:")) {
		sc := bufio.NewScanner(bytes.NewReader(raw))
		sc.Buffer(make([]byte, 16384), 4<<20)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if after, ok := strings.CutPrefix(line, "data:"); ok {
				var msg M
				if json.Unmarshal([]byte(strings.TrimSpace(after)), &msg) == nil && (msg["result"] != nil || msg["error"] != nil) {
					if msg["error"] != nil {
						return nil, fmt.Errorf("%s", js(msg["error"]))
					}
					return obj(msg["result"]), nil
				}
			}
		}
		return nil, fmt.Errorf("MCP SSE 未返回有效结果")
	}
	var msg M
	if json.Unmarshal(raw, &msg) != nil {
		return nil, fmt.Errorf("MCP JSON 解析失败")
	}
	if msg["error"] != nil {
		return nil, fmt.Errorf("%s", js(msg["error"]))
	}
	return obj(msg["result"]), nil
}

func connectHTTPMCPServer(ctx context.Context, srv mcpServerSpec) ([]mcpBoundTool, error) {
	var sessionID string
	var mu sync.Mutex
	_, err := mcpHTTPRequest(ctx, srv.URL, srv.Headers, &sessionID, M{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": M{
			"protocolVersion": "2024-11-05",
			"capabilities":    M{},
			"clientInfo":      M{"name": "multi-ai", "version": "0.3.1"},
		},
	}, 8*time.Second)
	if err != nil {
		return nil, err
	}
	_, _ = mcpHTTPRequest(ctx, srv.URL, srv.Headers, &sessionID, M{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	}, 4*time.Second)
	listRes, err := mcpHTTPRequest(ctx, srv.URL, srv.Headers, &sessionID, M{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
		"params":  M{},
	}, 8*time.Second)
	if err != nil {
		return nil, err
	}

	var bound []mcpBoundTool
	seq := 10
	srvPrefix := sanitizeMCPIdent(srv.Name, 22)
	for _, rawT := range arr(listRes["tools"]) {
		tObj := obj(rawT)
		origName := strings.TrimSpace(str(tObj["name"]))
		if origName == "" {
			continue
		}
		synName := "mcp__" + srvPrefix + "__" + sanitizeMCPIdent(origName, 34)
		desc := fmt.Sprintf("[MCP %s] %s", srv.Name, first(str(tObj["description"]), origName))
		schema := normalizeMCPSchema(firstValue(tObj["inputSchema"], tObj["parameters"]))
		toolNameCopy := origName
		bound = append(bound, mcpBoundTool{
			SyntheticName: synName,
			ServerName:    srv.Name,
			OriginalName:  origName,
			Spec: gatewayToolSpec{
				Name:        synName,
				Description: cut(desc, 500),
				Parameters:  schema,
			},
			callFn: func(callCtx context.Context, args M) (string, error) {
				mu.Lock()
				seq++
				reqID := seq
				sid := sessionID
				mu.Unlock()
				res, cErr := mcpHTTPRequest(callCtx, srv.URL, srv.Headers, &sid, M{
					"jsonrpc": "2.0",
					"id":      reqID,
					"method":  "tools/call",
					"params":  M{"name": toolNameCopy, "arguments": args},
				}, 60*time.Second)
				if cErr != nil {
					return "", cErr
				}
				return formatMCPCallResult(res), nil
			},
		})
	}
	return bound, nil
}

func firstErr(a, b error) error {
	if a != nil {
		return a
	}
	return b
}

func openMCPHub(ctx context.Context, servers []mcpServerSpec, workdir string) *mcpHub {
	hub := &mcpHub{tools: map[string]mcpBoundTool{}}
	if len(servers) == 0 {
		return hub
	}
	limit := min(12, len(servers))
	type serverResult struct {
		tools   []mcpBoundTool
		closeFn func()
	}
	results := make([]serverResult, limit)
	var wg sync.WaitGroup
	for i := 0; i < limit; i++ {
		wg.Add(1)
		go func(idx int, spec mcpServerSpec) {
			defer wg.Done()
			if spec.Transport == "stdio" && spec.Command != "" {
				tools, closeFn, err := connectStdioMCPServer(ctx, spec, workdir)
				if err == nil {
					results[idx] = serverResult{tools: tools, closeFn: closeFn}
				}
			} else if spec.Transport == "http" && spec.URL != "" {
				tools, err := connectHTTPMCPServer(ctx, spec)
				if err == nil {
					results[idx] = serverResult{tools: tools}
				}
			}
		}(i, servers[i])
	}
	wg.Wait()

	for _, r := range results {
		if r.closeFn != nil {
			hub.closers = append(hub.closers, r.closeFn)
		}
		for _, t := range r.tools {
			if len(hub.ordered) >= 64 {
				break
			}
			name := t.SyntheticName
			if _, clash := hub.tools[name]; clash {
				continue
			}
			hub.tools[name] = t
			hub.ordered = append(hub.ordered, t.Spec)
		}
	}
	return hub
}

func (h *mcpHub) close() {
	for _, fn := range h.closers {
		fn()
	}
	h.closers = nil
}

func (h *mcpHub) has(name string) bool {
	if h == nil {
		return false
	}
	_, ok := h.tools[name]
	return ok
}

func (h *mcpHub) call(ctx context.Context, name string, args M) string {
	t, ok := h.tools[name]
	if !ok {
		return "未知的 MCP 工具: " + name
	}
	out, err := t.callFn(ctx, args)
	if err != nil {
		return "调用 MCP 工具失败 (" + t.ServerName + "/" + t.OriginalName + "): " + cut(safe(err.Error()), 1200)
	}
	return out
}
