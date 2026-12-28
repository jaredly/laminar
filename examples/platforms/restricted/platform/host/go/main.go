package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"unicode/utf8"

	"restricted/laminar_generated/bindings"
)

// Fs.Error case numbers are one-based and alphabetical: 1 NotFound, 2 Unreadable.
const (
	fsNotFound   = 1
	fsUnreadable = 2
)

type host struct{}

func (h *host) ConsoleLine(text string) bindings.LmConsoleLineOutcome {
	out := bindings.LmConsoleLineOutcome{Status: bindings.StatusOk}
	if _, err := fmt.Fprintln(os.Stdout, text); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = 1 // OutputFailed
	}
	return out
}

func unreadable(reason string) bindings.LmFsReadFileOutcome {
	out := bindings.LmFsReadFileOutcome{Status: bindings.StatusDeclaredError}
	out.Error.Case = fsUnreadable
	out.Error.C2V0 = reason
	return out
}

// Fs.readFile :: (String) ={Error, !Read}> String
func (h *host) FsReadFile(path string) bindings.LmFsReadFileOutcome {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			out := bindings.LmFsReadFileOutcome{Status: bindings.StatusDeclaredError}
			out.Error.Case = fsNotFound
			out.Error.C1V0 = path
			return out
		}
		return unreadable("read failed")
	}
	if !utf8.Valid(data) {
		return unreadable("content is not valid UTF-8")
	}
	return bindings.LmFsReadFileOutcome{Status: bindings.StatusOk, Value: string(data)}
}

// Privileged.writeFile :: (String, String) ={Error, !Write}> (): bound, never exposed.
func (h *host) PrivilegedWriteFile(path string, text string) bindings.LmPrivilegedWriteFileOutcome {
	out := bindings.LmPrivilegedWriteFileOutcome{Status: bindings.StatusOk}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = 1 // WriteFailed
		out.Error.C1V0 = "write failed"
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
