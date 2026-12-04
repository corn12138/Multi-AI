package main

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"github.com/danieljoos/wincred"
	"golang.org/x/sys/windows"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

func setupCommand(c *exec.Cmd) { c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
func ownProcess(p *os.Process) func() {
	job, e := windows.CreateJobObject(nil, nil)
	if e == nil {
		info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
		info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
		_, e = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
		if e == nil {
			handle, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(p.Pid))
			if err == nil {
				e = windows.AssignProcessToJobObject(job, handle)
				windows.CloseHandle(handle)
			} else {
				e = err
			}
		}
		if e == nil {
			return func() { windows.CloseHandle(job) }
		}
		windows.CloseHandle(job)
	}
	return func() { p.Kill() }
}
func pidAlive(pid int) bool {
	h, e := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if e != nil {
		return errors.Is(e, windows.ERROR_ACCESS_DENIED)
	}
	defer windows.CloseHandle(h)
	var code uint32
	return windows.GetExitCodeProcess(h, &code) == nil && code == 259
}
func statusCommand(exe, file string) string {
	// The status hook is launched through a shell. Encode the command so metacharacters in a profile path stay literal.
	quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	command := "[Console]::In.ReadToEnd() | & " + quote(exe) + " --google-status " + quote(file)
	units := utf16.Encode([]rune(command))
	data := make([]byte, 2*len(units))
	for i, u := range units {
		binary.LittleEndian.PutUint16(data[i*2:], u)
	}
	return "powershell.exe -NoProfile -NonInteractive -EncodedCommand " + base64.StdEncoding.EncodeToString(data)
}
func platformKey(op, id, value string) (string, error) {
	name := "local.multi-ai.workbench/" + id
	if op == "save" {
		c := wincred.NewGenericCredential(name)
		c.UserName = id
		c.CredentialBlob = []byte(value)
		return "", c.Write()
	}
	c, e := wincred.GetGenericCredential(name)
	if errors.Is(e, windows.ERROR_NOT_FOUND) {
		return "", nil
	}
	if e != nil {
		return "", e
	}
	if op == "remove" {
		return "", c.Delete()
	}
	if op != "read" {
		return "", fmt.Errorf("未知操作")
	}
	return string(c.CredentialBlob), nil
}
func openExternal(s string) error {
	if strings.HasPrefix(s, "claude://") {
		return exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", s).Start()
	}
	return exec.Command(s).Start()
}
func openTerminal(bin string, args []string, vars map[string]string) error {
	cmd := exec.Command(bin, args...)
	cmd.Env = environment(vars)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_CONSOLE}
	if e := cmd.Start(); e != nil {
		return e
	}
	return cmd.Process.Release()
}

func lockDatabase(f *os.File) error {
	return windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
}
