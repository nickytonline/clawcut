package main

import (
	"net"
	"testing"
	"time"
	"unsafe"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func TestPrivatePipe(t *testing.T) {
	sid, err := userSID()
	if err != nil {
		t.Fatal(err)
	}
	name := pipeName(sid) + "-test"
	listener, err := listenPipe(name, sid, true)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if other, err := listenPipe(name, sid, true); err == nil {
		other.Close()
		t.Fatal("replaced active pipe")
	}
	accepted := make(chan net.Conn, 1)
	go func() { c, _ := listener.Accept(); accepted <- c }()
	timeout := 3 * time.Second
	client, err := winio.DialPipe(name, &timeout)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	server := <-accepted
	if server == nil {
		t.Fatal("no connection")
	}
	defer server.Close()
	if err := verifyServer(handle(client), sid); err != nil {
		t.Fatal(err)
	}
	wrong, err := windows.CreateWellKnownSid(windows.WinWorldSid)
	if err != nil {
		t.Fatal(err)
	}
	if verifyServer(handle(client), wrong) == nil {
		t.Fatal("accepted another owner")
	}
	sd, err := windows.GetSecurityInfo(handle(client), windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount != 1 {
		t.Fatal("expected a single access rule")
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if windows.GetAce(acl, 0, &ace) != nil || ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || !sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
		t.Fatal("expected access for current user only")
	}
}
