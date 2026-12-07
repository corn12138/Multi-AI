package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"
)

type skillEntry struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Path        string `json:"path"`
}

type commandEntry struct {
	Slash       string `json:"slash"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Path        string `json:"path"`
	Ecosystem   string `json:"ecosystem"`
	PluginName  string `json:"pluginName"`
	Body        string `json:"-"`
}

type ruleEntry struct {
	Name    string `json:"name"`
	Trigger string `json:"trigger"`
	Path    string `json:"path"`
	Body    string `json:"-"`
}

type mcpServerSpec struct {
	Name      string            `json:"name"`
	Transport string            `json:"transport"` // "stdio" | "http"
	Command   string            `json:"-"`
	Args      []string          `json:"-"`
	Env       map[string]string `json:"-"`
	Cwd       string            `json:"-"`
	URL       string            `json:"-"`
	Headers   map[string]string `json:"-"`
	Target    string            `json:"target"`
	EnvKeys   []string          `json:"envKeys,omitempty"`
}

type pluginBundle struct {
	Key             string          `json:"key"`
	Name            string          `json:"name"`
	DisplayName     string          `json:"displayName"`
	Description     string          `json:"description"`
	Version         string          `json:"version,omitempty"`
	Ecosystem       string          `json:"ecosystem"` // "codex" | "claude" | "gemini" | "agents" | "workspace" | "custom"
	Kind            string          `json:"kind"`      // "plugin" | "skill" | "mcp" | "commands"
	RootPath        string          `json:"rootPath"`
	Removable       bool            `json:"removable"`
	Enabled         bool            `json:"enabled"`
	DefaultDisabled bool            `json:"defaultDisabled,omitempty"`
	Skills          []skillEntry    `json:"skills,omitempty"`
	Commands        []commandEntry  `json:"commands,omitempty"`
	Rules           []ruleEntry     `json:"rules,omitempty"`
	MCPServers      []mcpServerSpec `json:"mcpServers,omitempty"`
}

func parseMarkdownFrontmatter(raw string) (meta map[string]string, body string) {
	meta = map[string]string{}
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	if !strings.HasPrefix(normalized, "---\n") {
		return meta, strings.TrimSpace(normalized)
	}
	rest := normalized[4:]
	end := strings.Index(rest, "\n---\n")
	if end < 0 {
		if strings.HasSuffix(rest, "\n---") {
			end = len(rest) - 4
			body = ""
		} else {
			return meta, strings.TrimSpace(normalized)
		}
	} else {
		body = strings.TrimSpace(rest[end+5:])
	}
	lines := strings.Split(rest[:end], "\n")
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
			continue
		}
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if val == ">-" || val == ">" || val == "|" || val == "|-" || val == "" {
			var block []string
			fold := strings.HasPrefix(val, ">")
			for i+1 < len(lines) && (strings.HasPrefix(lines[i+1], " ") || strings.HasPrefix(lines[i+1], "\t") || strings.TrimSpace(lines[i+1]) == "") {
				i++
				sub := strings.TrimSpace(lines[i])
				if sub != "" {
					block = append(block, sub)
				}
			}
			if len(block) > 0 {
				sep := "\n"
				if fold || val == "" {
					sep = " "
				}
				meta[key] = strings.Join(block, sep)
				continue
			}
		}
		meta[key] = strings.Trim(val, `"'`)
	}
	return meta, body
}

func firstParagraphSummary(body, fallback string) string {
	for _, line := range strings.Split(body, "\n") {
		t := strings.TrimSpace(strings.TrimLeft(line, "#>* -"))
		if t != "" {
			return cut(t, 180)
		}
	}
	return fallback
}

func readSkillFile(skillFile, defaultName string) *skillEntry {
	info, err := os.Stat(skillFile)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 512<<10 {
		return nil
	}
	b, err := os.ReadFile(skillFile)
	if err != nil || !utf8.Valid(b) {
		return nil
	}
	meta, body := parseMarkdownFrontmatter(string(b))
	name := first(meta["name"], defaultName)
	desc := first(meta["description"], firstParagraphSummary(body, name+" 技能指令"))
	if name == "" {
		return nil
	}
	return &skillEntry{
		Name:        name,
		Description: cut(desc, 220),
		Path:        skillFile,
	}
}

func scanSkillsDir(dir string) []skillEntry {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []skillEntry
	for _, e := range entries {
		sub := filepath.Join(dir, e.Name())
		fi, serr := os.Stat(sub)
		if serr != nil || !fi.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if sk := readSkillFile(filepath.Join(sub, "SKILL.md"), e.Name()); sk != nil {
			out = append(out, *sk)
		}
	}
	return out
}

func scanMarkdownCommandsDir(dir, ecosystem, pluginName string) []commandEntry {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []commandEntry
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".md") || strings.HasPrefix(name, "_") || strings.HasPrefix(name, ".") {
			continue
		}
		full := filepath.Join(dir, name)
		info, ierr := e.Info()
		if ierr != nil || info.Size() > 256<<10 {
			continue
		}
		raw, rerr := os.ReadFile(full)
		if rerr != nil || !utf8.Valid(raw) {
			continue
		}
		stem := strings.TrimSuffix(name, ".md")
		meta, body := parseMarkdownFrontmatter(string(raw))
		if strings.TrimSpace(body) == "" {
			continue
		}
		slash := stem
		if pluginName != "" && !strings.HasPrefix(slash, pluginName+":") {
			slash = pluginName + ":" + stem
		}
		out = append(out, commandEntry{
			Slash:       slash,
			Name:        first(meta["name"], stem),
			Description: cut(first(meta["description"], firstParagraphSummary(body, "/"+slash+" 命令")), 200),
			Path:        full,
			Ecosystem:   ecosystem,
			PluginName:  pluginName,
			Body:        body,
		})
	}
	return out
}

