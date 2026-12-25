package main

import (
	"io"
	"net"
	"os"
	"strconv"
	"sync"

	"demonet/laminar_generated/bindings"
)

// Checked-error case numbers are one-based and sorted by name within each row.
//
// Console.print's row is just IoError. `listen` lists InvalidPort then IoError; the other
// Network operations list InvalidHandle then IoError.
const (
	ioOnly        = 1 // Console.Error: IoError
	invalidPort   = 1 // listen: InvalidPort, then IoError
	invalidHandle = 1 // accept/recv/send/closeHandle: InvalidHandle, then IoError
	ioFailure     = 2 // ... then IoError
)

// The `IoError({message, operation, resource})` payload record; its field names are the hex of
// the Laminar field names, so a change to the declaration changes these identifiers.
type ioPayload = bindings.Lm_31e1eb62fdebf5aece4460e008b3131e69226aa663de1820cdfebe50a06213af

// The `InvalidHandle({handle, operation})` payload record.
type handlePayload = bindings.Lm_da4f8780f5645358aa5afa278b59439a7f05b4db950b01bf6b020fb17f6d1d5f

func ioError(err error, operation, resource string) ioPayload {
	return ioPayload{F_6d657373616765: err.Error(), F_6f7065726174696f6e: operation, F_7265736f75726365: resource}
}

func invalidHandleError(handle int64, operation string) handlePayload {
	return handlePayload{F_68616e646c65: handle, F_6f7065726174696f6e: operation}
}

// host implements Console.print and the five Network operations. Every task shares one host, so
// both the output and the handle registry are protected by locks.
type host struct {
	printMu sync.Mutex

	mu      sync.Mutex
	objects map[int64]any
	next    int64
}

// register stores a listener or connection and returns its handle. The zero value of the map is
// created lazily so a host literal needs only its fields.
func (h *host) register(object any) int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.objects == nil {
		h.objects = map[int64]any{}
	}
	h.next++
	h.objects[h.next] = object
	return h.next
}

func (h *host) lookup(handle int64) any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.objects[handle]
}

// ConsolePrint writes one whole line under a lock: tasks print concurrently.
func (h *host) ConsolePrint(text string) bindings.LmConsolePrintOutcome {
	out := bindings.LmConsolePrintOutcome{Status: bindings.StatusOk}
	h.printMu.Lock()
	_, err := os.Stdout.WriteString(text + "\n")
	h.printMu.Unlock()
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioOnly
		out.Error.C1V0 = ioError(err, "print", "stdout")
	}
	return out
}

// NetworkListen binds a TCP listener on the port and returns a handle for it. The host binds every
// interface, as the former Go runtime did; the port is what the program chooses.
func (h *host) NetworkListen(port int64) bindings.LmNetworkListenOutcome {
	out := bindings.LmNetworkListenOutcome{Status: bindings.StatusOk}
	if port < 0 || port > 65535 {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = invalidPort
		out.Error.C1V0 = port
		return out
	}
	listener, err := net.Listen("tcp", ":"+strconv.FormatInt(port, 10))
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioFailure
		out.Error.C2V0 = ioError(err, "listen", strconv.FormatInt(port, 10))
		return out
	}
	out.Value = h.register(listener)
	return out
}

// NetworkAccept waits for one connection on a listener handle and returns a handle for the connection.
func (h *host) NetworkAccept(handle int64) bindings.LmNetworkAcceptOutcome {
	out := bindings.LmNetworkAcceptOutcome{Status: bindings.StatusOk}
	listener, ok := h.lookup(handle).(net.Listener)
	if !ok {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = invalidHandle
		out.Error.C1V0 = invalidHandleError(handle, "accept")
		return out
	}
	connection, err := listener.Accept()
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioFailure
		out.Error.C2V0 = ioError(err, "accept", strconv.FormatInt(handle, 10))
		return out
	}
	out.Value = h.register(connection)
	return out
}

// NetworkRecv returns what one read of the connection returns, up to 8192 bytes. End of input is "",
// and an error with no bytes is IoError.
func (h *host) NetworkRecv(handle int64) bindings.LmNetworkRecvOutcome {
	out := bindings.LmNetworkRecvOutcome{Status: bindings.StatusOk}
	connection, ok := h.lookup(handle).(net.Conn)
	if !ok {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = invalidHandle
		out.Error.C1V0 = invalidHandleError(handle, "recv")
		return out
	}
	buffer := make([]byte, 8192)
	n, err := connection.Read(buffer)
	if n == 0 && err != nil && err != io.EOF {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioFailure
		out.Error.C2V0 = ioError(err, "recv", strconv.FormatInt(handle, 10))
		return out
	}
	out.Value = string(buffer[:n])
	return out
}

// NetworkSend writes all of text to the connection. A partial write may remain when it fails.
func (h *host) NetworkSend(handle int64, text string) bindings.LmNetworkSendOutcome {
	out := bindings.LmNetworkSendOutcome{Status: bindings.StatusOk}
	connection, ok := h.lookup(handle).(net.Conn)
	if !ok {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = invalidHandle
		out.Error.C1V0 = invalidHandleError(handle, "send")
		return out
	}
	remaining := []byte(text)
	for len(remaining) > 0 {
		n, err := connection.Write(remaining)
		if err != nil {
			out.Status = bindings.StatusDeclaredError
			out.Error.Case = ioFailure
			out.Error.C2V0 = ioError(err, "send", strconv.FormatInt(handle, 10))
			return out
		}
		if n == 0 {
			out.Status = bindings.StatusDeclaredError
			out.Error.Case = ioFailure
			out.Error.C2V0 = ioError(io.ErrNoProgress, "send", strconv.FormatInt(handle, 10))
			return out
		}
		remaining = remaining[n:]
	}
	return out
}

// NetworkCloseHandle closes a listener or connection. An unknown handle, or one already closed, is
// harmless; a handle of another kind is InvalidHandle.
func (h *host) NetworkCloseHandle(handle int64) bindings.LmNetworkCloseHandleOutcome {
	out := bindings.LmNetworkCloseHandleOutcome{Status: bindings.StatusOk}
	h.mu.Lock()
	object := h.objects[handle]
	if object == nil {
		h.mu.Unlock()
		return out
	}
	closer, ok := object.(interface{ Close() error })
	if !ok {
		h.mu.Unlock()
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = invalidHandle
		out.Error.C1V0 = invalidHandleError(handle, "closeHandle")
		return out
	}
	delete(h.objects, handle)
	h.mu.Unlock()
	if err := closer.Close(); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioFailure
		out.Error.C2V0 = ioError(err, "closeHandle", strconv.FormatInt(handle, 10))
	}
	return out
}

func run() int {
	instance, fatal := bindings.New(&host{})
	if fatal != nil {
		return 70
	}
	out := instance.PlatformRun()
	destroyed := instance.Destroy()
	if out.Status != bindings.StatusOk || destroyed != nil {
		return 70
	}
	return int(out.Value)
}

func main() { os.Exit(run()) }
