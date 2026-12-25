//go:build darwin || linux

package main

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
)

func privateEntry(path string, kind os.FileMode) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Mode().Type() != kind || info.Mode().Perm()&0o077 != 0 {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Getuid()
}

func connect() (connection, error) {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return nil, fmt.Errorf("cannot locate the home directory")
	}
	dir := filepath.Join(home, ".clawcut-mcp")
	path := filepath.Join(dir, "editor.sock")
	if !privateEntry(dir, os.ModeDir) || !privateEntry(path, os.ModeSocket) {
		return nil, fmt.Errorf("a private editor socket is required")
	}
	return net.DialUnix("unix", nil, &net.UnixAddr{Name: path, Net: "unix"})
}

func listen() error {
	return fmt.Errorf("the Unix socket is managed by Electron")
}