func parseGeminiCommandTOML(raw string) (desc, prompt string) {
	text := strings.ReplaceAll(raw, "\r\n", "\n")
	extractKey := func(key string) string {
		lines := strings.Split(text, "\n")
		for i := 0; i < len(lines); i++ {
			line := strings.TrimSpace(lines[i])
			if strings.HasPrefix(line, "#") {
				continue
			}
			k, v, ok := strings.Cut(line, "=")
			if !ok || strings.TrimSpace(k) != key {
				continue
			}
			val := strings.TrimSpace(v)
			for _, delim := range []string{`"""`, `'''`} {
				if strings.HasPrefix(val, delim) {
					rest := val[3:]
					if end := strings.Index(rest, delim); end >= 0 {
						return strings.TrimSpace(rest[:end])
					}
					var buf []string
					buf = append(buf, rest)
					for i+1 < len(lines) {
						i++
						if end := strings.Index(lines[i], delim); end >= 0 {
							buf = append(buf, lines[i][:end])
							break
						}
						buf = append(buf, lines[i])
					}
					return strings.TrimSpace(strings.Join(buf, "\n"))
				}
			}
			return strings.Trim(val, `"'`)
		}
		return ""
	}
	return extractKey("description"), extractKey("prompt")
}

func scanGeminiTOMLCommandsDir(rootDir, pluginName string) []commandEntry {
	info, err := os.Stat(rootDir)
	if err != nil || !info.IsDir() {
		return nil
	}
	var out []commandEntry
	_ = filepath.WalkDir(rootDir, func(p string, d os.DirEntry, werr error) error {
		if werr != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".toml") {
			return nil
		}
		fi, ierr := d.Info()
		if ierr != nil || fi.Size() > 256<<10 {
			return nil
		}
		raw, rerr := os.ReadFile(p)
		if rerr != nil || !utf8.Valid(raw) {
			return nil
		}
		desc, prompt := parseGeminiCommandTOML(string(raw))
		if prompt == "" {
			return nil
		}
		rel, _ := filepath.Rel(rootDir, p)
		stem := strings.ReplaceAll(strings.TrimSuffix(filepath.ToSlash(rel), ".toml"), "/", "-")
		slash := stem
		if pluginName != "" {
			slash = pluginName + ":" + stem
		}
		out = append(out, commandEntry{
			Slash:       slash,
			Name:        stem,
			Description: cut(first(desc, firstParagraphSummary(prompt, "/"+slash+" 命令")), 200),
			Path:        p,
			Ecosystem:   "gemini",
			PluginName:  pluginName,
			Body:        prompt,
		})
		return nil
	})
	return out
}

func scanRulesDir(dir string) []ruleEntry {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []ruleEntry
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		full := filepath.Join(dir, e.Name())
		fi, ierr := e.Info()
		if ierr != nil || fi.Size() > 64<<10 {
			continue
		}
		raw, rerr := os.ReadFile(full)
		if rerr != nil || !utf8.Valid(raw) {
			continue
		}
		meta, body := parseMarkdownFrontmatter(string(raw))
		if body == "" {
			continue
		}
		out = append(out, ruleEntry{
			Name:    strings.TrimSuffix(e.Name(), ".md"),
			Trigger: first(meta["trigger"], "always_on"),
			Path:    full,
			Body:    cut(body, 12000),
		})
	}
	return out
}

func expandPluginRootVar(s, pluginRoot string) string {
	if pluginRoot == "" {
		return s
	}
	s = strings.ReplaceAll(s, "${CLAUDE_PLUGIN_ROOT}", pluginRoot)
	s = strings.ReplaceAll(s, "${CODEX_PLUGIN_ROOT}", pluginRoot)
	s = strings.ReplaceAll(s, "${PLUGIN_ROOT}", pluginRoot)
	return s
}

