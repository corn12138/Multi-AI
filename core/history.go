package main

import (
	"bufio"
	"database/sql"
	"fmt"
	"github.com/klauspost/compress/zstd"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
)

func matches(folder, raw string) bool {
	if strings.HasPrefix(raw, "file:") {
		u, e := url.Parse(raw)
		if e != nil {
			return false
		}
		raw = filepath.FromSlash(u.Path)
		if u.Host != "" && u.Host != "localhost" {
			raw = filepath.FromSlash("//"+u.Host) + raw
		}
		if len(raw) > 3 && (raw[0] == '/' || raw[0] == '\\') && raw[2] == ':' {
			raw = raw[1:]
		}
	}
	if !filepath.IsAbs(raw) || folder == "" {
		return false
	}
	if filepath.Clean(raw) == folder {
		return true
	}
	a, e := os.Stat(folder)
	if e != nil {
		return false
	}
	b, e := os.Stat(raw)
	return e == nil && os.SameFile(a, b)
}
func nativeRows(file, query string, args ...any) (rows []M) {
	_ = try(func() {
		if _, e := os.Stat(file); e != nil {
			return
		}
		path := filepath.ToSlash(file)
		if len(path) > 1 && path[1] == ':' {
			path = "/" + path
		}
		u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro"}
		db, e := sql.Open("sqlite", u.String())
		must(e)
		defer db.Close()
		rows = (queries{db}).rows(query, args...)
	})
	return
}
func checkedPath(file, root string) (string, error) {
	if file == "" {
		return "", fmt.Errorf("未找到本机对话正文")
	}
	file, e := filepath.EvalSymlinks(file)
	if e != nil {
		return "", e
	}
	root, e = filepath.EvalSymlinks(root)
	if e != nil || !inside(root, file) {
		return "", fmt.Errorf("历史文件不在当前登录目录")
	}
	if st, e := os.Stat(file); e != nil || !st.Mode().IsRegular() {
		return "", fmt.Errorf("会话正文不是普通文件")
	}
	return file, nil
}
func records(c candidate, visit func(M) bool) error {
	path, e := checkedPath(c.file, c.root)
	if e != nil {
		return e
	}
	f, e := os.Open(path)
	if e != nil {
		return e
	}
	defer f.Close()
	var src io.Reader = f
	if strings.HasSuffix(path, ".zstd") {
		dec, e := zstd.NewReader(f, zstd.WithDecoderMaxMemory(128<<20))
		if e != nil {
			return e
		}
		defer dec.Close()
		src = dec
	}
	s := bufio.NewScanner(src)
	s.Buffer(make([]byte, 16384), 64<<20)
	for s.Scan() {
		line := s.Text()
		if strings.TrimSpace(line) == "" {
			continue
		}
		r := obj(unpack(line))
		if r == nil {
			return fmt.Errorf("会话记录尚未写入完整")
		}
		if !visit(r) {
			break
		}
	}
	return s.Err()
}

type publicMessage struct {
	role, text string
	at         int64
}

