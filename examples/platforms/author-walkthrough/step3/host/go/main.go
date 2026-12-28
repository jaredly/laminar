package main

import (
	"fmt"
	"os"
	"strings"
	"unicode/utf8"

	"authorwalkthrough/laminar_generated/bindings"
)

// Env.Error case numbers are one-based and alphabetical: 1 Invalid, 2 NotFound.
const (
	envInvalid  = 1
	envNotFound = 2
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

func invalid(message string) bindings.LmEnvGetOutcome {
	out := bindings.LmEnvGetOutcome{Status: bindings.StatusDeclaredError}
	out.Error.Case = envInvalid
	out.Error.C1V0 = message
	return out
}

// Env.get :: (String) ={Error, !Read}> String
func (h *host) EnvGet(name string) bindings.LmEnvGetOutcome {
	if name == "" {
		return invalid("name must not be empty")
	}
	if strings.ContainsAny(name, "=\x00") {
		return invalid("name must not contain = or NUL")
	}
	value, ok := os.LookupEnv(name)
	if !ok {
		out := bindings.LmEnvGetOutcome{Status: bindings.StatusDeclaredError}
		out.Error.Case = envNotFound
		out.Error.C2V0 = name
		return out
	}
	if !utf8.ValidString(value) {
		return invalid("value is not valid UTF-8")
	}
	return bindings.LmEnvGetOutcome{Status: bindings.StatusOk, Value: value}
}

// Env.lookup :: (String) ={!Read}> [Found(String), Missing]. A union is built with the generated
// constructors, never by hand: LmEnvLookupResult_Found(text) and LmEnvLookupResult_Missing() (the
// readable aliases of the fingerprint-named wire union). This operation has no checked error, so
// every unusable name or value is Missing.
func (h *host) EnvLookup(name string) bindings.LmEnvLookupOutcome {
	missing := bindings.LmEnvLookupOutcome{Status: bindings.StatusOk, Value: bindings.LmEnvLookupResult_Missing()}
	if name == "" || strings.ContainsAny(name, "=\x00") {
		return missing
	}
	value, ok := os.LookupEnv(name)
	if !ok || !utf8.ValidString(value) {
		return missing
	}
	return bindings.LmEnvLookupOutcome{Status: bindings.StatusOk, Value: bindings.LmEnvLookupResult_Found(value)}
}

// Env.describe :: ([Found(String), Missing]) ={!Read}> String. A union parameter is inspected with
// the generated helpers: Get_<Case> returns the payload and whether that case is active (the
// payload is the zero value when it is not), Is_<Case> only tests. Case numbers (1 Found,
// 2 Missing) are also published as constants, but the helpers are the intended way in.
func (h *host) EnvDescribe(value bindings.LmEnvDescribeArg0) bindings.LmEnvDescribeOutcome {
	if text, ok := bindings.LmEnvDescribeArg0__Get_Found(value); ok {
		return bindings.LmEnvDescribeOutcome{Status: bindings.StatusOk, Value: "Found(" + text + ")"}
	}
	return bindings.LmEnvDescribeOutcome{Status: bindings.StatusOk, Value: "Missing"}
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
