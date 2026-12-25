package main

import (
	"fmt"
	"os"

	"portablecli/laminar_generated/bindings"
)

type console struct{ failOutput bool }

func (h *console) ConsoleLine(text string) bindings.LmConsoleLineOutcome {
	out := bindings.LmConsoleLineOutcome{Status: bindings.StatusOk}
	if h.failOutput {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = 1 // OutputFailed
		return out
	}
	if _, err := fmt.Fprintln(os.Stdout, text); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = 1
	}
	return out
}

func run() int {
	host := &console{failOutput: len(os.Args) == 2 && os.Args[1] == "--fail-output"}
	instance, fatal := bindings.New(host)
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