func publicText(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	var parts []string
	for _, raw := range arr(v) {
		p := obj(raw)
		if yes(p["thought"]) || yes(p["isThought"]) {
			continue
		}
		if oneOf(str(p["type"]), "text", "input_text", "output_text") || (p["type"] == nil && p["text"] != nil) {
			parts = append(parts, str(p["text"]))
		}
	}
	return strings.Join(parts, "\n")
}
func publicRecord(format string, r M) (role, text string) {
	switch format {
	case "antigravity":
		if oneOf(str(r["source"]), "USER_EXPLICIT", "USER") && r["type"] == "USER_INPUT" {
			return "user", str(r["content"])
		}
		if oneOf(str(r["source"]), "MODEL", "AGENT", "MODEL_AGENT") && r["type"] == "PLANNER_RESPONSE" {
			return "assistant", str(r["content"])
		}
	case "claude":
		m := obj(r["message"])
		role = str(m["role"])
		if r["type"] == role && oneOf(role, "user", "assistant") && !yes(r["isMeta"]) && !yes(r["isSidechain"]) {
			return role, publicText(m["content"])
		}
	case "harness":
		if r["surfaceOp"] != nil && r["surfaceOp"] != "append" {
			break
		}
		d := obj(r["data"])
		m := obj(d["message"])
		if r["type"] == "user/message" && obj(d["source"])["kind"] == "user" {
			return "user", publicText(d["content"])
		}
		if r["type"] == "assistant/message" && m["role"] == "assistant" {
			return "assistant", publicText(m["content"])
		}
	case "codex":
		p := obj(r["payload"])
		role = str(p["role"])
		if r["type"] == "response_item" && p["type"] == "message" && oneOf(role, "user", "assistant") && oneOf(str(p["recipient"]), "", "all") && oneOf(str(r["channel"]), "", "final", "commentary") && oneOf(str(p["channel"]), "", "final", "commentary") {
			return role, publicText(p["content"])
		}
	}
	return "", ""
}
func visible(source string, r M) string {
	format := source
	if source == "gemini" {
		format = "antigravity"
	} else if source == "deepseek" {
		format = "harness"
	}
	_, s := publicRecord(format, r)
	return s
}
func publicTurn(role, s string) string {
	s = strings.TrimSpace(s)
	if role == "user" {
		for _, prefix := range []string{"# AGENTS.md instructions for ", "<environment_context>", "<permissions instructions>", "<system-reminder>", "<local-command-caveat>", "<turn_aborted>"} {
			if strings.HasPrefix(s, prefix) {
				return ""
			}
		}
	}
	return safe(s)
}
func readMessages(c candidate) (out []publicMessage, err error) {
	add := func(to *[]publicMessage, role, s string, at int64) {
		s = publicTurn(role, s)
		if role != "" && s != "" {
			*to = append(*to, publicMessage{role, s, at})
		}
	}
	if c.format == "gemini-cli" {
		var session geminiSession
		if e := localJSON(c.file, c.root, 128<<20, &session); e != nil {
			return nil, e
		}
		if session.SessionID != c.native {
			return nil, fmt.Errorf("会话身份已变化")
		}
		for _, m := range session.Messages {
			switch m.Type {
			case "user":
				add(&out, "user", publicText(m.Content), timestamp(m.Timestamp))
			case "gemini", "assistant":
				add(&out, "assistant", publicText(m.Content), timestamp(m.Timestamp))
			}
		}
	} else {
		var fallback []publicMessage
		err = records(c, func(r M) bool {
			role, s := publicRecord(c.format, r)
			at := max(timestamp(r["timestamp"]), timestamp(r["created_at"]), timestamp(r["time"]))
			add(&out, role, s, at)
			if c.format == "codex" && len(out) == 0 && r["type"] == "event_msg" {
				p := obj(r["payload"])
				switch p["type"] {
				case "user_message":
					add(&fallback, "user", str(p["message"]), at)
				case "agent_message":
					if oneOf(str(p["channel"]), "", "final", "commentary") {
						add(&fallback, "assistant", str(p["message"]), at)
					}
				}
			}
			return true
		})
		if len(out) == 0 {
			out = fallback
		}
	}
	last := int64(0)
	for _, m := range out {
		if m.at != 0 {
			last = m.at
			break
		}
	}
	if last == 0 {
		last = c.at
	}
	for i := range out {
		if out[i].at == 0 {
			out[i].at = last
		}
		last = out[i].at
	}
	return
}
func (a *App) history(m M) any {
	p := a.project(str(m["projectId"]))
	found := a.histories(p)
	if m["type"] == "history.list" {
		selected := map[string]bool{}
		for _, r := range a.rows("SELECT sourceKey FROM imports WHERE projectId=?", p["id"]) {
			selected[str(r["sourceKey"])] = true
		}
		out := []M{}
		for _, c := range found {
			out = append(out, M{"key": c.key, "source": c.source, "time": c.at, "title": first(c.title, c.source+" 会话"), "selected": selected[c.key]})
		}
		sort.Slice(out, func(i, j int) bool { return num(out[i]["time"]) > num(out[j]["time"]) })
		return out
	}
	bodies := map[string]string{}
	for _, k := range list(m["keys"]) {
		if a.one("SELECT 1 FROM imports WHERE projectId=? AND sourceKey=?", p["id"], k) != nil {
			continue
		}
		c, ok := found[k]
		check(ok, "所选历史归属已变化，请刷新")
		turns, e := readMessages(c)
		must(e)
		parts := []string{}
		n := 0
		for _, m := range slices.Backward(turns) {
			parts = append(parts, cut(m.text, 24000))
			n += len(m.text)
			if n >= 24000 {
				break
			}
		}
		slices.Reverse(parts)
		check(len(parts) > 0, "所选会话没有可读取的公开消息")
		bodies[k] = strings.Join(parts, "\n")
	}
	a.tx(func(q queries) {
		for k, body := range bodies {
			c := found[k]
			q.exec("INSERT OR IGNORE INTO imports(projectId,sourceKey,title,source,body,at) VALUES(?,?,?,?,?,?)", p["id"], k, c.title, c.source, body, now())
		}
	})
	a.changed()
	return len(bodies)
}