func parseMCPJSONFile(file, pluginRoot string) []mcpServerSpec {
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 2<<20 {
		return nil
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	var doc M
	if json.Unmarshal(raw, &doc) != nil || doc == nil {
		return nil
	}
	serversMap := obj(doc["mcpServers"])
	if len(serversMap) == 0 && doc["mcpServers"] == nil {
		// Some .mcp.json files put server entries directly at top-level if they have command/url.
		for _, v := range doc {
			if m := obj(v); len(m) > 0 && (str(m["command"]) != "" || str(m["url"]) != "" || str(m["httpUrl"]) != "") {
				serversMap = doc
				break
			}
		}
	}
	if len(serversMap) == 0 {
		return nil
	}
	names := sortedKeys(serversMap)
	var out []mcpServerSpec
	for _, name := range names {
		cfg := obj(serversMap[name])
		if len(cfg) == 0 || yes(cfg["disabled"]) {
			continue
		}
		cmd := expandPluginRootVar(strings.TrimSpace(str(cfg["command"])), pluginRoot)
		remoteURL := strings.TrimSpace(first(str(cfg["httpUrl"]), str(cfg["url"])))
		if cmd == "" && remoteURL == "" {
			continue
		}
		spec := mcpServerSpec{
			Name:    name,
			Env:     map[string]string{},
			Headers: map[string]string{},
		}
		for _, a := range list(cfg["args"]) {
			spec.Args = append(spec.Args, expandPluginRootVar(a, pluginRoot))
		}
		if cwd := expandPluginRootVar(strings.TrimSpace(str(cfg["cwd"])), pluginRoot); cwd != "" {
			spec.Cwd = cwd
		}
		for k, v := range obj(cfg["env"]) {
			sv := expandPluginRootVar(str(v), pluginRoot)
			if k != "" && sv != "" {
				spec.Env[k] = sv
				spec.EnvKeys = append(spec.EnvKeys, k)
			}
		}
		sort.Strings(spec.EnvKeys)
		for k, v := range obj(cfg["headers"]) {
			if k != "" && str(v) != "" {
				spec.Headers[k] = str(v)
			}
		}
		if cmd != "" {
			spec.Transport = "stdio"
			spec.Command = cmd
			spec.Target = filepath.Base(cmd)
		} else {
			spec.Transport = "http"
			spec.URL = remoteURL
			if u, uerr := url.Parse(remoteURL); uerr == nil && u.Host != "" {
				spec.Target = u.Host + u.Path
			} else {
				spec.Target = remoteURL
			}
		}
		out = append(out, spec)
	}
	return out
}

func parseTOMLStringArray(raw string) []string {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(s, "[") || !strings.HasSuffix(s, "]") {
		return nil
	}
	var arr []string
	if json.Unmarshal([]byte(s), &arr) == nil {
		return arr
	}
	inner := strings.TrimSpace(s[1 : len(s)-1])
	if inner == "" {
		return nil
	}
	for _, part := range strings.Split(inner, ",") {
		p := strings.Trim(strings.TrimSpace(part), `"'`)
		if p != "" {
			arr = append(arr, p)
		}
	}
	return arr
}

func parseCodexMCPTOML(file string) []mcpServerSpec {
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 2<<20 {
		return nil
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	byName := map[string]*mcpServerSpec{}
	disabled := map[string]bool{}
	sectionServer := ""
	subTable := ""

	for _, line := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		if strings.HasPrefix(t, "[") && strings.HasSuffix(t, "]") {
			header := strings.TrimSpace(t[1 : len(t)-1])
			sectionServer = ""
			subTable = ""
			if after, ok := strings.CutPrefix(header, "mcp_servers."); ok {
				parts := strings.Split(after, ".")
				srvName := strings.Trim(parts[0], `"'`)
				if srvName != "" {
					sectionServer = srvName
					if byName[srvName] == nil {
						byName[srvName] = &mcpServerSpec{Name: srvName, Env: map[string]string{}, Headers: map[string]string{}}
					}
					if len(parts) > 1 {
						subTable = strings.Trim(parts[1], `"'`)
					}
				}
			}
			continue
		}
		if sectionServer == "" {
			continue
		}
		k, v, ok := strings.Cut(t, "=")
		if !ok {
			continue
		}
		key := strings.Trim(strings.TrimSpace(k), `"'`)
		val := strings.TrimSpace(v)
		if idx := strings.Index(val, " #"); idx >= 0 {
			val = strings.TrimSpace(val[:idx])
		}
		spec := byName[sectionServer]
		switch subTable {
		case "env":
			sv := strings.Trim(val, `"'`)
			if key != "" && sv != "" {
				spec.Env[key] = sv
				spec.EnvKeys = append(spec.EnvKeys, key)
			}
		case "http_headers":
			sv := strings.Trim(val, `"'`)
			if key != "" && sv != "" {
				spec.Headers[key] = sv
			}
		case "":
			switch key {
			case "command":
				spec.Command = strings.Trim(val, `"'`)
			case "args":
				spec.Args = parseTOMLStringArray(val)
			case "cwd":
				spec.Cwd = strings.Trim(val, `"'`)
			case "url":
				spec.URL = strings.Trim(val, `"'`)
			case "bearer_token_env_var":
				envName := strings.Trim(val, `"'`)
				if envName != "" {
					if tok := os.Getenv(envName); tok != "" {
						spec.Headers["Authorization"] = "Bearer " + tok
					}
					spec.EnvKeys = append(spec.EnvKeys, envName)
				}
			case "enabled":
				if val == "false" {
					disabled[sectionServer] = true
				}
			case "disabled":
				if val == "true" {
					disabled[sectionServer] = true
				}
			}
		}
	}

	names := make([]string, 0, len(byName))
	for k := range byName {
		names = append(names, k)
	}
	sort.Strings(names)
	var out []mcpServerSpec
	for _, n := range names {
		if disabled[n] {
			continue
		}
		s := byName[n]
		sort.Strings(s.EnvKeys)
		if s.Command != "" {
			s.Transport = "stdio"
			s.Target = filepath.Base(s.Command)
			out = append(out, *s)
		} else if s.URL != "" {
			s.Transport = "http"
			if u, uerr := url.Parse(s.URL); uerr == nil && u.Host != "" {
				s.Target = u.Host + u.Path
			} else {
				s.Target = s.URL
			}
			out = append(out, *s)
		}
	}
	return out
}

func loadPluginBundleFromDir(dir, defaultEcosystem string, defaultDisabled, removable bool) *pluginBundle {
	var manifestFile, detectedEco string
	candidates := [][2]string{
		{filepath.Join(dir, ".codex-plugin", "plugin.json"), "codex"},
		{filepath.Join(dir, ".claude-plugin", "plugin.json"), "claude"},
		{filepath.Join(dir, "plugin.json"), "gemini"},
		{filepath.Join(dir, "gemini-extension.json"), "gemini"},
	}
	for _, c := range candidates {
		if st, err := os.Stat(c[0]); err == nil && st.Mode().IsRegular() {
			manifestFile = c[0]
			detectedEco = c[1]
			break
		}
	}
	eco := first(defaultEcosystem, detectedEco, "custom")
	var manifest M
	if manifestFile != "" {
		if raw, err := os.ReadFile(manifestFile); err == nil {
			_ = json.Unmarshal(raw, &manifest)
		}
	}

	name := first(str(manifest["name"]), filepath.Base(dir))
	iface := obj(manifest["interface"])
	displayName := first(str(manifest["displayName"]), str(iface["displayName"]), name)
	desc := first(str(manifest["description"]), str(iface["shortDescription"]), str(iface["longDescription"]))
	version := str(manifest["version"])

	skills := scanSkillsDir(filepath.Join(dir, "skills"))
	if singleSkill := readSkillFile(filepath.Join(dir, "SKILL.md"), name); singleSkill != nil {
		skills = append([]skillEntry{*singleSkill}, skills...)
		if manifestFile == "" {
			desc = first(desc, singleSkill.Description)
		}
	}

	commands := append(
		scanMarkdownCommandsDir(filepath.Join(dir, "commands"), eco, name),
		scanGeminiTOMLCommandsDir(filepath.Join(dir, "commands"), name)...,
	)
	rules := scanRulesDir(filepath.Join(dir, "rules"))

	var mcps []mcpServerSpec
	for _, mcpFile := range []string{filepath.Join(dir, ".mcp.json"), filepath.Join(dir, "mcp_config.json")} {
		mcps = append(mcps, parseMCPJSONFile(mcpFile, dir)...)
	}

	if manifestFile == "" && len(skills) == 0 && len(commands) == 0 && len(rules) == 0 && len(mcps) == 0 {
		return nil
	}
	kind := "plugin"
	if manifestFile == "" {
		switch {
		case len(skills) == 1 && len(commands) == 0 && len(mcps) == 0:
			kind = "skill"
		case len(mcps) > 0 && len(skills) == 0 && len(commands) == 0:
			kind = "mcp"
		case len(commands) > 0 && len(skills) == 0:
			kind = "commands"
		}
	}
	if desc == "" {
		parts := []string{}
		if len(skills) > 0 {
			parts = append(parts, fmt.Sprintf("%d 项技能", len(skills)))
		}
		if len(commands) > 0 {
			parts = append(parts, fmt.Sprintf("%d 条命令", len(commands)))
		}
		if len(mcps) > 0 {
			parts = append(parts, fmt.Sprintf("%d 个 MCP 服务", len(mcps)))
		}
		desc = strings.Join(parts, " · ")
	}
	realDir := dir
	if r, err := filepath.EvalSymlinks(dir); err == nil {
		realDir = r
	}
	return &pluginBundle{
		Key:             eco + ":" + hash(realDir)[:16],
		Name:            name,
		DisplayName:     displayName,
		Description:     cut(desc, 260),
		Version:         version,
		Ecosystem:       eco,
		Kind:            kind,
		RootPath:        dir,
		Removable:       removable,
		DefaultDisabled: defaultDisabled,
		Skills:          skills,
		Commands:        commands,
		Rules:           rules,
		MCPServers:      mcps,
	}
}

func (a *App) toggleMap() map[string]int {
	out := map[string]int{}
	for _, r := range a.rows("SELECT pluginKey,disabled FROM plugin_toggles") {
		out[str(r["pluginKey"])] = int(num(r["disabled"]))
	}
	return out
}

func applyBundleToggle(b *pluginBundle, toggles map[string]int) {
	if v, exists := toggles[b.Key]; exists {
		b.Enabled = v == 0
	} else {
		b.Enabled = !b.DefaultDisabled
	}
}

func (a *App) discoverPlugins(projectPath string) []pluginBundle {
	toggles := a.toggleMap()
	seenRoots := map[string]bool{}
	var bundles []pluginBundle

	addBundle := func(b *pluginBundle) {
		if b == nil {
			return
		}
		real := b.RootPath
		if r, err := filepath.EvalSymlinks(real); err == nil {
			real = r
		}
		if real != "" && b.Kind != "mcp" {
			if seenRoots[real] {
				return
			}
			seenRoots[real] = true
		}
		applyBundleToggle(b, toggles)
		bundles = append(bundles, *b)
	}

	addSkillFolder := func(parentDir, eco string) {
		entries, err := os.ReadDir(parentDir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), ".") {
				continue
			}
			sub := filepath.Join(parentDir, e.Name())
			if fi, serr := os.Stat(sub); serr == nil && fi.IsDir() {
				addBundle(loadPluginBundleFromDir(sub, eco, false, false))
			}
		}
	}

	userHome := home()
	codexHome := first(os.Getenv("CODEX_HOME"), filepath.Join(userHome, ".codex"))
	claudeHome := first(os.Getenv("CLAUDE_CONFIG_DIR"), filepath.Join(userHome, ".claude"))
	geminiHome := filepath.Join(userHome, ".gemini")

	// 1. Codex plugins cache (~/.codex/plugins/cache/<source>/<plugin>/<ver>) & direct ~/.codex/plugins/<plugin>
	if sources, err := os.ReadDir(filepath.Join(codexHome, "plugins", "cache")); err == nil {
		for _, src := range sources {
			if !src.IsDir() || strings.HasPrefix(src.Name(), ".") {
				continue
			}
			// Skip bundled system-internal tools that only work inside Codex Desktop webview.
			if src.Name() == "openai-bundled" {
				continue
			}
			srcPath := filepath.Join(codexHome, "plugins", "cache", src.Name())
			plugins, perr := os.ReadDir(srcPath)
			if perr != nil {
				continue
			}
			seenPluginName := map[string]bool{}
			for _, pl := range plugins {
				if !pl.IsDir() || strings.HasPrefix(pl.Name(), ".") || seenPluginName[pl.Name()] {
					continue
				}
				plDir := filepath.Join(srcPath, pl.Name())
				if b := loadPluginBundleFromDir(plDir, "codex", false, false); b != nil {
					seenPluginName[pl.Name()] = true
					addBundle(b)
					continue
				}
				vers, verr := os.ReadDir(plDir)
				if verr != nil {
					continue
				}
				for i := len(vers) - 1; i >= 0; i-- {
					if !vers[i].IsDir() || strings.HasPrefix(vers[i].Name(), ".") {
						continue
					}
					verDir := filepath.Join(plDir, vers[i].Name())
					if b := loadPluginBundleFromDir(verDir, "codex", false, false); b != nil {
						seenPluginName[pl.Name()] = true
						addBundle(b)
						break
					}
				}
			}
		}
	}
	addSkillFolder(filepath.Join(codexHome, "skills"), "codex")
	if cmds := scanMarkdownCommandsDir(filepath.Join(codexHome, "prompts"), "codex", ""); len(cmds) > 0 {
		b := &pluginBundle{
			Key:         "codex:prompts",
			Name:        "codex-prompts",
			DisplayName: "Codex 自定义命令",
			Description: fmt.Sprintf("来自 ~/.codex/prompts 的 %d 条斜杠提示词", len(cmds)),
			Ecosystem:   "codex",
			Kind:        "commands",
			RootPath:    filepath.Join(codexHome, "prompts"),
			Commands:    cmds,
		}
		addBundle(b)
	}
	for _, srv := range parseCodexMCPTOML(filepath.Join(codexHome, "config.toml")) {
		b := &pluginBundle{
			Key:         "codex:mcp:" + srv.Name,
			Name:        srv.Name,
			DisplayName: srv.Name,
			Description: fmt.Sprintf("Codex MCP 服务 (%s · %s)", srv.Transport, srv.Target),
			Ecosystem:   "codex",
			Kind:        "mcp",
			RootPath:    filepath.Join(codexHome, "config.toml"),
			MCPServers:  []mcpServerSpec{srv},
		}
		addBundle(b)
	}

	// 2. Claude plugins, skills, commands, and ~/.claude.json MCPs
	addSkillFolder(filepath.Join(claudeHome, "plugins"), "claude")
	addSkillFolder(filepath.Join(claudeHome, "skills"), "claude")
	if cmds := scanMarkdownCommandsDir(filepath.Join(claudeHome, "commands"), "claude", ""); len(cmds) > 0 {
		b := &pluginBundle{
			Key:         "claude:commands",
			Name:        "claude-commands",
			DisplayName: "Claude Code 斜杠命令",
			Description: fmt.Sprintf("来自 ~/.claude/commands 的 %d 条命令", len(cmds)),
			Ecosystem:   "claude",
			Kind:        "commands",
			RootPath:    filepath.Join(claudeHome, "commands"),
			Commands:    cmds,
		}
		addBundle(b)
	}
	for _, claudeMCPPath := range []string{filepath.Join(userHome, ".claude.json"), filepath.Join(claudeHome, ".claude.json")} {
		for _, srv := range parseMCPJSONFile(claudeMCPPath, claudeHome) {
			b := &pluginBundle{
				Key:         "claude:mcp:" + srv.Name,
				Name:        srv.Name,
				DisplayName: srv.Name,
				Description: fmt.Sprintf("Claude MCP 服务 (%s · %s)", srv.Transport, srv.Target),
				Ecosystem:   "claude",
				Kind:        "mcp",
				RootPath:    claudeMCPPath,
				MCPServers:  []mcpServerSpec{srv},
			}
			addBundle(b)
		}
	}

	// 3. Gemini / Antigravity plugins, extensions, skills, commands, and MCPs
	addSkillFolder(filepath.Join(geminiHome, "config", "plugins"), "gemini")
	addSkillFolder(filepath.Join(geminiHome, "extensions"), "gemini")
	addSkillFolder(filepath.Join(geminiHome, "config", "skills"), "gemini")
	if cmds := scanGeminiTOMLCommandsDir(filepath.Join(geminiHome, "commands"), ""); len(cmds) > 0 {
		b := &pluginBundle{
			Key:         "gemini:commands",
			Name:        "gemini-commands",
			DisplayName: "Gemini CLI 斜杠命令",
			Description: fmt.Sprintf("来自 ~/.gemini/commands 的 %d 条命令", len(cmds)),
			Ecosystem:   "gemini",
			Kind:        "commands",
			RootPath:    filepath.Join(geminiHome, "commands"),
			Commands:    cmds,
		}
		addBundle(b)
	}
	for _, gmPath := range []string{filepath.Join(geminiHome, "config", "mcp_config.json"), filepath.Join(geminiHome, "settings.json")} {
		for _, srv := range parseMCPJSONFile(gmPath, geminiHome) {
			b := &pluginBundle{
				Key:         "gemini:mcp:" + srv.Name,
				Name:        srv.Name,
				DisplayName: srv.Name,
				Description: fmt.Sprintf("Gemini MCP 服务 (%s · %s)", srv.Transport, srv.Target),
				Ecosystem:   "gemini",
				Kind:        "mcp",
				RootPath:    gmPath,
				MCPServers:  []mcpServerSpec{srv},
			}
			addBundle(b)
		}
	}

	// 4. Shared ~/.agents/skills & User-imported custom plugin roots
	addSkillFolder(filepath.Join(userHome, ".agents", "skills"), "agents")
	for _, row := range a.rows("SELECT path FROM plugin_roots ORDER BY added DESC") {
		root := str(row["path"])
		if b := loadPluginBundleFromDir(root, "", false, true); b != nil {
			b.Key = "custom:" + hash(root)[:16]
			addBundle(b)
			continue
		}
		// Also support importing a parent folder that holds multiple plugin/skill subfolders!
		if entries, err := os.ReadDir(root); err == nil {
			for _, e := range entries {
				if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
					continue
				}
				sub := filepath.Join(root, e.Name())
				if b := loadPluginBundleFromDir(sub, "", false, true); b != nil {
					b.Key = "custom:" + hash(sub)[:16]
					b.RootPath = root
					addBundle(b)
				}
			}
		}
	}

	// 5. Project workspace customizations (.agents, .claude, .codex, .mcp.json)
	if projectPath != "" {
		addSkillFolder(filepath.Join(projectPath, ".agents", "skills"), "workspace")
		addSkillFolder(filepath.Join(projectPath, ".claude", "skills"), "workspace")
		addSkillFolder(filepath.Join(projectPath, ".codex", "skills"), "workspace")
		if b := loadPluginBundleFromDir(projectPath, "workspace", true, false); b != nil {
			// Security: if workspace root has .mcp.json, defaultDisabled=true requires explicit user opt-in before spawning workspace MCP commands.
			if len(b.MCPServers) == 0 {
				b.DefaultDisabled = false
				applyBundleToggle(b, toggles)
			}
			addBundle(b)
		}
		if cmds := scanMarkdownCommandsDir(filepath.Join(projectPath, ".claude", "commands"), "workspace", ""); len(cmds) > 0 {
			addBundle(&pluginBundle{
				Key:         "workspace:claude-cmds:" + hash(projectPath)[:12],
				Name:        "project-commands",
				DisplayName: "项目本地斜杠命令",
				Description: fmt.Sprintf("当前仓库 .claude/commands 下的 %d 条命令", len(cmds)),
				Ecosystem:   "workspace",
				Kind:        "commands",
				RootPath:    filepath.Join(projectPath, ".claude", "commands"),
				Commands:    cmds,
			})
		}
		if rules := scanRulesDir(filepath.Join(projectPath, ".agents", "rules")); len(rules) > 0 {
			addBundle(&pluginBundle{
				Key:         "workspace:rules:" + hash(projectPath)[:12],
				Name:        "project-rules",
				DisplayName: "项目 .agents/rules 规范",
				Description: fmt.Sprintf("当前仓库 .agents/rules 下的 %d 条规范", len(rules)),
				Ecosystem:   "workspace",
				Kind:        "plugin",
				RootPath:    filepath.Join(projectPath, ".agents", "rules"),
				Rules:       rules,
			})
		}
	}

	return bundles
}

