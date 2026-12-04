package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func setupCommand(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error { return syscall.Kill(-c.Process.Pid, syscall.SIGKILL) }
}
func ownProcess(p *os.Process) func() { return func() { _ = syscall.Kill(-p.Pid, syscall.SIGKILL) } }
func pidAlive(pid int) bool           { return syscall.Kill(pid, 0) == nil || syscall.Kill(-pid, 0) == nil }
func shellQuote(s string) string      { return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'" }
func platformKey(op, id, value string) (string, error) {
	exe, e := os.Executable()
	if e != nil {
		return "", e
	}
	helper := filepath.Join(filepath.Dir(exe), "multi-ai-platform")
	if !executableFile(helper) {
		name := strings.Replace(filepath.Base(exe), "multi-ai-core", "multi-ai-platform", 1)
		if name != filepath.Base(exe) {
			helper = filepath.Join(filepath.Dir(exe), name)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	c := exec.CommandContext(ctx, helper, op, id)
	c.Stdin = strings.NewReader(value)
	out, e := c.Output()
	if e != nil {
		return "", fmt.Errorf("无法访问工作台钥匙串")
	}
	return string(out), nil
}
func openExternal(path string) error { return exec.Command("/usr/bin/open", path).Run() }
func openTerminal(bin string, args []string, vars map[string]string) error {
	words := []string{"/usr/bin/env"}
	for _, k := range credentialVars {
		words = append(words, "-u", k)
	}
	for k, v := range vars {
		words = append(words, k+"="+v)
	}
	words = append(words, bin)
	words = append(words, args...)
	for i, s := range words {
		words[i] = shellQuote(s)
	}
	return exec.Command("/usr/bin/osascript", "-e", "on run argv\n tell application \"Terminal\"\n activate\n do script (item 1 of argv)\n end tell\nend run", strings.Join(words, " ")).Run()
}

func lockDatabase(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}

func statusCommand(exe, file string) string {
	return shellQuote(exe) + " --google-status " + shellQuote(file)
}
