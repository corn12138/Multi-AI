package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"github.com/pmezard/go-difflib/difflib"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

func real(p string) string {
	abs, e := filepath.Abs(p)
	must(e)
	s, e := filepath.EvalSymlinks(abs)
	must(e)
	return s
}
func inside(root, path string) bool {
	rel, e := filepath.Rel(root, path)
	return e == nil && filepath.IsLocal(rel)
}
func git(root string, args ...string) ([]byte, error) {
	return exec.Command("git", append([]string{"--no-optional-locks", "-C", root}, args...)...).Output()
}
func locate(dir string) (string, string, bool) {
	dir = real(dir)
	s, e := os.Stat(dir)
	must(e)
	check(s.IsDir(), "请选择项目目录")
	v, e := git(dir, "rev-parse", "--show-toplevel")
	if e == nil {
		return dir, real(strings.TrimRight(string(v), "\r\n")), true
	}
	return dir, dir, false
}

var sensitive = regexp.MustCompile("(?i)(^|/)(\\.env(\\..+)?|\\.npmrc|auth\\.json|credentials(\\.json)?|id_(rsa|ed25519)|[^/]+\\.(p12|pfx|pem|key))$")
var skip = map[string]bool{".git": true, "node_modules": true, ".DS_Store": true, ".next": true, "dist": true, "build": true, "release": true, "coverage": true, ".venv": true, "__pycache__": true, "target": true}

const textLimit = 160 * 1024