type activeEcosystem struct {
	Skills       []skillEntry
	Commands     []commandEntry
	Rules        []ruleEntry
	MCPServers   []mcpServerSpec
	AllowedRoots []string
}

func (a *App) resolveActiveEcosystem(projectPath string) activeEcosystem {
	var out activeEcosystem
	seenSkill := map[string]bool{}
	seenSlash := map[string]bool{}
	seenMCP := map[string]bool{}
	seenRoot := map[string]bool{}

	bundles := a.discoverPlugins(projectPath)
	// Put workspace bundles first so project-specific skills override global ones of the same name.
	sort.SliceStable(bundles, func(i, j int) bool {
		return (bundles[i].Ecosystem == "workspace") && (bundles[j].Ecosystem != "workspace")
	})

	for _, b := range bundles {
		if !b.Enabled {
			continue
		}
		if b.RootPath != "" && !seenRoot[b.RootPath] {
			seenRoot[b.RootPath] = true
			out.AllowedRoots = append(out.AllowedRoots, b.RootPath)
		}
		for _, sk := range b.Skills {
			key := strings.ToLower(sk.Name)
			if !seenSkill[key] {
				seenSkill[key] = true
				out.Skills = append(out.Skills, sk)
			}
		}
		for _, cmd := range b.Commands {
			key := strings.ToLower(cmd.Slash)
			if !seenSlash[key] {
				seenSlash[key] = true
				out.Commands = append(out.Commands, cmd)
			}
		}
		for _, rl := range b.Rules {
			if rl.Trigger == "always_on" || rl.Trigger == "" {
				out.Rules = append(out.Rules, rl)
			}
		}
		for _, srv := range b.MCPServers {
			name := srv.Name
			if seenMCP[name] {
				name = b.Ecosystem + "-" + srv.Name
			}
			if !seenMCP[name] {
				seenMCP[name] = true
				srv.Name = name
				out.MCPServers = append(out.MCPServers, srv)
			}
		}
	}
	return out
}

