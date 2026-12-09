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

func (h *host) Line(text string) bindings.LmLineOutcome {
	out := bindings.LmLineOutcome{Status: bindings.StatusOk}
	if _, err := fmt.Fprintln(os.Stdout, text); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = 1 // OutputFailed
	}
	return out
}

func unreadable(reason string) bindings.LmReadFileOutcome {
	out := bindings.LmReadFileOutcome{Status: bindings.StatusDeclaredError}
	out.Error.Case = fsUnreadable
	out.Error.C2V0 = reason
	return out
}

// Fs.readFile :: (String) ={Error, !Read}> String
func (h *host) ReadFile(path string) bindings.LmReadFileOutcome {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			out := bindings.LmReadFileOutcome{Status: bindings.StatusDeclaredError}
			out.Error.Case = fsNotFound
			out.Error.C1V0 = path
			return out
		}
		return unreadable("read failed")
	}
	if !utf8.Valid(data) {
		return unreadable("content is not valid UTF-8")
	}
	return bindings.LmReadFileOutcome{Status: bindings.StatusOk, Value: string(data)}
}

// Privileged.writeFile :: (String, String) ={Error, !Write}> (): bound, never exposed.
func (h *host) WriteFile(path string, text string) bindings.LmWriteFileOutcome {
	out := bindings.LmWriteFileOutcome{Status: bindings.StatusOk}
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
	out := instance.Run()
	destroyed := instance.Destroy()
	if out.Status != bindings.StatusOk || destroyed != nil {
		return 70
	}
	return int(out.Value)
}

func main() { os.Exit(run()) }
