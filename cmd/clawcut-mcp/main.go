// Command clawcut-mcp connects one stdio client to the running editor.
// The editor owns the MCP protocol. Only protocol bytes belong on stdout.
package main

import (
	"fmt"
	"io"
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

func connect() (*net.UnixConn, error) {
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

func relay(socket *net.UnixConn, input io.Reader, output io.Writer) error {
	// Drain any final responses after stdin closes. When the editor quits,
	// exit even if the client is still holding stdin open.
	go func() {
		_, err := io.Copy(socket, input)
		if err != nil || socket.CloseWrite() != nil {
			_ = socket.Close()
		}
	}()
	_, err := io.Copy(output, socket)
	_ = socket.Close()
	return err
}

func main() {
	socket, err := connect()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Open Clawcut on this Mac under the same account before connecting.", err)
		os.Exit(1)
	}
	if err := relay(socket, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "Clawcut MCP connection interrupted.")
		os.Exit(1)
	}
}
