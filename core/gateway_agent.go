package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

type gatewayToolCall struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Arguments  string `json:"arguments"`
	ThoughtSig string `json:"thoughtSig,omitempty"`
}

type gatewayMessage struct {
	Role        string              `json:"role"`
	Content     string              `json:"content,omitempty"`
	Attachments []gatewayAttachment `json:"attachments,omitempty"`
	ToolCalls   []gatewayToolCall   `json:"toolCalls,omitempty"`
	ToolCallID  string              `json:"toolCallId,omitempty"`
	Name        string              `json:"name,omitempty"`
}

type gatewayToolSpec struct {
	Name        string
	Description string
	Parameters  M
}

var gatewayTools = []gatewayToolSpec{
	{
		Name:        "list_files",
		Description: "List files and directories inside the project workspace.",
		Parameters: M{
			"type": "object",
			"properties": M{
				"path":      M{"type": "string", "description": "Relative directory path (defaults to '.')"},
				"max_depth": M{"type": "integer", "description": "Maximum directory depth (1-5, default 3)"},
			},
		},
	},
	{
		Name:        "search_files",
		Description: "Search for a text or regex pattern across files in the workspace.",
		Parameters: M{
			"type": "object",
			"properties": M{
				"pattern": M{"type": "string", "description": "Substring or regular expression to search for"},
				"path":    M{"type": "string", "description": "Optional relative directory or file to scope search"},
			},
			"required": []string{"pattern"},
		},
	},
	{
		Name:        "read_file",
		Description: "Read the contents of a file with line numbers.",
		Parameters: M{
			"type": "object",
			"properties": M{
				"path":       M{"type": "string", "description": "Relative or absolute path to the file"},
				"start_line": M{"type": "integer", "description": "1-based start line (optional)"},
				"end_line":   M{"type": "integer", "description": "1-based inclusive end line (optional)"},
			},
			"required": []string{"path"},
		},
	},
	{
		Name:        "write_file",
		Description: "Create or overwrite a file with complete content.",
		Parameters: M{
			"type": "object",
			"properties": M{
				"path":    M{"type": "string", "description": "Relative or absolute path to write"},
				"content": M{"type": "string", "description": "Full text content to write"},
			},
			"required": []string{"path", "content"},
		},
	},
	{
		Name:        "edit_file",
		Description: "Replace an exact string occurrence in an existing file.",
		Parameters: M{
			"type": "object",
			"properties": M{
				"path":     M{"type": "string", "description": "Relative or absolute path to modify"},
				"old_text": M{"type": "string", "description": "Exact existing text to find (must match uniquely)"},
				"new_text": M{"type": "string", "description": "Replacement text"},
			},
			"required": []string{"path", "old_text", "new_text"},
		},
	},
	{
		Name:        "run_command",
		Description: "Execute a shell command in the project working directory.",
		Parameters: M{
			"type": "object",
			"properties": M{
				"command": M{"type": "string", "description": "Shell command to run"},
			},
			"required": []string{"command"},
		},
	},
}

const gatewaySystemPrompt = "你是运行在本地项目工作目录中的 AI 开发执行器。需要查看代码、修改文件或运行测试命令时请直接调用工具；遵循用户与项目既有规范，结束时简明总结所做改动与验证结果。"

func buildGatewaySystemPrompt(workspace string) string {
	for _, name := range []string{"AGENTS.md", "CLAUDE.md"} {
		p := filepath.Join(workspace, name)
		info, err := os.Stat(p)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 256<<10 {
			continue
		}
		if b, rerr := os.ReadFile(p); rerr == nil && utf8.Valid(b) {
			trimmed := strings.TrimSpace(string(b))
			if trimmed != "" {
				return gatewaySystemPrompt + "\n\n项目规范指令（" + name + "）：\n" + cut(trimmed, 6000)
			}
		}
	}
	return gatewaySystemPrompt
}

var riskyCommandRE = regexp.MustCompile(`(?i)(^|\s|;|&|\|)(sudo|rm\s+-rf|mkfs|dd\s+if=|shutdown|reboot|git\s+push|git\s+reset\s+--hard|git\s+clean\s+-[a-z]*f)|(\|\s*(sh|bash|zsh|pwsh|powershell)\b)`)

func withinWorkspace(workspace, target string) bool {
	ws, e1 := filepath.Abs(workspace)
	tg, e2 := filepath.Abs(target)
	if e1 != nil || e2 != nil {
		return false
	}
	if r, e := filepath.EvalSymlinks(ws); e == nil {
		ws = r
	}
	if r, e := filepath.EvalSymlinks(filepath.Dir(tg)); e == nil {
		tg = filepath.Join(r, filepath.Base(tg))
	}
	rel, err := filepath.Rel(ws, tg)
	if err != nil {
		return false
	}
	return rel == "." || (!strings.HasPrefix(rel, ".."+string(filepath.Separator)) && rel != "..")
}

func (x execution) canReadWithoutApproval(target string, extraRoots []string) bool {
	if withinWorkspace(x.dir, target) || withinWorkspace(x.app.attachmentsDir(), target) {
		return true
	}
	for _, root := range extraRoots {
		if root != "" && withinWorkspace(root, target) {
			return true
		}
	}
	return false
}

func resolveToolPath(workspace, raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return workspace
	}
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Join(workspace, p)
}

