// Go host used by the rich boundary fixture test. It imports the generated `bindings`
// package from the host module, with no cgo.
export const GO_MAIN = String.raw`
package main

import (
	"fmt"
	"math"
	"os"
	"sync"
	"time"

	"host/laminar_generated/bindings"
)

type Payload = bindings.Lm_6edfc637301c4571ba6e27b0de6f60e8140ff14d216d9e95d64f6bd281a166c5
type Inner = bindings.Lm_a966c74a671706d74413b1329574a16e8494a0943ff0c6d51706a1ba89fa973c
type Empty = bindings.Lm_0d27eeeb5deb86b652b904e0a83a5589d7f95c2bfba9f832f5d5e8faf1966773
type BadRecord = bindings.Lm_e27b468166077de2e3e6f2b73b2153355076cd6ac84ac06c39efe36d42b56f65
type Err = bindings.LmE_2060a03ab919beb118334fde5c007ae440e23fb2b4fbf6e6ff6a189d6827ba76
type Recover = bindings.Lm_6ead5d285ca9b9c314d9f81f094f610241cc019195255009ed18f2206f67184a
type Reveal = bindings.Lm_d6aa2249489a402c33843c07aaf48531bf38a6578efbff2c080fc0f8b590b6bd

var unicodeText = string([]byte{'h', 0xC3, 0xA9, 'l', 'l', 'o', 0, 'w', 'o', 'r', 'l', 'd'})

type host struct {
	instance  *bindings.Instance
	calls     int
	reentered bindings.Status
	destroyed *bindings.Fatal
	sleep     bool
	noop      bindings.Status
	badFatal  bool
}

func boundaryPayload() Payload {
	return Payload{
		F_62:           true,
		F_6279746573:   []byte{0, 1, 2, 255},
		F_656d707479:   Empty{},
		F_66:           math.Copysign(0, -1),
		F_69:           math.MinInt64,
		F_696e6e6572:   Inner{F_78: math.MaxUint32},
		F_73:           unicodeText,
		F_753332:       math.MaxUint32,
		F_753634:       math.MaxUint64,
		F_7538:         255,
	}
}

func (h *host) Op0(a0 Payload) bindings.LmOp0Outcome {
	h.calls++
	if h.sleep {
		time.Sleep(30 * time.Millisecond)
	}
	switch a0.F_73 {
	case "reentry":
		h.reentered = h.instance.Run(bindings.LmRunArgs{A0: a0}).Status
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: a0}
	case "destroy":
		h.destroyed = h.instance.Destroy()
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: a0}
	case "error":
		return bindings.LmOp0Outcome{
			Status: bindings.StatusDeclaredError,
			Error: Err{Case: 1, C1V0: BadRecord{F_636f6465: 7, F_6d657373616765: "host-error"}},
		}
	case "empty":
		return bindings.LmOp0Outcome{Status: bindings.StatusDeclaredError, Error: Err{Case: 2}}
	case "bad-error":
		return bindings.LmOp0Outcome{Status: bindings.StatusDeclaredError, Error: Err{Case: 9}}
	case "bad-output":
		value := a0
		value.F_73 = string([]byte{0xFF, 0xFE})
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: value}
	case "nan":
		value := a0
		value.F_66 = math.NaN()
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: value}
	case "inf":
		value := a0
		value.F_66 = math.Inf(1)
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: value}
	case "ninf":
		value := a0
		value.F_66 = math.Inf(-1)
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: value}
	}
	if a0.F_7538 == 255 && a0.F_753332 == math.MaxUint32 {
		if a0.F_7538 != 255 || a0.F_753332 != math.MaxUint32 || a0.F_69 != math.MinInt64 ||
			a0.F_753634 != math.MaxUint64 || !math.Signbit(a0.F_66) || !a0.F_62 ||
			a0.F_73 != unicodeText || !bytesEqual(a0.F_6279746573, []byte{0, 1, 2, 255}) ||
			a0.F_696e6e6572.F_78 != math.MaxUint32 {
			panic("exact input mismatch")
		}
		value := a0
		value.F_753332 = 42
		return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: value}
	}
	return bindings.LmOp0Outcome{Status: bindings.StatusOk, Value: a0}
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (h *host) Op1(n uint32) bindings.LmOp1Outcome {
	h.calls++
	switch n {
	case 1:
		return bindings.LmOp1Outcome{Status: bindings.StatusDeclaredError, Error: Err{Case: 2}}
	case 2:
		return bindings.LmOp1Outcome{
			Status: bindings.StatusDeclaredError,
			Error:  Err{Case: 1, C1V0: BadRecord{F_636f6465: 2, F_6d657373616765: "host-error"}},
		}
	case 3:
		return bindings.LmOp1Outcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "host failed"}}
	case 4:
		panic("host panic")
	}
	return bindings.LmOp1Outcome{Status: bindings.StatusOk}
}

func (h *host) Op2() bindings.LmOp2Outcome {
	h.calls++
	if h.badFatal {
		return bindings.LmOp2Outcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "bogus", Message: string([]byte{0xFF, 0xFE})}}
	}
	if h.noop == 0 {
		return bindings.LmOp2Outcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "noop failed"}}
	}
	return bindings.LmOp2Outcome{Status: h.noop, Failure: &bindings.Fatal{Code: "host-fault", Message: "noop failed"}}
}

func fresh() (*host, *bindings.Instance) {
	h := &host{noop: bindings.StatusFatal}
	instance, fatal := bindings.New(h)
	if fatal != nil {
		panic(fatal.Message)
	}
	h.instance = instance
	return h, instance
}

func must(condition bool, message string) {
	if !condition {
		fmt.Println("FAIL:", message)
		os.Exit(1)
	}
}

func main() {
	// Exact values in both directions.
	{
		h, instance := fresh()
		out := instance.Run(bindings.LmRunArgs{A0: boundaryPayload()})
		must(out.Status == bindings.StatusOk, "exact status")
		must(h.calls == 1, "host called once")
		must(out.Value.F_7538 == 255, "u8")
		must(out.Value.F_753332 == 42, "u32")
		must(out.Value.F_69 == math.MinInt64, "int")
		must(out.Value.F_753634 == math.MaxUint64, "u64")
		must(out.Value.F_66 == 0 && math.Signbit(out.Value.F_66), "signed zero")
		must(out.Value.F_62, "bool")
		must(out.Value.F_73 == unicodeText, "unicode + NUL")
		must(bytesEqual(out.Value.F_6279746573, []byte{0, 1, 2, 255}), "bytes")
		must(out.Value.F_696e6e6572.F_78 == math.MaxUint32, "nested record")
		again := instance.Run(bindings.LmRunArgs{A0: boundaryPayload()})
		must(again.Status == bindings.StatusLifecycleError, "repeated entry")
		must(instance.Destroy() == nil, "destroy")
	}

	// Non-finite floats.
	for _, kind := range []string{"nan", "inf", "ninf"} {
		_, instance := fresh()
		value := boundaryPayload()
		value.F_73 = kind
		out := instance.Run(bindings.LmRunArgs{A0: value})
		must(out.Status == bindings.StatusOk, kind+" status")
		if kind == "nan" {
			must(math.IsNaN(out.Value.F_66), "nan")
		} else if kind == "inf" {
			must(math.IsInf(out.Value.F_66, 1), "inf")
		} else {
			must(math.IsInf(out.Value.F_66, -1), "ninf")
		}
		must(instance.Destroy() == nil, "destroy non-finite")
	}

	// Host declared error travels through the exported wrapper.
	{
		_, instance := fresh()
		value := boundaryPayload()
		value.F_73 = "error"
		out := instance.Run(bindings.LmRunArgs{A0: value})
		must(out.Status == bindings.StatusDeclaredError, "declared status")
		must(out.Error.Case == 1, "declared case")
		must(out.Error.C1V0.F_636f6465 == 7, "declared code")
		must(out.Error.C1V0.F_6d657373616765 == "host-error", "declared message")
		must(instance.Run(bindings.LmRunArgs{A0: value}).Status == bindings.StatusLifecycleError, "after declared error")
		must(instance.Destroy() == nil, "destroy after declared error")
	}

	// Unknown host error discriminators and Go panics become fatal outcomes.
	{
		_, instance := fresh()
		value := boundaryPayload()
		value.F_73 = "bad-error"
		out := instance.Run(bindings.LmRunArgs{A0: value})
		must(out.Status == bindings.StatusFatal && out.Failure.Code == "invalid-value", "bad error tag")
		must(instance.Destroy() == nil, "destroy after bad error tag")

		_, panicking := fresh()
		panicOut := panicking.Recover(bindings.LmRecoverArgs{A0: 4})
		must(panicOut.Status == bindings.StatusFatal && panicOut.Failure.Code == "panic", "host panic")
		must(panicking.Destroy() == nil, "destroy after panic")
	}

	// Both cases are caught by the Laminar wrapper.
	for _, arg := range []uint32{1, 2} {
		_, instance := fresh()
		out := instance.Recover(bindings.LmRecoverArgs{A0: arg})
		must(out.Status == bindings.StatusOk, "recover status")
		must(!out.Value.F_6f6b, "recover caught")
		if arg == 1 {
			must(out.Value.F_636f6465 == 999, "recover empty code")
		} else {
			must(out.Value.F_636f6465 == 2, "recover record code")
			must(out.Value.F_6d657373616765 == "host-error", "recover message")
		}
	}

	// The exported wrapper itself throws.
	{
		_, instance := fresh()
		ok := instance.ThrowOwn(bindings.LmThrowOwnArgs{A0: 0})
		must(ok.Status == bindings.StatusOk && ok.Value == 0, "throwOwn zero")
		must(instance.Destroy() == nil, "destroy throwOwn")
		_, throwing := fresh()
		out := throwing.ThrowOwn(bindings.LmThrowOwnArgs{A0: 5})
		must(out.Status == bindings.StatusDeclaredError, "throwOwn declared")
		must(out.Error.Case == 1 && out.Error.C1V0.F_636f6465 == 5, "throwOwn payload")
		must(out.Error.C1V0.F_6d657373616765 == "own", "throwOwn message")
	}

	// Opaque conversion preserves the owner's invariant.
	{
		_, instance := fresh()
		out := instance.RevealSecret(bindings.LmRevealSecretArgs{A0: -5})
		must(out.Status == bindings.StatusOk && out.Value.F_78 == 0, "opaque invariant")
	}

	// Invalid strings and invalid host statuses are fatal; failed instances only destroy.
	{
		_, instance := fresh()
		value := boundaryPayload()
		value.F_73 = string([]byte{0xFF, 0xFE})
		out := instance.Run(bindings.LmRunArgs{A0: value})
		must(out.Status == bindings.StatusFatal && out.Failure.Code == "invalid-value", "invalid input")
		must(instance.Run(bindings.LmRunArgs{A0: boundaryPayload()}).Status == bindings.StatusLifecycleError, "after invalid input")
		must(instance.Destroy() == nil, "destroy after invalid input")

		malformed, malformedInstance := fresh()
		malformed.badFatal = true
		badFatal := malformedInstance.FatalEntry()
		must(badFatal.Status == bindings.StatusFatal && badFatal.Failure.Code == "host-fault", "malformed fatal code")
		must(badFatal.Failure.Message == "host operation failed", "malformed fatal message")
		must(malformedInstance.Destroy() == nil, "destroy after malformed fatal")

		h, bad := fresh()
		h.noop = 9
		fatal := bad.FatalEntry()
		must(fatal.Status == bindings.StatusFatal && fatal.Failure.Code == "invalid-value", "invalid status")
		must(bad.FatalEntry().Status == bindings.StatusLifecycleError, "after invalid status")
		must(bad.Destroy() == nil, "destroy after invalid status")
	}

	// Host fatal poisons the instance.
	{
		_, instance := fresh()
		out := instance.FatalEntry()
		must(out.Status == bindings.StatusFatal && out.Failure.Code == "host-fault", "host fatal")
		must(instance.FatalEntry().Status == bindings.StatusLifecycleError, "after fatal")
		must(instance.Destroy() == nil, "destroy after fatal")
	}

	// A malformed host string output is fatal.
	{
		_, instance := fresh()
		value := boundaryPayload()
		value.F_73 = "bad-output"
		out := instance.Run(bindings.LmRunArgs{A0: value})
		must(out.Status == bindings.StatusFatal && out.Failure.Code == "invalid-value", "bad host output")
	}

	// Re-entrant entry, and destruction from a host callback, are lifecycle errors.
	{
		h, instance := fresh()
		value := boundaryPayload()
		value.F_73 = "reentry"
		out := instance.Run(bindings.LmRunArgs{A0: value})
		must(out.Status == bindings.StatusOk, "reentry outer")
		must(h.reentered == bindings.StatusLifecycleError, "reentry inner")
		must(instance.Destroy() == nil, "destroy after reentry")

		h2, instance2 := fresh()
		value2 := boundaryPayload()
		value2.F_73 = "destroy"
		out2 := instance2.Run(bindings.LmRunArgs{A0: value2})
		must(out2.Status == bindings.StatusOk, "destroy outer")
		must(h2.destroyed != nil && h2.destroyed.Code == "lifecycle", "destroy while running")
		must(instance2.Destroy() == nil, "destroy after callback")
		must(instance2.Destroy() == nil, "destroy idempotent")
	}

	// Concurrent entry: exactly one call runs user code.
	{
		h, instance := fresh()
		h.sleep = true
		results := make(chan bindings.Status, 8)
		var wg sync.WaitGroup
		for n := 0; n < 8; n++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				results <- instance.Run(bindings.LmRunArgs{A0: boundaryPayload()}).Status
			}()
		}
		wg.Wait()
		close(results)
		ok, lifecycle := 0, 0
		for status := range results {
			if status == bindings.StatusOk {
				ok++
			} else if status == bindings.StatusLifecycleError {
				lifecycle++
			}
		}
		must(ok == 1 && lifecycle == 7, fmt.Sprintf("concurrent entry ok=%d lifecycle=%d", ok, lifecycle))
		must(h.calls == 1, "concurrent host calls")
		must(instance.Destroy() == nil, "destroy after concurrency")
	}

	// New rejects a typed-nil host.
	{
		var typedNil *host
		_, fatal := bindings.New(typedNil)
		must(fatal != nil && fatal.Code == "invalid-value", "typed nil host")
		_, nilFatal := bindings.New(nil)
		must(nilFatal != nil && nilFatal.Code == "invalid-value", "nil host")
	}

	fmt.Println("OK")
}
`;