func expandSlashInput(rawMsg string, eco activeEcosystem) string {
	trimmed := strings.TrimSpace(rawMsg)
	if !strings.HasPrefix(trimmed, "/") || len(trimmed) < 2 {
		return rawMsg
	}
	firstToken, restArgs, _ := strings.Cut(trimmed[1:], " ")
	if nl := strings.IndexByte(firstToken, '\n'); nl >= 0 {
		restArgs = strings.TrimSpace(firstToken[nl+1:] + " " + restArgs)
		firstToken = firstToken[:nl]
	}
	target := strings.ToLower(strings.TrimSpace(firstToken))
	restArgs = strings.TrimSpace(restArgs)

	// 1. Match explicit slash command (exact or short suffix if unambiguous)
	for _, cmd := range eco.Commands {
		slashLower := strings.ToLower(cmd.Slash)
		_, shortSuffix, hasColon := strings.Cut(slashLower, ":")
		if slashLower == target || (hasColon && shortSuffix == target) {
			expanded := cmd.Body
			replaced := false
			for _, ph := range []string{"$ARGUMENTS", "{{args}}", "$1"} {
				if strings.Contains(expanded, ph) {
					expanded = strings.ReplaceAll(expanded, ph, restArgs)
					replaced = true
				}
			}
			header := fmt.Sprintf("[已激活插件斜杠命令 /%s (%s)]", cmd.Slash, cmd.Ecosystem)
			if !replaced && restArgs != "" {
				return header + "\n" + expanded + "\n\n用户附加参数与要求：\n" + restArgs
			}
			return header + "\n" + expanded
		}
	}

	// 2. Also allow invoking any enabled SKILL.md directly via /<skill-name> <args>!
	for _, sk := range eco.Skills {
		if strings.ToLower(sk.Name) == target {
			raw, err := os.ReadFile(sk.Path)
			if err == nil && utf8.Valid(raw) {
				_, body := parseMarkdownFrontmatter(string(raw))
				skillDir := filepath.Dir(sk.Path)
				header := fmt.Sprintf("[已激活插件技能 /%s · 技能目录: %s]\n%s", sk.Name, skillDir, cut(body, 16000))
				if restArgs != "" {
					return header + "\n\n用户本轮请求：\n" + restArgs
				}
				return header
			}
		}
	}
	return rawMsg
}