func (a *App) readState(source io.Reader, rel string, size int64, mode int) M {
	h := sha256.New()
	var text bytes.Buffer
	var dest io.Writer = h
	// Hash even private or large content so staging alone cannot look like a task edit.
	if size <= textLimit && !sensitive.MatchString(rel) {
		dest = io.MultiWriter(h, &text)
	}
	_, e := io.Copy(dest, source)
	must(e)
	id := fmt.Sprintf("%x", h.Sum(nil))
	out := M{"hash": id, "mode": mode, "size": size}
	if dest != h && utf8.Valid(text.Bytes()) && !bytes.ContainsRune(text.Bytes(), 0) {
		out["blob"] = id
		dir := filepath.Join(a.data, "blobs")
		must(os.MkdirAll(dir, 0700))
		file := filepath.Join(dir, id)
		if _, e := os.Stat(file); os.IsNotExist(e) {
			tmp, e := os.CreateTemp(dir, ".blob-")
			must(e)
			defer os.Remove(tmp.Name())
			_, e = tmp.Write(text.Bytes())
			ce := tmp.Close()
			must(e)
			must(ce)
			if e = os.Rename(tmp.Name(), file); e != nil {
				_, exists := os.Stat(file)
				must(exists)
			}
		}
	}
	return out
}
func (a *App) fileState(root, rel string) M {
	check(filepath.IsLocal(filepath.FromSlash(rel)), "无效的基线路径")
	p := filepath.Join(root, filepath.FromSlash(rel))
	parent, e := filepath.EvalSymlinks(filepath.Dir(p))
	if os.IsNotExist(e) {
		return nil
	}
	must(e)
	if !inside(root, parent) {
		return nil
	}
	stat, e := os.Lstat(p)
	if os.IsNotExist(e) {
		return nil
	}
	must(e)
	if stat.Mode()&os.ModeSymlink != 0 {
		s, e := os.Readlink(p)
		must(e)
		return a.readState(strings.NewReader(s), rel, int64(len(s)), 0120000)
	}
	if !stat.Mode().IsRegular() {
		return nil
	}
	f, e := os.Open(p)
	must(e)
	defer f.Close()
	mode := 0100644
	if stat.Mode().Perm()&0111 != 0 {
		mode = 0100755
	}
	return a.readState(f, rel, stat.Size(), mode)
}
func (a *App) capture(folder string) M {
	dir, root, hasGit := locate(folder)
	files := M{}
	base := M{"dir": dir, "root": root, "git": hasGit, "head": "", "branch": "", "files": files}
	if hasGit {
		out, e := git(root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", dir)
		must(e)
		for _, line := range strings.Split(string(out), "\x00") {
			if len(line) >= 4 {
				k := line[3:]
				files[k] = a.fileState(root, k)
			}
		}
		h, _ := git(root, "rev-parse", "--verify", "HEAD")
		b, _ := git(root, "symbolic-ref", "--short", "-q", "HEAD")
		base["head"] = strings.TrimSpace(string(h))
		base["branch"] = strings.TrimSpace(string(b))
	} else {
		must(filepath.WalkDir(root, func(p string, d fs.DirEntry, e error) error {
			if e != nil {
				return e
			}
			if p != root && skip[d.Name()] {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if !d.IsDir() {
				rel, e := filepath.Rel(root, p)
				if e != nil {
					return e
				}
				k := filepath.ToSlash(rel)
				files[k] = a.fileState(root, k)
			}
			return nil
		}))
	}
	return base
}
func (a *App) atBase(b M, k string) M {
	if v, ok := obj(b["files"])[k]; ok {
		return obj(v)
	}
	head := str(b["head"])
	if !yes(b["git"]) || head == "" {
		return nil
	}
	root := str(b["root"])
	out, e := git(root, "ls-tree", "-z", head, "--", k)
	if e != nil || len(out) == 0 {
		return nil
	}
	info := strings.Fields(strings.SplitN(string(out), "\t", 2)[0])
	if len(info) < 3 || info[1] != "blob" {
		return nil
	}
	m, e := strconv.ParseInt(info[0], 8, 32)
	must(e)
	size, e := git(root, "cat-file", "-s", info[2])
	must(e)
	n, e := strconv.ParseInt(strings.TrimSpace(string(size)), 10, 64)
	must(e)
	cmd := exec.Command("git", "-C", root, "cat-file", "blob", info[2])
	pipe, e := cmd.StdoutPipe()
	must(e)
	must(cmd.Start())
	defer pipe.Close()
	v := a.readState(pipe, k, n, int(m))
	must(cmd.Wait())
	return v
}
func (a *App) blob(f M) string {
	id := str(f["blob"])
	if id == "" {
		return ""
	}
	check(validHash.MatchString(id), "无效的内容索引")
	b, e := os.ReadFile(filepath.Join(a.data, "blobs", id))
	must(e)
	return string(b)
}
func (a *App) diff(base, cur M) []M {
	keys := M{}
	for _, f := range []M{obj(base["files"]), obj(cur["files"])} {
		for k := range f {
			keys[k] = true
		}
	}
	if yes(base["git"]) && base["head"] != cur["head"] {
		args := []string{"ls-files", "-z", "--", str(base["dir"])}
		if base["head"] != "" && cur["head"] != "" {
			args = []string{"diff", "--no-renames", "--name-only", "-z", str(base["head"]), str(cur["head"]), "--", str(base["dir"])}
		}
		names, e := git(str(base["root"]), args...)
		must(e)
		for _, k := range strings.Split(string(names), "\x00") {
			if k != "" {
				keys[k] = true
			}
		}
	}
	changes := []M{}
	for _, k := range sortedKeys(keys) {
		old, next := a.atBase(base, k), a.atBase(cur, k)
		if old["hash"] == next["hash"] && (int(num(old["mode"]))&0170111) == (int(num(next["mode"]))&0170111) {
			continue
		}
		kind := "修改"
		if old == nil {
			kind = "新增"
		} else if next == nil {
			kind = "删除"
		}
		patch := fmt.Sprintf("仅记录文件状态与大小 · %.0f → %.0f B", num(old["size"]), num(next["size"]))
		if (old == nil || old["blob"] != nil) && (next == nil || next["blob"] != nil) {
			d, e := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: difflib.SplitLines(a.blob(old)), B: difflib.SplitLines(a.blob(next)), FromFile: k, ToFile: k, Context: 3})
			must(e)
			patch = cut(safe(d), 16000)
			if patch == "" {
				patch = "文件类型或权限已变化"
			}
		}
		changes = append(changes, M{"path": k, "type": kind, "patch": patch})
	}
	return changes
}
func maps(v any) []M {
	if out, ok := v.([]M); ok {
		return out
	}
	out := []M{}
	for _, r := range arr(v) {
		out = append(out, obj(r))
	}
	return out
}
func (a *App) beginSegment(id, dir string) {
	cur := a.capture(dir)
	seg := a.one("SELECT * FROM segments WHERE taskId=?", id)
	if seg == nil {
		a.tx(func(q queries) {
			b := str(q.one("SELECT baseline FROM tasks WHERE id=?", id)["baseline"])
			if b == "" {
				b = js(cur)
				q.exec("UPDATE tasks SET baseline=? WHERE id=?", b, id)
			}
			q.exec("INSERT INTO segments(taskId,base) VALUES(?,?)", id, b)
		})
		return
	}
	if s := str(seg["stop"]); s != "" {
		diff := a.diff(obj(unpack(s)), cur)
		if len(diff) > 0 {
			names := []string{}
			for _, f := range diff {
				names = append(names, str(f["path"]))
			}
			a.tx(func(q queries) {
				q.event(id, nil, "system", "暂停期间工作目录发生变更\n"+strings.Join(names, "\n"), "")
				q.exec("UPDATE segments SET base=?,previous=saved,stop=NULL WHERE taskId=?", js(cur), id)
			})
		} else {
			a.exec("UPDATE segments SET stop=NULL WHERE taskId=?", id)
		}
	}
}
func (a *App) changes(id string, cur M) []M {
	s := a.one("SELECT * FROM segments WHERE taskId=?", id)
	if s != nil && s["stop"] != nil && cur == nil {
		return maps(unpack(str(s["saved"])))
	}
	b := obj(unpack(str(s["base"])))
	if b == nil {
		b = obj(unpack(str(a.one("SELECT baseline FROM tasks WHERE id=?", id)["baseline"])))
	}
	if b == nil {
		return []M{}
	}
	if cur == nil {
		cur = a.capture(str(b["dir"]))
	}
	delta := a.diff(b, cur)
	previous := maps(unpack(str(s["previous"])))
	if len(previous) == 0 {
		return delta
	}
	merged := map[string]M{}
	for _, x := range previous {
		merged[str(x["path"])] = x
	}
	for _, x := range delta {
		k := str(x["path"])
		if old := merged[k]; old != nil {
			x["patch"] = str(old["patch"]) + "\n── 恢复任务后的改动 ──\n" + str(x["patch"])
			x["type"] = "修改"
		}
		merged[k] = x
	}
	out := []M{}
	for _, v := range merged {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return str(out[i]["path"]) < str(out[j]["path"]) })
	return out
}
func (a *App) freeze(id string) {
	s := a.one("SELECT base,stop FROM segments WHERE taskId=?", id)
	if s == nil || s["stop"] != nil {
		return
	}
	b := obj(unpack(str(s["base"])))
	cur := a.capture(str(b["dir"]))
	changes := a.changes(id, cur)
	a.exec("UPDATE segments SET stop=?,saved=? WHERE taskId=?", js(cur), js(changes), id)
}
