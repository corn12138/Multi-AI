package main

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type candidate struct {
	key, source, native, title, file, root, format string
	at                                             int64
	pinned, archived                               bool
}

func timestamp(v any) int64 {
	if n := int64(num(v)); n > 0 {
		if n < 1e11 {
			n *= 1000
		}
		return n
	}
	s := str(v)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999999999-07:00", "2006-01-02 15:04:05.999999999"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}

func localJSON(file, root string, limit int64, v any) error {
	path, err := checkedPath(file, root)
	if err != nil {
		return err
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return err
	}
	if fi.Size() > limit {
		return fmt.Errorf("会话文件超过读取上限")
	}
	return json.NewDecoder(io.LimitReader(f, limit+1)).Decode(v)
}

type discovery struct {
	aliases []string
	folder  string
	found   map[string]candidate
}

func (d discovery) add(store string, c candidate) {
	if c.native == "" {
		return
	}
	c.key = hash(c.source + "\x00" + store + "\x00" + c.native)
	c.title = cut(safe(strings.TrimSpace(c.title)), 240)
	if c.at == 0 && c.file != "" {
		if st, e := os.Stat(c.file); e == nil {
			c.at = st.ModTime().UnixMilli()
		}
	}
	d.found[c.key] = c
}
func (a *App) nativeHistoryKey(r M, id string) string {
	provider := str(r["provider"])
	root := a.profile(r)
	if path, e := filepath.EvalSymlinks(root); e == nil {
		root = path
	}
	store := root
	if r["connection"] != "api" {
		standard := a.profile(M{"provider": provider, "localProfile": true})
		switch provider {
		case "claude":
			if matches(root, standard) {
				store = "claude-local"
			}
		case "deepseek":
			if matches(root, standard) {
				store = "harness"
			}
		case "gemini":
			store = filepath.Join(root, ".gemini", "antigravity")
		}
	}
	return hash(provider + "\x00" + store + "\x00" + id)
}

func (a *App) histories(p M) map[string]candidate {
	d := discovery{folder: str(p["path"]), found: map[string]candidate{}}
	for _, r := range a.rows("SELECT path FROM project_locations WHERE projectId=?", p["id"]) {
		if alias := str(r["path"]); matches(d.folder, alias) {
			d.aliases = append(d.aliases, alias)
		}
	}
	accounts := a.accounts()
	// A project history belongs to its local folder even when its provider account is signed out.
	for _, provider := range []string{"codex", "claude", "gemini", "deepseek"} {
		accounts = append(accounts, M{"provider": provider, "localProfile": true})
	}
	seen := map[string]bool{}
	for _, acct := range accounts {
		if a.ctx.Err() != nil {
			break
		}
		root := a.profile(acct)
		provider := str(acct["provider"])
		if provider == "gateway" {
			if first(str(acct["runtimeMode"]), "builtin") != "cli" {
				continue
			}
			if str(acct["wireProtocol"]) == "anthropic" {
				provider = "claude"
			} else {
				provider = "codex"
			}
		} else if acct["connection"] == "api" {
			provider = "codex"
		}
		root, err := filepath.EvalSymlinks(root)
		if err != nil {
			continue
		}
		k := provider + "\x00" + root
		if seen[k] {
			continue
		}
		seen[k] = true
		localRoot, _ := filepath.EvalSymlinks(a.profile(M{"provider": provider, "localProfile": true}))
		switch provider {
		case "codex":
			d.codex(root)
		case "claude":
			d.claude(root, root == localRoot)
		case "gemini":
			d.google(filepath.Join(root, ".gemini"))
		case "deepseek":
			d.harness(root, root == localRoot)
		}
	}
	return d.found
}

var nativeID = regexp.MustCompile("^[A-Za-z0-9_-]+$")
var harnessLog = regexp.MustCompile(`^session(?:\.v([0-9]+))?\.jsonl(?:\.zstd)?$`)

func (d discovery) codex(root string) {
	add := func(r M, file string, archived bool) {
		src := "codex"
		if r["model_provider"] == "deepseek" {
			src = "deepseek"
		}
		if strings.Contains(strings.ToLower(js(r["source"])), "subagent") || str(r["attached_thread_parent_id"]) != "" || str(r["agent_role"]) != "" || oneOf(str(r["thread_source"]), "subagent", "memory_consolidation") {
			return
		}
		if file != "" && !inside(root, file) {
			checked, e := checkedPath(file, root)
			if e != nil {
				return
			}
			file = checked
		}
		d.add(root, candidate{source: src, format: "codex", root: root, file: file, native: str(r["id"]), title: first(str(r["name"]), str(r["title"])), at: timestamp(r["updated_at"]), pinned: yes(r["is_pinned"]), archived: archived})
	}
	idx, _ := filepath.Glob(filepath.Join(root, "state_*.sqlite"))
	sort.Sort(sort.Reverse(sort.StringSlice(idx)))
	for _, f := range idx {
		dirs := nativeRows(f, "SELECT DISTINCT cwd FROM threads")
		if dirs == nil {
			continue
		}
		fields := []string{"id", "cwd", "rollout_path"}
		for _, col := range nativeRows(f, "PRAGMA table_info(threads)") {
			name := str(col["name"])
			if oneOf(name, "title", "name", "model_provider", "updated_at", "source", "thread_source", "attached_thread_parent_id", "agent_role", "is_pinned", "archived") {
				fields = append(fields, name)
			}
		}
		for _, row := range dirs {
			cwd := str(row["cwd"])
			if !matches(d.folder, cwd) {
				continue
			}
			for _, r := range nativeRows(f, "SELECT "+strings.Join(fields, ",")+" FROM threads WHERE cwd=?", cwd) {
				add(r, str(r["rollout_path"]), yes(r["archived"]))
			}
		}
		return
	}
	for _, area := range []string{"sessions", "archived_sessions"} {
		filepath.WalkDir(filepath.Join(root, area), func(file string, de fs.DirEntry, err error) error {
			if err != nil || de.IsDir() || !strings.HasSuffix(file, ".jsonl") {
				return nil
			}
			records(candidate{file: file, root: root}, func(r M) bool {
				m := obj(r["payload"])
				if r["type"] == "session_meta" && matches(d.folder, str(m["cwd"])) {
					m["updated_at"] = r["timestamp"]
					add(m, file, area == "archived_sessions")
				}
				return false
			})
			return nil
		})
	}
}

func (d discovery) claude(root string, local bool) {
	store := root
	meta := map[string]M{}
	if local {
		store = "claude-local"
		base := filepath.Join(systemConfig(), "Claude", "claude-code-sessions")
		files, _ := filepath.Glob(filepath.Join(base, "*", "*", "local_*.json"))
		for _, file := range files {
			var r struct {
				CliSessionID   string
				Cwd            string
				OriginCwd      string
				Title          string
				LastActivityAt any
				IsArchived     bool
			}
			if localJSON(file, base, 16<<20, &r) != nil || !nativeID.MatchString(r.CliSessionID) || !(matches(d.folder, r.Cwd) || matches(d.folder, r.OriginCwd)) {
				continue
			}
			meta[r.CliSessionID] = M{"title": r.Title, "at": r.LastActivityAt, "archived": r.IsArchived, "cwd": r.Cwd}
		}
	}
	files, _ := filepath.Glob(filepath.Join(root, "projects", "*", "*.jsonl"))
	for _, file := range files {
		id := strings.TrimSuffix(filepath.Base(file), ".jsonl")
		m := meta[id]
		matched := false
		title := ""
		n := 0
		side := false
		records(candidate{file: file, root: root}, func(r M) bool {
			n++
			if yes(r["isSidechain"]) {
				side = true
				return false
			}
			if dir := str(r["cwd"]); dir != "" {
				if !matches(d.folder, dir) && !(m != nil && matches(str(m["cwd"]), dir)) {
					return false
				}
				matched = true
			}
			if r["type"] == "user" {
				title = visible("claude", r)
			}
			return n < 80 && !(matched && title != "")
		})
		if side {
			delete(meta, id)
			continue
		}
		if !matched {
			continue
		}
		d.add(store, candidate{source: "claude", format: "claude", native: id, title: first(str(m["title"]), title), file: file, root: root, at: timestamp(m["at"]), archived: yes(m["archived"])})
		delete(meta, id)
	}
	for id, m := range meta {
		d.add(store, candidate{source: "claude", format: "claude", native: id, title: str(m["title"]), root: root, at: timestamp(m["at"]), archived: yes(m["archived"])})
	}
}

type geminiSession struct {
	SessionID   string
	ProjectHash string
	LastUpdated any
	Messages    []struct {
		Type      string
		Content   any
		Timestamp any
	}
}

func (d discovery) google(base string) {
	root := filepath.Join(base, "antigravity")
	db := filepath.Join(root, "conversation_summaries.db")
	fields := "conversation_id,title,last_modified_time,workspace_uris"
	for _, r := range nativeRows(db, "PRAGMA table_info(conversation_summaries)") {
		if n := str(r["name"]); oneOf(n, "parent_conversation_id", "nesting_depth") {
			fields += "," + n
		}
	}
	for _, r := range nativeRows(db, "SELECT "+fields+" FROM conversation_summaries WHERE workspace_uris IS NOT NULL") {
		id := str(r["conversation_id"])
		if !nativeID.MatchString(id) || num(r["nesting_depth"]) > 0 || str(r["parent_conversation_id"]) != "" {
			continue
		}
		raw := str(r["workspace_uris"])
		uris := arr(unpack(raw))
		if len(uris) == 0 {
			for _, u := range strings.FieldsFunc(first(str(unpack(raw)), raw), func(c rune) bool { return c == ',' || c == '\n' }) {
				uris = append(uris, strings.TrimSpace(u))
			}
		}
		for _, uri := range uris {
			if matches(d.folder, first(str(uri), str(obj(uri)["uri"]))) {
				d.add(root, candidate{source: "gemini", format: "antigravity", native: id, title: str(r["title"]), file: filepath.Join(root, "brain", id, ".system_generated", "logs", "transcript.jsonl"), root: root, at: timestamp(r["last_modified_time"])})
				break
			}
		}
	}
	hashName := hash(d.folder)
	dirs := map[string]bool{hashName: true}
	hashes := map[string]bool{hashName: true}
	for _, alias := range d.aliases {
		key := hash(alias)
		dirs[key] = true
		hashes[key] = true
	}
	var registry struct{ Projects map[string]string }
	if localJSON(filepath.Join(base, "projects.json"), base, 4<<20, &registry) == nil {
		for path, name := range registry.Projects {
			if matches(d.folder, path) && filepath.Base(name) == name && filepath.IsLocal(name) {
				dirs[name] = true
			}
		}
	}
	roots, _ := filepath.Glob(filepath.Join(base, "tmp", "*", ".project_root"))
	for _, marker := range roots {
		if checked, e := checkedPath(marker, base); e == nil {
			if b, e := os.ReadFile(checked); e == nil && matches(d.folder, strings.TrimSpace(string(b))) {
				dirs[filepath.Base(filepath.Dir(marker))] = true
			}
		}
	}
	for dir := range dirs {
		files, _ := filepath.Glob(filepath.Join(base, "tmp", dir, "chats", "session-*.json"))
		for _, file := range files {
			var header struct {
				SessionID, ProjectHash, Summary string
				LastUpdated                     any
			}
			if localJSON(file, base, 128<<20, &header) != nil || !nativeID.MatchString(header.SessionID) {
				continue
			}
			if header.ProjectHash != "" && hashes[dir] && header.ProjectHash != dir {
				continue
			}
			d.add(base, candidate{source: "gemini", format: "gemini-cli", root: base, file: file, native: header.SessionID, title: header.Summary, at: timestamp(header.LastUpdated)})
		}
	}
}

func (d discovery) harness(root string, local bool) {
	store := root
	if local {
		store = "harness"
	}
	paths, _ := filepath.Glob(filepath.Join(root, "sessions", "*", "*", "session*.jsonl*"))
	gens := map[string]int{}
	latest := map[string]string{}
	for _, f := range paths {
		m := harnessLog.FindStringSubmatch(filepath.Base(f))
		if m == nil {
			continue
		}
		n, _ := strconv.Atoi(m[1])
		dir := filepath.Dir(f)
		if latest[dir] == "" || n > gens[dir] || n == gens[dir] && !strings.HasSuffix(f, ".zstd") {
			latest[dir] = f
			gens[dir] = n
		}
	}
	for _, f := range latest {
		c := candidate{file: f, root: root, source: "deepseek", format: "harness"}
		n := 0
		records(c, func(r M) bool {
			n++
			if n == 1 {
				if r["type"] != "session" || !matches(d.folder, str(r["cwd"])) || num(r["delegationDepth"]) > 0 {
					return false
				}
				c.native = str(r["id"])
				c.title = str(r["title"])
			}
			if c.title == "" && r["type"] == "user/message" {
				c.title = visible("deepseek", r)
			}
			return n < 40 && c.title == ""
		})
		if c.native != "" {
			d.add(store, c)
		}
	}
}