func parseToolArguments(raw string) (M, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return M{}, nil
	}
	if strings.HasPrefix(s, "```") {
		if nl := strings.IndexByte(s, '\n'); nl >= 0 {
			s = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(s[nl+1:]), "```"))
		}
	}
	var args M
	if err := json.Unmarshal([]byte(s), &args); err == nil {
		if args == nil {
			args = M{}
		}
		return args, nil
	} else if start, end := strings.IndexByte(s, '{'), strings.LastIndexByte(s, '}'); start >= 0 && end > start {
		if err2 := json.Unmarshal([]byte(s[start:end+1]), &args); err2 == nil && args != nil {
			return args, nil
		}
		return nil, err
	} else {
		return nil, err
	}
}

func (x execution) runGatewayTool(call gatewayToolCall, allowedRoots []string, hub *mcpHub) string {
	args, parseErr := parseToolArguments(call.Arguments)
	if parseErr != nil {
		return "工具参数 JSON 解析失败: " + parseErr.Error()
	}
	if hub.has(call.Name) {
		return hub.call(x.ctx, call.Name, args)
	}
	switch call.Name {
	case "list_files":
		target := resolveToolPath(x.dir, str(args["path"]))
		if !x.canReadWithoutApproval(target, allowedRoots) && !x.approve("读取工作目录外的路径", target) {
			return "用户拒绝访问该目录"
		}
		maxDepth := int(num(args["max_depth"]))
		if maxDepth <= 0 || maxDepth > 5 {
			maxDepth = 3
		}
		var items []string
		_ = filepath.WalkDir(target, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			rel, rerr := filepath.Rel(target, p)
			if rerr != nil || rel == "." {
				return nil
			}
			name := d.Name()
			if d.IsDir() && (name == ".git" || name == "node_modules" || name == "target" || name == "dist" || name == ".venv" || name == "venv") {
				return filepath.SkipDir
			}
			depth := strings.Count(filepath.ToSlash(rel), "/") + 1
			if depth > maxDepth {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			entry := filepath.ToSlash(rel)
			if d.IsDir() {
				entry += "/"
			}
			items = append(items, entry)
			if len(items) >= 400 {
				return io.EOF
			}
			return nil
		})
		if len(items) == 0 {
			return "(空目录)"
		}
		return strings.Join(items, "\n")

	case "search_files":
		pattern := str(args["pattern"])
		if pattern == "" {
			return "缺少 pattern 参数"
		}
		target := resolveToolPath(x.dir, str(args["path"]))
		if !x.canReadWithoutApproval(target, allowedRoots) && !x.approve("搜索工作目录外的路径", target) {
			return "用户拒绝访问该路径"
		}
		re, err := regexp.Compile(pattern)
		if err != nil {
			re = regexp.MustCompile(regexp.QuoteMeta(pattern))
		}
		var hits []string
		_ = filepath.WalkDir(target, func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return nil
			}
			if d.IsDir() {
				n := d.Name()
				if n == ".git" || n == "node_modules" || n == "target" || n == "dist" || n == ".venv" {
					return filepath.SkipDir
				}
				return nil
			}
			info, ierr := d.Info()
			if ierr != nil || info.Size() > 2<<20 {
				return nil
			}
			b, rerr := os.ReadFile(p)
			if rerr != nil || !utf8.Valid(b) {
				return nil
			}
			rel, _ := filepath.Rel(x.dir, p)
			if rel == "" {
				rel = p
			}
			lines := strings.Split(string(b), "\n")
			for i, line := range lines {
				if re.MatchString(line) {
					hits = append(hits, fmt.Sprintf("%s:%d: %s", filepath.ToSlash(rel), i+1, cut(line, 220)))
					if len(hits) >= 80 {
						return io.EOF
					}
				}
			}
			return nil
		})
		if len(hits) == 0 {
			return "未找到匹配内容"
		}
		return strings.Join(hits, "\n")

	case "read_file":
		target := resolveToolPath(x.dir, str(args["path"]))
		if !x.canReadWithoutApproval(target, allowedRoots) && !x.approve("读取工作目录外的文件", target) {
			return "用户拒绝读取该文件"
		}
		b, err := os.ReadFile(target)
		if err != nil {
			return "读取失败: " + err.Error()
		}
		lines := strings.Split(string(b), "\n")
		start := max(1, int(num(args["start_line"])))
		end := int(num(args["end_line"]))
		if end <= 0 || end > len(lines) {
			end = min(len(lines), start+399)
		}
		if start > len(lines) {
			return fmt.Sprintf("文件共 %d 行，start_line 超出范围", len(lines))
		}
		var out strings.Builder
		for i := start; i <= end; i++ {
			fmt.Fprintf(&out, "%d: %s\n", i, lines[i-1])
		}
		if end < len(lines) {
			fmt.Fprintf(&out, "... (共 %d 行，已显示 %d-%d 行)", len(lines), start, end)
		}
		return cut(out.String(), 24000)

	case "write_file":
		target := resolveToolPath(x.dir, str(args["path"]))
		if !withinWorkspace(x.dir, target) && !x.approve("写入工作目录外的文件", target) {
			return "用户拒绝写入该文件"
		}
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			return "创建目录失败: " + err.Error()
		}
		content := str(args["content"])
		if err := os.WriteFile(target, []byte(content), 0644); err != nil {
			return "写入失败: " + err.Error()
		}
		rel, _ := filepath.Rel(x.dir, target)
		return fmt.Sprintf("已写入 %s (%d 字节)", first(rel, target), len(content))

	case "edit_file":
		target := resolveToolPath(x.dir, str(args["path"]))
		if !withinWorkspace(x.dir, target) && !x.approve("修改工作目录外的文件", target) {
			return "用户拒绝修改该文件"
		}
		b, err := os.ReadFile(target)
		if err != nil {
			return "读取文件失败: " + err.Error()
		}
		src := string(b)
		oldText := str(args["old_text"])
		newText := str(args["new_text"])
		if oldText == "" {
			return "old_text 不能为空"
		}
		count := strings.Count(src, oldText)
		if count == 0 {
			return "未在文件中找到完全匹配的 old_text，请先 read_file 核对最新内容"
		}
		if count > 1 {
			return fmt.Sprintf("old_text 在文件中出现了 %d 次，请提供更多上下文行以确保唯一匹配", count)
		}
		updated := strings.Replace(src, oldText, newText, 1)
		if err := os.WriteFile(target, []byte(updated), 0644); err != nil {
			return "保存修改失败: " + err.Error()
		}
		rel, _ := filepath.Rel(x.dir, target)
		return "已更新 " + first(rel, target)

	case "run_command":
		cmdText := strings.TrimSpace(str(args["command"]))
		if cmdText == "" {
			return "command 不能为空"
		}
		if riskyCommandRE.MatchString(cmdText) {
			if !x.approve("执行器请求运行命令", cmdText) {
				return "用户拒绝执行该命令"
			}
		}
		cctx, cancel := context.WithTimeout(x.ctx, 120*time.Second)
		defer cancel()
		var c *exec.Cmd
		if runtime.GOOS == "windows" {
			c = exec.CommandContext(cctx, "powershell", "-NoProfile", "-Command", cmdText)
		} else {
			c = exec.CommandContext(cctx, "/bin/sh", "-c", cmdText)
		}
		c.Dir = x.dir
		c.Env = x.app.env(x.r)
		setupCommand(c)
		out := &limitWriter{max: 1 << 20}
		c.Stdout = out
		c.Stderr = out
		c.WaitDelay = time.Second
		err := c.Run()
		res := strings.TrimSpace(string(out.buf))
		if err != nil {
			return cut(fmt.Sprintf("退出错误: %v\n%s", err, res), 12000)
		}
		if res == "" {
			return "(命令执行成功，无标准输出)"
		}
		return cut(res, 12000)

	default:
		return "未知工具: " + call.Name
	}
}

