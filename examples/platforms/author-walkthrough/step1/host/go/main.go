package main

import (
	"fmt"
	"os"

	"authorwalkthrough/laminar_generated/bindings"
)

type host struct {
	randomState uint32
}

func (h *host) ConsoleLine(text string) bindings.LmConsoleLineOutcome {
	out := bindings.LmConsoleLineOutcome{Status: bindings.StatusOk}
	if _, err := fmt.Fprintln(os.Stdout, text); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = 1 // OutputFailed
	}
	return out
}

// Random.nextU32 :: () ={!Draw}> U32, deterministic xorshift32.
func (h *host) RandomNextU32() bindings.LmRandomNextU32Outcome {
	x := h.randomState
	x ^= x << 13
	x ^= x >> 17
	x ^= x << 5
	h.randomState = x
	return bindings.LmRandomNextU32Outcome{Status: bindings.StatusOk, Value: x}
}

func run() int {
	instance, fatal := bindings.New(&host{randomState: 2463534242})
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
