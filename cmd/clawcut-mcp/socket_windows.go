package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"time"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func userSID() (*windows.SID, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	return user.User.Sid, nil
}

func pipeName(sid *windows.SID) string {
	return "\\\\.\\pipe\\clawcut-mcp-" + sid.String()
}

// go-winio creates the first instance exclusively and rejects remote clients.
// Set the owner explicitly even for an elevated account.
func listenPipe(name string, sid *windows.SID, message bool) (net.Listener, error) {
	return winio.ListenPipe(name, &winio.PipeConfig{
		SecurityDescriptor: "O:" + sid.String() + "D:P(A;;GA;;;" + sid.String() + ")",
		MessageMode:        message,
		InputBufferSize:    65536, OutputBufferSize: 65536,
	})
}

func handle(c net.Conn) windows.Handle {
	return windows.Handle(c.(interface{ Fd() uintptr }).Fd())
}

// A predictable name is not proof of identity. Inspect the actual connected
// handle before sending any client bytes, even when the pipe has an ACL.
func verifyServer(h windows.Handle, sid *windows.SID) error {
	sd, err := windows.GetSecurityInfo(h, windows.SE_KERNEL_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || !sid.Equals(owner) {
		return errors.New("unexpected pipe owner")
	}
	var pid uint32
	if err := windows.GetNamedPipeServerProcessId(h, &pid); err != nil {
		return err
	}
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(proc)
	var token windows.Token
	if err := windows.OpenProcessToken(proc, windows.TOKEN_QUERY, &token); err != nil {
		return err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil || !sid.Equals(user.User.Sid) {
		return errors.New("unexpected pipe server account")
	}
	return nil
}

func connect() (connection, error) {
	sid, err := userSID()
	if err != nil {
		return nil, err
	}
	timeout := 3 * time.Second
	c, err := winio.DialPipe(pipeName(sid), &timeout)
	if err != nil {
		return nil, err
	}
	pipe, ok := c.(connection)
	if !ok {
		err = errors.New("expected a message pipe")
	} else {
		err = verifyServer(handle(c), sid)
	}
	if err != nil {
		_ = c.Close()
		return nil, err
	}
	return pipe, nil
}

// Electron's net.Server cannot specify a Windows DACL. Own both ends of
// the listener here and announce a fresh, already-bound pipe to the parent
// for each connection. Electron still owns every MCP session and permission.
func bridge(client net.Conn, sid *windows.SID) {
	defer client.Close()
	var nonce [24]byte
	rand.Read(nonce[:])
	name := pipeName(sid) + "-" + hex.EncodeToString(nonce[:])
	listener, err := listenPipe(name, sid, false)
	if err != nil {
		return
	}
	timer := time.AfterFunc(10*time.Second, func() { _ = listener.Close() })
	fmt.Println(name)
	editor, err := listener.Accept()
	timer.Stop()
	_ = listener.Close()
	if err != nil {
		return
	}
	defer editor.Close()
	var pid uint32
	if windows.GetNamedPipeClientProcessId(handle(editor), &pid) != nil || int(pid) != os.Getppid() {
		return
	}
	// The public message pipe supports CloseWrite. Electron's private byte
	// pipe does not. On a clean stdin EOF leave the response path open for
	// a bounded drain, but close both ends immediately on errors or editor exit.
	input := make(chan error, 1)
	output := make(chan struct{})
	go func() {
		_, err := io.Copy(editor, client)
		input <- err
	}()
	go func() {
		_, _ = io.Copy(client, editor)
		close(output)
	}()
	select {
	case <-output:
	case err := <-input:
		if err == nil {
			select {
			case <-output:
			case <-time.After(2 * time.Second):
			}
		}
	}
}

func listen() error {
	sid, err := userSID()
	if err != nil {
		return err
	}
	listener, err := listenPipe(pipeName(sid), sid, true)
	if err != nil {
		return err
	}
	defer listener.Close()
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = listener.Close()
	}()
	fmt.Println("ready")
	slots := make(chan struct{}, 4)
	for {
		c, err := listener.Accept()
		if err != nil {
			return err
		}
		select {
		case slots <- struct{}{}:
			go func() { defer func() { <-slots }(); bridge(c, sid) }()
		default:
			_ = c.Close()
		}
	}
}
