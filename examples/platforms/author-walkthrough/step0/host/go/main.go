package main

import (
	"fmt"
	"os"

	"authorwalkthrough/laminar_generated/bindings"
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