func gatewayToolLabel(call gatewayToolCall) string {
	args, _ := parseToolArguments(call.Arguments)
	switch call.Name {
	case "run_command":
		return first(str(args["command"]), "run_command")
	case "read_file", "write_file", "edit_file", "list_files":
		if p := str(args["path"]); p != "" {
			return call.Name + " " + p
		}
	case "search_files":
		if p := str(args["pattern"]); p != "" {
			return "search_files " + p
		}
	}
	return call.Name
}

func classifyGatewayHTTPError(status int, body string) error {
	trimmed := cut(safe(strings.TrimSpace(body)), 600)
	if status == 402 || hardQuota.MatchString(body) {
		return fmt.Errorf("insufficient_quota · HTTP %d · %s", status, trimmed)
	}
	if status == 401 || status == 403 {
		return fmt.Errorf("unauthorized · HTTP %d · %s", status, trimmed)
	}
	if status == 429 {
		return fmt.Errorf("rate_limit · HTTP 429 · %s", trimmed)
	}
	if status >= 500 {
		return fmt.Errorf("HTTP %d temporary · %s", status, trimmed)
	}
	return fmt.Errorf("网关请求失败 HTTP %d · %s", status, trimmed)
}

func stringifyArguments(v any) string {
	switch a := v.(type) {
	case string:
		if strings.TrimSpace(a) == "" {
			return "{}"
		}
		return a
	case nil:
		return "{}"
	default:
		return js(a)
	}
}

type streamedToolBuilder struct {
	id         string
	name       string
	args       strings.Builder
	initialObj string
	hasDelta   bool
}

func (b *streamedToolBuilder) finalArgs() string {
	if b.hasDelta {
		s := strings.TrimSpace(b.args.String())
		if s != "" {
			return s
		}
	}
	if b.initialObj != "" {
		return b.initialObj
	}
	s := strings.TrimSpace(b.args.String())
	if s == "" {
		return "{}"
	}
	return s
}

