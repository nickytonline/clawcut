// Command clawcut-mcp connects one stdio client to the running editor.
// The editor owns the MCP protocol. Only protocol bytes belong on stdout.
package main

import (
	"fmt"
	"io"
	"net"
	"os"
)

type connection interface {
	net.Conn
	CloseWrite() error
}

func relay(socket connection, input io.Reader, output io.Writer) error {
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
	if len(os.Args) == 2 && os.Args[1] == "--listen" {
		if err := listen(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	socket, err := connect()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Open Clawcut on this computer under the same account before connecting.", err)
		os.Exit(1)
	}
	if err := relay(socket, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "Clawcut MCP connection interrupted.")
		os.Exit(1)
	}
}