func formatEcosystemSystemPrompt(basePrompt string, eco activeEcosystem) string {
	var sections []string
	sections = append(sections, basePrompt)

	if len(eco.Rules) > 0 {
		var ruleTexts []string
		budget := 0
		for _, r := range eco.Rules {
			if budget+len(r.Body) > 16000 {
				break
			}
			budget += len(r.Body)
			ruleTexts = append(ruleTexts, "### "+r.Name+"\n"+r.Body)
		}
		if len(ruleTexts) > 0 {
			sections = append(sections, "已启用的插件规范（Rules）：\n"+strings.Join(ruleTexts, "\n\n"))
		}
	}

	if len(eco.Skills) > 0 {
		// Progressive disclosure: inject compact name + description + SKILL.md path (capped at 60 skills)
		var lines []string
		limit := min(60, len(eco.Skills))
		for i := 0; i < limit; i++ {
			sk := eco.Skills[i]
			lines = append(lines, fmt.Sprintf("- %s (%s): %s", sk.Name, sk.Path, sk.Description))
		}
		sections = append(sections, "已启用的跨生态技能目录（Codex / Claude / Gemini Skills，按需使用 read_file 读取对应 SKILL.md 后遵循其流程）：\n"+strings.Join(lines, "\n"))
	}

	return strings.Join(sections, "\n\n")
}

