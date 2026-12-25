//go:build darwin || linux

package main

import (
	"bytes"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPrivateEntry(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "editor.sock")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if privateEntry(file, os.ModeSocket) {
		t.Fatal("accepted a regular file as the editor socket")
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	if privateEntry(link, os.ModeDir) {
		t.Fatal("followed a symlink to the socket directory")
	}
}

func TestRelay(t *testing.T) {
	// Keep the socket name within macOS's 103-byte path limit.
	home, err := os.MkdirTemp("", "cc-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".clawcut-mcp")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "editor.sock")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: file, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	if err := os.Chmod(file, 0o600); err != nil {
		t.Fatal(err)
	}
	client, err := connect()
	if err != nil {
		t.Fatal(err)
	}
	editor, err := listener.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = editor.Close() }()
	deadline := time.Now().Add(5 * time.Second)
	if err := editor.SetDeadline(deadline); err != nil {
		t.Fatal(err)
	}
	if err := client.SetDeadline(deadline); err != nil {
		t.Fatal(err)
	}

	// A media upload can exceed a line scanner's default buffer.
	request := bytes.Repeat([]byte("a"), 512*1024)
	response := []byte("{\"result\":{}}\n")
	var output bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- relay(client, bytes.NewReader(request), &output) }()
	got, err := io.ReadAll(editor)
	if err != nil || !bytes.Equal(got, request) {
		t.Fatalf("received %d request bytes, error %v", len(got), err)
	}
	if _, err := editor.Write(response); err != nil {
		t.Fatal(err)
	}
	if err := editor.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil || !bytes.Equal(output.Bytes(), response) {
		t.Fatalf("response %q, error %v", output.Bytes(), err)
	}
}
