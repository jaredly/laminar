package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"syscall"
	"time"

	"textgame/laminar_generated/bindings"
)

// Checked-error case numbers are one-based and sorted by name within each row.
const (
	closedCase   = 1 // Input.Error: Closed
	badBoundCase = 1 // Random.Error: InvalidRandomBound

	defaultSeed uint32 = 2463534242
)

const clearScreen = "\x1b[H\x1b[2J"

type host struct {
	input       *timedInput
	randomState uint32
}

func (h *host) closeInput() {
	if h.input != nil {
		h.input.close()
		h.input = nil
	}
}

func (h *host) reader() (*timedInput, error) {
	if h.input == nil {
		input, err := openTimedInput()
		if err != nil {
			return nil, err
		}
		h.input = input
	}
	return h.input, nil
}

func writeAll(file *os.File, data []byte) error {
	for len(data) > 0 {
		written, err := file.Write(data)
		if written > 0 {
			data = data[written:]
		}
		if err != nil {
			if errors.Is(err, syscall.EINTR) {
				continue
			}
			return err
		}
		if written == 0 {
			return io.ErrShortWrite
		}
	}
	return nil
}

// `Screen.show :: (String) ={!Output}> ()`: write the ANSI clear followed by the frame bytes to
// stdout (unbuffered, so a completed write is flushed). Write failures are fatal host errors.
func (h *host) ScreenShow(frame string) bindings.LmScreenShowOutcome {
	out := bindings.LmScreenShowOutcome{Status: bindings.StatusOk}
	data := make([]byte, 0, len(clearScreen)+len(frame))
	data = append(data, clearScreen...)
	data = append(data, frame...)
	if err := writeAll(os.Stdout, data); err != nil {
		out.Status = bindings.StatusFatal
		out.Failure = &bindings.Fatal{Code: "io-error", Message: fmt.Sprintf("Screen.show failed - %v", err)}
	}
	return out
}

// The frame period is max(1, round(1000 / fps)), computed overflow-safely in 64-bit arithmetic as
// max(1, floor((2000 + fps) / (2 * fps))). `fps == 0` waits until at least one key.
func framePeriod(fps uint32) int64 {
	if fps == 0 {
		return 0
	}
	rate := uint64(fps)
	period := (2000 + rate) / (2 * rate)
	if period < 1 {
		period = 1
	}
	return int64(period)
}

// `Input.wait :: (U32) ={Error, !Read}> List(String)`: the keys received in the frame window, in
// arrival order. End of input raises Closed; read/open failures are fatal host errors.
func (h *host) InputWait(fps uint32) bindings.LmInputWaitOutcome {
	out := bindings.LmInputWaitOutcome{Status: bindings.StatusOk}
	input, err := h.reader()
	if err != nil {
		out.Status = bindings.StatusFatal
		out.Failure = &bindings.Fatal{Code: "io-error", Message: fmt.Sprintf("Input.wait failed - %v", err)}
		return out
	}
	events, ok, err := input.readEvents(framePeriod(fps))
	if err != nil {
		out.Status = bindings.StatusFatal
		out.Failure = &bindings.Fatal{Code: "io-error", Message: fmt.Sprintf("Input.wait failed - %v", err)}
		return out
	}
	if !ok {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = closedCase
		return out
	}
	out.Value = events
	return out
}

func asciiSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '\v' || b == '\f'
}

func trimASCIIWhitespace(text string) string {
	start, end := 0, len(text)
	for start < end && asciiSpace(text[start]) {
		start++
	}
	for end > start && asciiSpace(text[end-1]) {
		end--
	}
	return text[start:end]
}

// parseSeedText trims ASCII whitespace and accepts only a nonempty run of ASCII decimal digits,
// accumulated modulo 2^32; an empty, invalid, or zero value becomes 2463534242.
func parseSeedText(text string) uint32 {
	trimmed := trimASCIIWhitespace(text)
	if len(trimmed) == 0 {
		return defaultSeed
	}
	var seed uint32
	for index := 0; index < len(trimmed); index++ {
		digit := trimmed[index]
		if digit < '0' || digit > '9' {
			return defaultSeed
		}
		seed = seed*10 + uint32(digit-'0')
	}
	if seed == 0 {
		return defaultSeed
	}
	return seed
}

// `Random.below :: (Int) ={Error, !Draw}> Int`: validate the bound in [1, 2^32), seed xorshift32
// (13, 17, 5) on the first draw from LAMINAR_SEED or the clock, and return state % bound.
func (h *host) RandomBelow(bound int64) bindings.LmRandomBelowOutcome {
	out := bindings.LmRandomBelowOutcome{Status: bindings.StatusOk}
	if bound < 1 || bound >= 1<<32 {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = badBoundCase
		out.Error.C1V0 = bound
		return out
	}
	if h.randomState == 0 {
		if text, present := os.LookupEnv("LAMINAR_SEED"); present {
			h.randomState = parseSeedText(text)
		} else {
			seed := uint32(time.Now().UnixMilli())
			if seed == 0 {
				seed = defaultSeed
			}
			h.randomState = seed
		}
	}
	x := h.randomState
	x ^= x << 13
	x ^= x >> 17
	x ^= x << 5
	h.randomState = x
	out.Value = int64(uint64(x) % uint64(bound))
	return out
}

func run() int {
	h := &host{}
	defer h.closeInput()
	instance, fatal := bindings.New(h)
	if fatal != nil {
		return 70
	}
	out := instance.PlatformRun()
	destroyed := instance.Destroy()
	h.closeInput()
	if out.Status != bindings.StatusOk || destroyed != nil {
		return 70
	}
	return int(out.Value)
}

func main() { os.Exit(run()) }