// syncIsolatedProfileSkills links enabled skills into isolated secondary Codex / Claude profiles
// so Account B / Account C inherit the user's enabled cross-ecosystem skills seamlessly.
func syncIsolatedProfileSkills(profileDir string, eco activeEcosystem) {
	if profileDir == "" || len(eco.Skills) == 0 {
		return
	}
	skillsRoot := filepath.Join(profileDir, "skills")
	if os.MkdirAll(skillsRoot, 0700) != nil {
		return
	}
	// Clean stale symlinks previously created by Multi-AI
	if entries, err := os.ReadDir(skillsRoot); err == nil {
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), "mai-") {
				p := filepath.Join(skillsRoot, e.Name())
				if fi, lerr := os.Lstat(p); lerr == nil && fi.Mode()&os.ModeSymlink != 0 {
					_ = os.Remove(p)
				}
			}
		}
	}
	limit := min(80, len(eco.Skills))
	for i := 0; i < limit; i++ {
		sk := eco.Skills[i]
		srcDir := filepath.Dir(sk.Path)
		safeSlug := strings.Map(func(r rune) rune {
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
				return r
			}
			return '-'
		}, sk.Name)
		if safeSlug == "" {
			continue
		}
		dst := filepath.Join(skillsRoot, "mai-"+safeSlug)
		if _, err := os.Lstat(dst); err == nil {
			continue
		}
		_ = os.Symlink(srcDir, dst)
	}
}