func parseGatewayJSONResponse(wireProtocol string, data M, raw []byte) (gatewayMessage, error) {
	if errObj := obj(data["error"]); len(errObj) > 0 {
		return gatewayMessage{}, classifyGatewayHTTPError(400, js(errObj))
	}
	reply := gatewayMessage{Role: "assistant"}
	switch wireProtocol {
	case "anthropic":
		var texts []string
		for _, rawBlock := range arr(data["content"]) {
			b := obj(rawBlock)
			switch b["type"] {
			case "text":
				if t := str(b["text"]); t != "" {
					texts = append(texts, t)
				}
			case "tool_use":
				reply.ToolCalls = append(reply.ToolCalls, gatewayToolCall{
					ID:        first(str(b["id"]), uid()),
					Name:      str(b["name"]),
					Arguments: stringifyArguments(b["input"]),
				})
			}
		}
		reply.Content = strings.Join(texts, "\n")

	case "gemini":
		cands := arr(data["candidates"])
		if len(cands) == 0 {
			return gatewayMessage{}, fmt.Errorf("Gemini 接口未返回候选内容 · %s", cut(safe(string(raw)), 400))
		}
		var texts []string
		for _, rawPart := range arr(obj(obj(cands[0])["content"])["parts"]) {
			p := obj(rawPart)
			if yes(p["thought"]) {
				continue
			}
			if t := str(p["text"]); t != "" {
				texts = append(texts, t)
			}
			if fc := obj(p["functionCall"]); len(fc) > 0 {
				reply.ToolCalls = append(reply.ToolCalls, gatewayToolCall{
					ID:         uid(),
					Name:       str(fc["name"]),
					Arguments:  stringifyArguments(fc["args"]),
					ThoughtSig: str(p["thoughtSignature"]),
				})
			}
		}
		reply.Content = strings.Join(texts, "\n")

	case "openai-responses":
		var texts []string
		for _, rawItem := range arr(data["output"]) {
			item := obj(rawItem)
			switch item["type"] {
			case "message":
				for _, rawPart := range arr(item["content"]) {
					part := obj(rawPart)
					if oneOf(str(part["type"]), "output_text", "text") && str(part["text"]) != "" {
						texts = append(texts, str(part["text"]))
					}
				}
			case "function_call":
				reply.ToolCalls = append(reply.ToolCalls, gatewayToolCall{
					ID:        first(str(item["call_id"]), str(item["id"]), uid()),
					Name:      str(item["name"]),
					Arguments: stringifyArguments(item["arguments"]),
				})
			}
		}
		if len(texts) == 0 && str(data["output_text"]) != "" {
			texts = append(texts, str(data["output_text"]))
		}
		reply.Content = strings.Join(texts, "\n")

	default: // openai-chat
		choices := arr(data["choices"])
		if len(choices) == 0 {
			return gatewayMessage{}, fmt.Errorf("接口未返回 choices · %s", cut(safe(string(raw)), 400))
		}
		msg := obj(obj(choices[0])["message"])
		switch c := msg["content"].(type) {
		case string:
			reply.Content = c
		case []any:
			var parts []string
			for _, item := range c {
				if t := str(obj(item)["text"]); t != "" {
					parts = append(parts, t)
				}
			}
			reply.Content = strings.Join(parts, "\n")
		}
		for _, rawCall := range arr(msg["tool_calls"]) {
			tc := obj(rawCall)
			fn := obj(tc["function"])
			reply.ToolCalls = append(reply.ToolCalls, gatewayToolCall{
				ID:        first(str(tc["id"]), uid()),
				Name:      first(str(fn["name"]), str(tc["name"])),
				Arguments: stringifyArguments(firstValue(fn["arguments"], tc["arguments"])),
			})
		}
	}
	return reply, nil
}

