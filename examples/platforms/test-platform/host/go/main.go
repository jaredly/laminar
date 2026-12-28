package main

import (
	"fmt"
	"os"

	"testplatform/laminar_generated/bindings"
)

type host struct{}

func (h *host) ConsolePrint(text string) bindings.LmConsolePrintOutcome {
	out := bindings.LmConsolePrintOutcome{Status: bindings.StatusOk}
	if _, err := fmt.Fprintln(os.Stdout, text); err != nil {
		out.Status = bindings.StatusFatal
		out.Failure = &bindings.Fatal{Code: "print-failed", Message: "stdout write failed"}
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