func writeClaudeMCPConfigFile(dir string, servers []mcpServerSpec) string {
	if len(servers) == 0 {
		return ""
	}
	mcpMap := M{}
	for _, s := range servers {
		if s.Transport == "stdio" && s.Command != "" {
			entry := M{"command": s.Command}
			if len(s.Args) > 0 {
				entry["args"] = s.Args
			}
			if len(s.Env) > 0 {
				entry["env"] = s.Env
			}
			if s.Cwd != "" {
				entry["cwd"] = s.Cwd
			}
			mcpMap[s.Name] = entry
		} else if s.Transport == "http" && s.URL != "" {
			entry := M{"type": "http", "url": s.URL}
			if len(s.Headers) > 0 {
				entry["headers"] = s.Headers
			}
			mcpMap[s.Name] = entry
		}
	}
	if len(mcpMap) == 0 {
		return ""
	}
	_ = os.MkdirAll(dir, 0700)
	target := filepath.Join(dir, "multi-ai-mcp.json")
	if os.WriteFile(target, []byte(js(M{"mcpServers": mcpMap})), 0600) != nil {
		return ""
	}
	return target
}

func acpMCPServersPayload(servers []mcpServerSpec) []any {
	out := []any{}
	for _, s := range servers {
		if s.Transport == "stdio" && s.Command != "" {
			envList := []M{}
			for _, k := range sortedStringMapKeys(s.Env) {
				envList = append(envList, M{"name": k, "value": s.Env[k]})
			}
			args := s.Args
			if args == nil {
				args = []string{}
			}
			entry := M{
				"name":    s.Name,
				"command": s.Command,
				"args":    args,
				"env":     envList,
			}
			out = append(out, entry)
		}
	}
	return out
}

func sortedStringMapKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func (a *App) pluginAction(m M) any {
	switch str(m["type"]) {
	case "plugin.list":
		projectPath := ""
		if pid := str(m["projectId"]); pid != "" {
			if p := a.one("SELECT path FROM projects WHERE id=?", pid); p != nil {
				projectPath = str(p["path"])
			}
		}
		bundles := a.discoverPlugins(projectPath)
		// Also return flat active slash commands + skills for composer '/' autocomplete
		eco := a.resolveActiveEcosystem(projectPath)
		slashItems := []M{}
		for _, c := range eco.Commands {
			slashItems = append(slashItems, M{
				"slash":       c.Slash,
				"kind":        "command",
				"ecosystem":   c.Ecosystem,
				"description": c.Description,
			})
		}
		for _, s := range eco.Skills {
			slashItems = append(slashItems, M{
				"slash":       s.Name,
				"kind":        "skill",
				"ecosystem":   "skill",
				"description": s.Description,
			})
		}
		return M{"bundles": bundles, "slashes": slashItems}

	case "plugin.toggle":
		key := strings.TrimSpace(str(m["pluginKey"]))
		check(key != "", "无效的插件标识")
		enabled := yes(m["enabled"])
		disabled := 1
		if enabled {
			disabled = 0
		}
		a.exec("INSERT INTO plugin_toggles(pluginKey,disabled) VALUES(?,?) ON CONFLICT(pluginKey) DO UPDATE SET disabled=excluded.disabled", key, disabled)
		a.changed()
		return true

	case "plugin.import":
		rawPath := strings.TrimSpace(str(m["path"]))
		if rawPath == "" {
			return nil
		}
		clean := real(rawPath)
		fi, err := os.Stat(clean)
		check(err == nil && fi.IsDir(), "请选择有效的插件或技能文件夹")
		// Verify folder contains at least one recognizable plugin, skill, command, rule, or MCP config
		hasValid := loadPluginBundleFromDir(clean, "", false, true) != nil
		if !hasValid {
			if entries, rerr := os.ReadDir(clean); rerr == nil {
				for _, e := range entries {
					if e.IsDir() && !strings.HasPrefix(e.Name(), ".") && loadPluginBundleFromDir(filepath.Join(clean, e.Name()), "", false, true) != nil {
						hasValid = true
						break
					}
				}
			}
		}
		check(hasValid, "所选目录未发现可识别的 plugin.json、SKILL.md、commands 或 .mcp.json")
		a.exec("INSERT OR REPLACE INTO plugin_roots(path,added) VALUES(?,?)", clean, now())
		a.changed()
		return clean

	case "plugin.removeRoot":
		rawPath := strings.TrimSpace(str(m["path"]))
		check(rawPath != "", "请选择要移除的导入目录")
		a.exec("DELETE FROM plugin_roots WHERE path=?", rawPath)
		a.changed()
		return true
	}
	panic(fmt.Errorf("未知插件操作"))
}