func parseGatewaySSEStream(r io.Reader, wireProtocol string, onProgress func(string)) (gatewayMessage, error) {
	scanner := bufio.NewScanner(io.LimitReader(r, 16<<20))
	scanner.Buffer(make([]byte, 32*1024), 8<<20)

	var textBuf strings.Builder
	toolsByIdx := map[int]*streamedToolBuilder{}
	var completedSnapshot *gatewayMessage
	var eventName string
	var dataLines []string
	notifiedText := false
	notifiedTool := false

	getBuilder := func(idx int) *streamedToolBuilder {
		b := toolsByIdx[idx]
		if b == nil {
			b = &streamedToolBuilder{}
			toolsByIdx[idx] = b
		}
		return b
	}

	handleFrame := func(evName, payload string) error {
		payload = strings.TrimSpace(payload)
		if payload == "" || payload == "[DONE]" {
			return nil
		}
		var ev M
		if json.Unmarshal([]byte(payload), &ev) != nil {
			return nil
		}
		if errObj := obj(ev["error"]); len(errObj) > 0 {
			return classifyGatewayHTTPError(400, js(errObj))
		}
		switch wireProtocol {
		case "anthropic":
			kind := first(str(ev["type"]), evName)
			switch kind {
			case "error":
				return classifyGatewayHTTPError(400, payload)
			case "content_block_start":
				idx := int(num(ev["index"]))
				cb := obj(ev["content_block"])
				switch cb["type"] {
				case "text":
					if t := str(cb["text"]); t != "" {
						textBuf.WriteString(t)
					}
				case "tool_use":
					b := getBuilder(idx)
					b.id = first(str(cb["id"]), uid())
					b.name = str(cb["name"])
					if inp := obj(cb["input"]); len(inp) > 0 {
						b.initialObj = js(inp)
					}
					if onProgress != nil && !notifiedTool {
						notifiedTool = true
						onProgress("正在准备调用工具 " + b.name)
					}
				}
			case "content_block_delta":
				idx := int(num(ev["index"]))
				delta := obj(ev["delta"])
				switch delta["type"] {
				case "text_delta":
					if t := str(delta["text"]); t != "" {
						textBuf.WriteString(t)
						if onProgress != nil && !notifiedText {
							notifiedText = true
							onProgress("正在接收流式回复…")
						}
					}
				case "input_json_delta":
					b := getBuilder(idx)
					b.hasDelta = true
					b.args.WriteString(str(delta["partial_json"]))
				}
			}

		case "openai-responses":
			kind := first(str(ev["type"]), evName)
			switch kind {
			case "error", "response.failed":
				return classifyGatewayHTTPError(400, payload)
			case "response.output_text.delta":
				if t := str(ev["delta"]); t != "" {
					textBuf.WriteString(t)
					if onProgress != nil && !notifiedText {
						notifiedText = true
						onProgress("正在接收流式回复…")
					}
				}
			case "response.output_item.added":
				idx := int(num(ev["output_index"]))
				item := obj(ev["item"])
				if item["type"] == "function_call" {
					b := getBuilder(idx)
					b.id = first(str(item["call_id"]), str(item["id"]), uid())
					b.name = str(item["name"])
					if a := str(item["arguments"]); a != "" {
						b.initialObj = a
					}
					if onProgress != nil && !notifiedTool {
						notifiedTool = true
						onProgress("正在准备调用工具 " + b.name)
					}
				}
			case "response.function_call_arguments.delta":
				idx := int(num(ev["output_index"]))
				b := getBuilder(idx)
				b.hasDelta = true
				b.args.WriteString(str(ev["delta"]))
			case "response.output_item.done":
				idx := int(num(ev["output_index"]))
				item := obj(ev["item"])
				if item["type"] == "function_call" {
					b := getBuilder(idx)
					b.id = first(str(item["call_id"]), str(item["id"]), b.id, uid())
					b.name = first(str(item["name"]), b.name)
					if a := str(item["arguments"]); a != "" {
						b.args.Reset()
						b.args.WriteString(a)
						b.hasDelta = true
					}
				}
			case "response.completed":
				if respObj := obj(ev["response"]); len(arr(respObj["output"])) > 0 {
					if parsed, err := parseGatewayJSONResponse("openai-responses", respObj, []byte(payload)); err == nil {
						completedSnapshot = &parsed
					}
				}
			}

		default: // openai-chat
			choices := arr(ev["choices"])
			if len(choices) == 0 {
				return nil
			}
			c0 := obj(choices[0])
			delta := obj(c0["delta"])
			if len(delta) == 0 {
				delta = obj(c0["message"])
			}
			switch c := delta["content"].(type) {
			case string:
				if c != "" {
					textBuf.WriteString(c)
					if onProgress != nil && !notifiedText {
						notifiedText = true
						onProgress("正在接收流式回复…")
					}
				}
			case []any:
				for _, item := range c {
					if t := str(obj(item)["text"]); t != "" {
						textBuf.WriteString(t)
					}
				}
			}
			for pos, rawTC := range arr(delta["tool_calls"]) {
				tc := obj(rawTC)
				idx := pos
				if _, hasIdx := tc["index"]; hasIdx {
					idx = int(num(tc["index"]))
				}
				b := getBuilder(idx)
				if id := str(tc["id"]); id != "" {
					b.id = id
				}
				fn := obj(tc["function"])
				if n := first(str(fn["name"]), str(tc["name"])); n != "" && b.name == "" {
					b.name = n
					if onProgress != nil && !notifiedTool {
						notifiedTool = true
						onProgress("正在准备调用工具 " + b.name)
					}
				}
				if argChunk, isStr := fn["arguments"].(string); isStr {
					if argChunk != "" {
						b.hasDelta = true
						b.args.WriteString(argChunk)
					}
				} else if fn["arguments"] != nil {
					b.initialObj = stringifyArguments(fn["arguments"])
				}
			}
		}
		return nil
	}

	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if len(dataLines) > 0 {
				if err := handleFrame(eventName, strings.Join(dataLines, "\n")); err != nil {
					return gatewayMessage{}, err
				}
				dataLines = dataLines[:0]
			}
			eventName = ""
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if after, ok := strings.CutPrefix(line, "event:"); ok {
			eventName = strings.TrimSpace(after)
		} else if after, ok := strings.CutPrefix(line, "data:"); ok {
			dataLines = append(dataLines, strings.TrimPrefix(after, " "))
		}
	}
	if err := scanner.Err(); err != nil {
		return gatewayMessage{}, err
	}
	if len(dataLines) > 0 {
		if err := handleFrame(eventName, strings.Join(dataLines, "\n")); err != nil {
			return gatewayMessage{}, err
		}
	}
	if completedSnapshot != nil {
		return *completedSnapshot, nil
	}

	reply := gatewayMessage{Role: "assistant", Content: textBuf.String()}
	if len(toolsByIdx) > 0 {
		indices := make([]int, 0, len(toolsByIdx))
		for k := range toolsByIdx {
			indices = append(indices, k)
		}
		sort.Ints(indices)
		for _, idx := range indices {
			b := toolsByIdx[idx]
			if b.name == "" {
				continue
			}
			reply.ToolCalls = append(reply.ToolCalls, gatewayToolCall{
				ID:        first(b.id, uid()),
				Name:      b.name,
				Arguments: b.finalArgs(),
			})
		}
	}
	return reply, nil
}

