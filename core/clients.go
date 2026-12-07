package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

func systemConfig() string { s, e := os.UserConfigDir(); must(e); return s }
func home() string         { s, e := os.UserHomeDir(); must(e); return s }
func (a *App) profile(r M) string {
	if s := str(r["profile"]); s != "" {
		return s
	}
	if !yes(r["localProfile"]) || r["connection"] == "api" {
		return filepath.Join(a.data, "profiles", str(r["id"]))
	}
	switch r["provider"] {
	case "codex":
		return first(os.Getenv("CODEX_HOME"), filepath.Join(home(), ".codex"))
	case "claude":
		return first(os.Getenv("CLAUDE_CONFIG_DIR"), filepath.Join(home(), ".claude"))
	case "deepseek":
		return first(os.Getenv("DSH_HOME"), filepath.Join(home(), ".dsh"))
	}
	return home()
}
func executableFile(p string) bool {
	f, e := os.Stat(p)
	return e == nil && f.Mode().IsRegular() && (runtime.GOOS == "windows" || f.Mode()&0111 != 0)
}
func desktop(name string) string {
	paths := []string{}
	if runtime.GOOS == "darwin" {
		for _, base := range []string{"/Applications", filepath.Join(home(), "Applications")} {
			paths = append(paths, filepath.Join(base, name+".app"))
		}
	} else {
		for _, base := range []string{os.Getenv("LOCALAPPDATA"), os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)")} {
			for _, p := range []string{filepath.Join(base, name, name+".exe"), filepath.Join(base, "Programs", name, name+".exe"), filepath.Join(base, "AnthropicClaude", "claude.exe")} {
				if name == "Claude" || !strings.Contains(p, "AnthropicClaude") {
					paths = append(paths, p)
				}
			}
		}
	}
	for _, p := range paths {
		if _, e := os.Stat(p); e == nil {
			return p
		}
	}
	return ""
}
func (a *App) binary(r M) string {
	if r["provider"] == "gateway" && first(str(r["runtimeMode"]), "builtin") != "cli" {
		return "builtin"
	}
	if p := str(r["executable"]); p != "" {
		if executableFile(p) {
			return p
		}
		return ""
	}
	name := map[string]string{"codex": "codex", "claude": "claude", "gemini": "agy", "deepseek": "dsh"}[str(r["provider"])]
	if r["provider"] == "gateway" {
		switch str(r["wireProtocol"]) {
		case "anthropic":
			name = "claude"
		case "gemini":
			name = "agy"
		default:
			name = "codex"
		}
	} else if r["connection"] == "api" {
		name = "codex"
	}
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	dirs := []string{filepath.Join(a.data, "bin")}
	dirs = append(dirs, filepath.SplitList(os.Getenv("PATH"))...)
	dirs = append(dirs, filepath.Join(home(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin")
	paths := []string{}
	if name == "dsh" {
		if app := desktop("DeepSeek Harness"); app != "" {
			if runtime.GOOS == "darwin" {
				paths = append(paths, filepath.Join(app, "Contents/Resources/runtime/cli/bin/dsh"))
			} else {
				paths = append(paths, filepath.Join(filepath.Dir(app), "resources/runtime/cli/bin/dsh.exe"))
			}
		}
	}
	for _, d := range dirs {
		if d != "" {
			paths = append(paths, filepath.Join(d, name+suffix))
		}
	}
	if name == "claude" {
		for _, pattern := range []string{"*/*/claude.app/Contents/MacOS/claude", "*/*/claude.exe", "*/claude.exe"} {
			items, _ := filepath.Glob(filepath.Join(systemConfig(), "Claude", "claude-code", pattern))
			slices.Reverse(items)
			paths = append(paths, items...)
		}
	}
	for _, p := range paths {
		if executableFile(p) {
			return p
		}
	}
	return ""
}
func (a *App) profileVars(r M) map[string]string {
	p := a.profile(r)
	m := map[string]string{}
	switch r["provider"] {
	case "codex":
		m["CODEX_HOME"] = p
	case "claude":
		m["CLAUDE_CONFIG_DIR"] = p
	case "deepseek":
		if r["connection"] == "api" {
			m["CODEX_HOME"] = p
		} else {
			m["DSH_HOME"] = p
		}
	case "gateway":
		if str(r["wireProtocol"]) == "anthropic" {
			m["CLAUDE_CONFIG_DIR"] = p
		} else {
			m["CODEX_HOME"] = p
		}
	case "gemini":
		if !yes(r["localProfile"]) || str(r["profile"]) != "" {
			m["HOME"] = p
			if runtime.GOOS == "windows" {
				m["USERPROFILE"] = p
				m["APPDATA"] = filepath.Join(p, "AppData/Roaming")
				m["LOCALAPPDATA"] = filepath.Join(p, "AppData/Local")
				m["HOMEDRIVE"] = filepath.VolumeName(p)
				m["HOMEPATH"] = strings.TrimPrefix(p, m["HOMEDRIVE"])
			}
		}
	}
	return m
}

var credentialVars = []string{"OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "AGY_ADC_AUTH", "CODEX_ACCESS_TOKEN"}

func environment(vars map[string]string) []string {
	out := []string{}
	for _, v := range os.Environ() {
		k, _, _ := strings.Cut(v, "=")
		if slices.Contains(credentialVars, strings.ToUpper(k)) {
			continue
		}
		over := false
		for n := range vars {
			if strings.EqualFold(n, k) {
				over = true
				break
			}
		}
		if !over {
			out = append(out, v)
		}
	}
	for k, v := range vars {
		out = append(out, k+"="+v)
	}
	return out
}
func (a *App) env(r M) []string {
	m := a.profileVars(r)
	if runtime.GOOS != "windows" {
		m["PATH"] = os.Getenv("PATH") + ":/opt/homebrew/bin:/usr/local/bin:" + filepath.Join(home(), ".local/bin")
	}
	return environment(m)
}
func codexArgs(r M, args ...string) []string {
	if r["provider"] == "codex" && (!yes(r["localProfile"]) || str(r["profile"]) != "") {
		return append([]string{"-c", "cli_auth_credentials_store=\"file\""}, args...)
	}
	return args
}

type limitWriter struct {
	buf []byte
	max int
}

func (l *limitWriter) Write(p []byte) (int, error) {
	n := len(p)
	if len(l.buf)+n > l.max {
		return 0, fmt.Errorf("客户端输出过大")
	}
	l.buf = append(l.buf, p...)
	return n, nil
}
func command(ctx context.Context, bin string, args, env []string, dir string) (string, error) {
	c := exec.CommandContext(ctx, bin, args...)
	c.Env = env
	c.Dir = dir
	setupCommand(c)
	out := &limitWriter{max: 8 << 20}
	errout := &limitWriter{max: 64 << 10}
	c.Stdout = out
	c.Stderr = errout
	c.WaitDelay = time.Second
	err := c.Run()
	if err != nil {
		return string(out.buf), fmt.Errorf("%s · %s", err, cut(safe(string(errout.buf)), 600))
	}
	return string(out.buf), nil
}

type wire struct {
	cmd   *exec.Cmd
	input io.WriteCloser
	lines chan M
	ctx   context.Context
	stop  func()
	seq   int
	on    func(M)
	ask   func(string, M) M
}

func openWire(ctx context.Context, bin string, args, env []string, dir string) *wire {
	check(bin != "", "未找到官方执行器")
	ctx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	cmd.Env = env
	setupCommand(cmd)
	in, e := cmd.StdinPipe()
	must(e)
	out, e := cmd.StdoutPipe()
	must(e)
	if e = cmd.Start(); e != nil {
		cancel()
		panic(e)
	}
	done := make(chan struct{})
	release := ownProcess(cmd.Process)
	w := &wire{cmd: cmd, input: in, lines: make(chan M, 64), ctx: ctx}
	w.stop = func() { in.Close(); cancel(); release(); <-done }
	go func() {
		defer close(done)
		defer close(w.lines)
		s := bufio.NewScanner(out)
		s.Buffer(make([]byte, 16384), 16<<20)
		for s.Scan() {
			var m M
			if json.Unmarshal(s.Bytes(), &m) == nil && m != nil {
				select {
				case w.lines <- m:
				case <-ctx.Done():
					out.Close()
					cmd.Wait()
					return
				}
			}
		}
		cmd.Wait()
	}()
	return w
}
func (w *wire) send(m M) { must(json.NewEncoder(w.input).Encode(m)) }
func (w *wire) next(ctx context.Context) M {
	select {
	case <-ctx.Done():
		panic(ctx.Err())
	case <-w.ctx.Done():
		panic(w.ctx.Err())
	case m, ok := <-w.lines:
		check(ok, "官方执行器在确认结果前退出")
		return m
	}
}
func (w *wire) dispatch(m M) {
	if method := str(m["method"]); method != "" && m["id"] != nil {
		var v M
		if w.ask != nil {
			v = w.ask(method, obj(m["params"]))
		}
		if v == nil {
			w.send(M{"jsonrpc": "2.0", "id": m["id"], "error": M{"code": -32601, "message": "Unsupported request"}})
		} else {
			w.send(M{"jsonrpc": "2.0", "id": m["id"], "result": v})
		}
	} else if w.on != nil {
		w.on(m)
	}
}
func (w *wire) rpc(method string, params M, timeout time.Duration) M {
	ctx := w.ctx
	if timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}
	w.seq++
	id := w.seq
	req := M{"jsonrpc": "2.0", "id": id, "method": method}
	if params != nil {
		req["params"] = params
	}
	w.send(req)
	for {
		m := w.next(ctx)
		if m["method"] == nil && num(m["id"]) == float64(id) {
			if m["error"] != nil {
				panic(fmt.Errorf("%s · %s", method, cut(safe(js(m["error"])), 1200)))
			}
			return obj(m["result"])
		}
		w.dispatch(m)
	}
}
func (w *wire) codex() {
	w.rpc("initialize", M{"clientInfo": M{"name": "multi_ai", "title": "Multi-AI", "version": "0.2.0"}, "capabilities": M{"experimentalApi": true}}, 18*time.Second)
	w.send(M{"jsonrpc": "2.0", "method": "initialized"})
}
func (w *wire) acp() M {
	return w.rpc("initialize", M{"protocolVersion": 1, "clientCapabilities": M{}, "clientInfo": M{"name": "multi-ai", "version": "0.2.0"}}, 18*time.Second)
}
func (w *wire) control(request M) M {
	id := uid()
	w.send(M{"type": "control_request", "request_id": id, "request": request})
	ctx, cancel := context.WithTimeout(w.ctx, 18*time.Second)
	defer cancel()
	for {
		m := w.next(ctx)
		r := obj(m["response"])
		if m["type"] == "control_response" && r["request_id"] == id {
			check(r["subtype"] == "success", "Claude 客户端未提供请求的数据")
			return obj(r["response"])
		}
		w.dispatch(m)
	}
}
func try(f func()) (err error) {
	defer func() {
		if e := recover(); e != nil {
			err = fmt.Errorf("%v", e)
		}
	}()
	f()
	return
}