func isVisionUnsupportedError(status int, body string) bool {
	if status == 415 || status == 422 {
		return true
	}
	if status != 400 {
		return false
	}
	lower := strings.ToLower(body)
	for _, kw := range []string{"image", "vision", "multimodal", "media_type", "document", "inline_data", "inlinedata", "input_image", "content must be a string", "expected string"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func callGatewayModel(ctx context.Context, baseURL, wireProtocol, model, key, customHeaders, systemPrompt string, activeTools []gatewayToolSpec, history []gatewayMessage, disableMedia bool, onProgress func(string)) (gatewayMessage, bool, error) {
	var target string
	var payload M
	usedMedia := false
	if systemPrompt == "" {
		systemPrompt = gatewaySystemPrompt
	}
	if len(activeTools) == 0 {
		activeTools = gatewayTools
	}

	switch wireProtocol {
	case "anthropic":
		target = endpointURL(baseURL, "anthropic", "/messages")
		msgs := []M{}
		for i := 0; i < len(history); i++ {
			m := history[i]
			switch m.Role {
			case "user":
				if !disableMedia && len(m.Attachments) > 0 {
					var blocks []M
					for _, att := range m.Attachments {
						if att.Kind == "image" && att.Size <= maxInlinePDFBytes {
							if raw, err := os.ReadFile(att.Path); err == nil && len(raw) > 0 {
								blocks = append(blocks, M{
									"type":   "image",
									"source": M{"type": "base64", "media_type": att.Mime, "data": base64.StdEncoding.EncodeToString(raw)},
								})
							}
						} else if att.Kind == "pdf" && att.Size <= maxInlinePDFBytes {
							if raw, err := os.ReadFile(att.Path); err == nil && len(raw) > 0 {
								blocks = append(blocks, M{
									"type":   "document",
									"source": M{"type": "base64", "media_type": "application/pdf", "data": base64.StdEncoding.EncodeToString(raw)},
								})
							}
						}
					}
					if len(blocks) > 0 {
						usedMedia = true
						blocks = append(blocks, M{"type": "text", "text": first(m.Content, "请查看所附内容。")})
						msgs = append(msgs, M{"role": "user", "content": blocks})
						break
					}
				}
				msgs = append(msgs, M{"role": "user", "content": m.Content})
			case "assistant":
				blocks := []M{}
				if strings.TrimSpace(m.Content) != "" {
					blocks = append(blocks, M{"type": "text", "text": m.Content})
				}
				for _, tc := range m.ToolCalls {
					input, _ := parseToolArguments(tc.Arguments)
					if input == nil {
						input = M{}
					}
					blocks = append(blocks, M{"type": "tool_use", "id": tc.ID, "name": tc.Name, "input": input})
				}
				if len(blocks) > 0 {
					msgs = append(msgs, M{"role": "assistant", "content": blocks})
				}
			case "tool":
				results := []M{{"type": "tool_result", "tool_use_id": m.ToolCallID, "content": m.Content}}
				for i+1 < len(history) && history[i+1].Role == "tool" {
					i++
					results = append(results, M{"type": "tool_result", "tool_use_id": history[i].ToolCallID, "content": history[i].Content})
				}
				msgs = append(msgs, M{"role": "user", "content": results})
			}
		}
		tools := []M{}
		for _, t := range activeTools {
			tools = append(tools, M{"name": t.Name, "description": t.Description, "input_schema": t.Parameters})
		}
		payload = M{"model": model, "max_tokens": 8192, "stream": true, "system": systemPrompt, "messages": msgs, "tools": tools}

	case "gemini":
		target = endpointURL(baseURL, "gemini", "/models/"+url.PathEscape(model)+":generateContent")
		contents := []M{}
		for i := 0; i < len(history); i++ {
			m := history[i]
			switch m.Role {
			case "user":
				parts := []M{}
				if !disableMedia && len(m.Attachments) > 0 {
					for _, att := range m.Attachments {
						if (att.Kind == "image" || att.Kind == "pdf") && att.Size <= maxInlinePDFBytes {
							if raw, err := os.ReadFile(att.Path); err == nil && len(raw) > 0 {
								usedMedia = true
								parts = append(parts, M{"inlineData": M{"mimeType": att.Mime, "data": base64.StdEncoding.EncodeToString(raw)}})
							}
						}
					}
				}
				parts = append(parts, M{"text": first(m.Content, "请查看所附内容。")})
				contents = append(contents, M{"role": "user", "parts": parts})
			case "assistant":
				parts := []M{}
				if strings.TrimSpace(m.Content) != "" {
					parts = append(parts, M{"text": m.Content})
				}
				for _, tc := range m.ToolCalls {
					args, _ := parseToolArguments(tc.Arguments)
					if args == nil {
						args = M{}
					}
					part := M{"functionCall": M{"name": tc.Name, "args": args}}
					if tc.ThoughtSig != "" {
						part["thoughtSignature"] = tc.ThoughtSig
					}
					parts = append(parts, part)
				}
				if len(parts) > 0 {
					contents = append(contents, M{"role": "model", "parts": parts})
				}
			case "tool":
				parts := []M{{"functionResponse": M{"name": m.Name, "response": M{"result": m.Content}}}}
				for i+1 < len(history) && history[i+1].Role == "tool" {
					i++
					parts = append(parts, M{"functionResponse": M{"name": history[i].Name, "response": M{"result": history[i].Content}}})
				}
				contents = append(contents, M{"role": "user", "parts": parts})
			}
		}
		decls := []M{}
		for _, t := range activeTools {
			decls = append(decls, M{"name": t.Name, "description": t.Description, "parameters": t.Parameters})
		}
		payload = M{
			"systemInstruction": M{"parts": []M{{"text": systemPrompt}}},
			"contents":          contents,
			"tools":             []M{{"functionDeclarations": decls}},
		}

	case "openai-responses":
		target = endpointURL(baseURL, "openai-responses", "/responses")
		input := []M{}
		for _, m := range history {
			switch m.Role {
			case "user":
				if !disableMedia && len(m.Attachments) > 0 {
					var parts []M
					parts = append(parts, M{"type": "input_text", "text": first(m.Content, "请查看所附图片。")})
					for _, att := range m.Attachments {
						if att.Kind == "image" && att.Size <= maxInlinePDFBytes {
							if raw, err := os.ReadFile(att.Path); err == nil && len(raw) > 0 {
								usedMedia = true
								dataURL := "data:" + att.Mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
								parts = append(parts, M{"type": "input_image", "image_url": dataURL})
							}
						}
					}
					if len(parts) > 1 {
						input = append(input, M{"type": "message", "role": "user", "content": parts})
						break
					}
				}
				input = append(input, M{"type": "message", "role": "user", "content": m.Content})
			case "assistant":
				if strings.TrimSpace(m.Content) != "" {
					input = append(input, M{"type": "message", "role": "assistant", "content": m.Content})
				}
				for _, tc := range m.ToolCalls {
					input = append(input, M{"type": "function_call", "call_id": tc.ID, "name": tc.Name, "arguments": tc.Arguments})
				}
			case "tool":
				input = append(input, M{"type": "function_call_output", "call_id": m.ToolCallID, "output": m.Content})
			}
		}
		tools := []M{}
		for _, t := range activeTools {
			tools = append(tools, M{"type": "function", "name": t.Name, "description": t.Description, "parameters": t.Parameters})
		}
		payload = M{"model": model, "stream": true, "instructions": systemPrompt, "input": input, "tools": tools}

	default: // openai-chat
		target = endpointURL(baseURL, "openai-chat", "/chat/completions")
		msgs := []M{{"role": "system", "content": systemPrompt}}
		for _, m := range history {
			switch m.Role {
			case "user":
				if !disableMedia && len(m.Attachments) > 0 {
					var parts []M
					parts = append(parts, M{"type": "text", "text": first(m.Content, "请查看所附图片。")})
					for _, att := range m.Attachments {
						if att.Kind == "image" && att.Size <= maxInlinePDFBytes {
							if raw, err := os.ReadFile(att.Path); err == nil && len(raw) > 0 {
								usedMedia = true
								dataURL := "data:" + att.Mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
								parts = append(parts, M{"type": "image_url", "image_url": M{"url": dataURL}})
							}
						}
					}
					if len(parts) > 1 {
						msgs = append(msgs, M{"role": "user", "content": parts})
						break
					}
				}
				msgs = append(msgs, M{"role": "user", "content": m.Content})
			case "assistant":
				entry := M{"role": "assistant"}
				if len(m.ToolCalls) > 0 && m.Content == "" {
					entry["content"] = nil
				} else {
					entry["content"] = m.Content
				}
				if len(m.ToolCalls) > 0 {
					calls := []M{}
					for _, tc := range m.ToolCalls {
						calls = append(calls, M{"id": tc.ID, "type": "function", "function": M{"name": tc.Name, "arguments": tc.Arguments}})
					}
					entry["tool_calls"] = calls
				}
				msgs = append(msgs, entry)
			case "tool":
				msgs = append(msgs, M{"role": "tool", "tool_call_id": m.ToolCallID, "content": m.Content})
			}
		}
		tools := []M{}
		for _, t := range activeTools {
			tools = append(tools, M{"type": "function", "function": M{"name": t.Name, "description": t.Description, "parameters": t.Parameters}})
		}
		payload = M{"model": model, "stream": true, "messages": msgs, "tools": tools}
	}

	reqBody, err := json.Marshal(payload)
	if err != nil {
		return gatewayMessage{}, false, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 360*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, "POST", target, bytes.NewReader(reqBody))
	if err != nil {
		return gatewayMessage{}, false, err
	}
	applyGatewayHeaders(req, wireProtocol, key, customHeaders)
	if wireProtocol != "gemini" {
		req.Header.Set("Accept", "text/event-stream, application/json")
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		return gatewayMessage{}, false, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if usedMedia && !disableMedia && isVisionUnsupportedError(resp.StatusCode, string(raw)) {
			msg, _, retryErr := callGatewayModel(ctx, baseURL, wireProtocol, model, key, customHeaders, systemPrompt, activeTools, history, true, onProgress)
			return msg, true, retryErr
		}
		return gatewayMessage{}, false, classifyGatewayHTTPError(resp.StatusCode, string(raw))
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "text/event-stream") {
		msg, sErr := parseGatewaySSEStream(resp.Body, wireProtocol, onProgress)
		return msg, false, sErr
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return gatewayMessage{}, false, err
	}
	trimmed := bytes.TrimSpace(raw)
	if bytes.HasPrefix(trimmed, []byte("data:")) || bytes.HasPrefix(trimmed, []byte("event:")) {
		msg, sErr := parseGatewaySSEStream(bytes.NewReader(raw), wireProtocol, onProgress)
		return msg, false, sErr
	}
	var data M
	if json.Unmarshal(raw, &data) != nil {
		return gatewayMessage{}, false, fmt.Errorf("网关返回了无法解析的响应 · %s", cut(safe(string(trimmed)), 240))
	}
	if errObj := obj(data["error"]); len(errObj) > 0 && usedMedia && !disableMedia && isVisionUnsupportedError(400, js(errObj)) {
		msg, _, retryErr := callGatewayModel(ctx, baseURL, wireProtocol, model, key, customHeaders, systemPrompt, activeTools, history, true, onProgress)
		return msg, true, retryErr
	}
	msg, jErr := parseGatewayJSONResponse(wireProtocol, data, raw)
	return msg, false, jErr
}

func saveGatewaySession(file string, history []gatewayMessage) {
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return
	}
	b, err := json.Marshal(history)
	if err != nil {
		return
	}
	tmp := file + ".tmp"
	if os.WriteFile(tmp, b, 0600) == nil {
		_ = os.Rename(tmp, file)
	}
}

func (x execution) updateLiveStatus(detail string) {
	label := str(x.r["label"])
	x.app.exec("UPDATE tasks SET reason=?,updated=? WHERE id=? AND state='running'", label+" · "+detail, now(), x.task)
	x.app.changed()
}

func (x execution) gateway() {
	baseURL := strings.TrimSpace(str(x.r["baseUrl"]))
	check(baseURL != "", "请先配置 API 地址")
	wire := first(str(x.r["wireProtocol"]), "openai-chat")
	model := strings.TrimSpace(str(x.r["model"]))
	check(model != "", "请先选择或填写模型名称")
	key, err := keyStore("read", str(x.r["id"]), "")
	must(err)
	check(key != "" || yes(x.r["allowEmptyKey"]), "login required")
	customHeaders := str(x.r["customHeaders"])

	sessionDir := filepath.Join(x.app.profile(x.r), "gateway-sessions")
	var history []gatewayMessage
	resumed := ""
	sid := uid()
	if x.resume != "" && providerSlugSafe(x.resume) {
		prevFile := filepath.Join(sessionDir, x.resume+".json")
		if raw, rerr := os.ReadFile(prevFile); rerr == nil && json.Unmarshal(raw, &history) == nil && len(history) > 0 {
			sid = x.resume
			resumed = sid
		} else {
			history = nil
		}
	}
	x.native(sid)
	sessionFile := filepath.Join(sessionDir, sid+".json")
	eco := x.app.resolveActiveEcosystem(x.dir)
	systemPrompt := formatEcosystemSystemPrompt(buildGatewaySystemPrompt(x.dir), eco)
	hub := openMCPHub(x.ctx, eco.MCPServers, x.dir)
	defer hub.close()
	allTools := append(slices.Clone(gatewayTools), hub.ordered...)
	if len(hub.ordered) > 0 {
		x.event("system", fmt.Sprintf("使用模型 %s（%s · 已挂载 %d 个插件 MCP 工具）", model, protocolLabel(wire), len(hub.ordered)), "")
	} else {
		x.event("system", fmt.Sprintf("使用模型 %s（%s）", model, protocolLabel(wire)), "")
	}

	history = append(history, gatewayMessage{Role: "user", Content: x.input(resumed), Attachments: x.turnAttachments()})
	disableMedia := false
	for step := 0; step < 32; step++ {
		if x.ctx.Err() != nil {
			panic(x.ctx.Err())
		}
		reply, downgraded, callErr := callGatewayModel(x.ctx, baseURL, wire, model, key, customHeaders, systemPrompt, allTools, history, disableMedia, x.updateLiveStatus)
		must(callErr)
		if downgraded && !disableMedia {
			disableMedia = true
			x.event("system", "当前模型不支持直接多模态输入，已自动切换为文件路径与文本内嵌模式", "")
		}
		history = append(history, reply)
		if strings.TrimSpace(reply.Content) != "" {
			x.event("message", reply.Content, "")
		}
		if len(reply.ToolCalls) == 0 {
			saveGatewaySession(sessionFile, history)
			return
		}
		for _, tc := range reply.ToolCalls {
			label := gatewayToolLabel(tc)
			x.updateLiveStatus("执行 " + cut(label, 60))
			x.event("tool_start", label, tc.ID)
			output := x.runGatewayTool(tc, eco.AllowedRoots, hub)
			x.event("tool_end", label+"\n"+cut(output, 3500), tc.ID)
			history = append(history, gatewayMessage{
				Role:       "tool",
				ToolCallID: tc.ID,
				Name:       tc.Name,
				Content:    output,
			})
		}
		saveGatewaySession(sessionFile, history)
	}
	panic(fmt.Errorf("本轮工具调用步数已达上限（32 步），请拆分子任务或继续指令"))
}

func providerSlugSafe(s string) bool {
	for _, r := range s {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_') {
			return false
		}
	}
	return s != ""
}

func dynamicCodexCatalog(model string) []byte {
	entry := M{
		"slug":                              model,
		"prefer_websockets":                 false,
		"support_verbosity":                 false,
		"apply_patch_tool_type":             "freeform",
		"web_search_tool_type":              "text",
		"input_modalities":                  []string{"text"},
		"supports_image_detail_original":    false,
		"truncation_policy":                 M{"mode": "tokens", "limit": 10000},
		"supports_parallel_tool_calls":      true,
		"multi_agent_version":               "v2",
		"use_responses_lite":                false,
		"include_skills_usage_instructions": false,
		"context_window":                    131072,
		"max_context_window":                131072,
		"effective_context_window_percent":  90,
		"display_name":                      model,
		"description":                       "Custom gateway model",
		"shell_type":                        "shell_command",
		"visibility":                        "list",
		"minimal_client_version":            "0.150.0",
		"supported_in_api":                  true,
		"priority":                          1,
		"experimental_supported_tools":      []any{},
		"supports_search_tool":              false,
		"supports_reasoning_summaries":      false,
		"base_instructions":                 "You are a coding assistant working in the user-selected project directory.",
	}
	b, _ := json.Marshal(M{"models": []M{entry}})
	return b
}
