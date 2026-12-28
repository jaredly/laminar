package main

import (
	"bufio"
	"io"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"demoio/laminar_generated/bindings"
)

// Checked-error case numbers are one-based and sorted by name within each row.
const (
	ioErrorOnly  = 1 // Console.Error: IoError
	writeInvalid = 1 // Console.Error + File.Error (writeFile): InvalidByte
	writeIo      = 2 // ... then IoError
	badBound     = 1 // Random.Error: InvalidRandomBound
)

// The `IoError({message, operation, resource})` payload record; its field names are the hex of
// the Laminar field names, so a change to the declaration changes these identifiers.
type ioPayload = bindings.Lm_31e1eb62fdebf5aece4460e008b3131e69226aa663de1820cdfebe50a06213af

func ioError(err error, operation, resource string) ioPayload {
	return ioPayload{F_6d657373616765: err.Error(), F_6f7065726174696f6e: operation, F_7265736f75726365: resource}
}

type host struct {
	stdin *bufio.Reader
	rng   uint32
}

// One byte of stdin, or ok=false at end of input. Blocks; input is shared with getInput.
func (h *host) readByte() (byte, bool, error) {
	b, err := h.stdin.ReadByte()
	if err == io.EOF {
		return 0, false, nil
	}
	return b, err == nil, err
}

func (h *host) ConsolePrint(text string) bindings.LmConsolePrintOutcome {
	out := bindings.LmConsolePrintOutcome{Status: bindings.StatusOk}
	if _, err := os.Stdout.WriteString(text + "\n"); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "print", "stdout")
	}
	return out
}

// Output is unbuffered, so `write` is already flushed.
func (h *host) ConsoleWrite(text string) bindings.LmConsoleWriteOutcome {
	out := bindings.LmConsoleWriteOutcome{Status: bindings.StatusOk}
	if _, err := os.Stdout.WriteString(text); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "write", "stdout")
	}
	return out
}

func (h *host) ConsoleGetInput(prompt string) bindings.LmConsoleGetInputOutcome {
	out := bindings.LmConsoleGetInputOutcome{Status: bindings.StatusOk}
	if _, err := os.Stdout.WriteString(prompt); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "getInput", "stdout")
		return out
	}
	line, err := h.stdin.ReadString('\n')
	if err != nil && err != io.EOF {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "read", "stdin")
		return out
	}
	line = strings.TrimSuffix(line, "\n")
	line = strings.TrimSuffix(line, "\r")
	if !utf8.ValidString(line) {
		line = strings.ToValidUTF8(line, "�")
	}
	out.Value = line
	return out
}

// The timeout is ignored: this demo platform blocks until a byte or end of input.
func (h *host) ConsoleWaitKey(timeoutMs int64) bindings.LmConsoleWaitKeyOutcome {
	out := bindings.LmConsoleWaitKeyOutcome{Status: bindings.StatusOk}
	b, ok, err := h.readByte()
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "read", "stdin")
		return out
	}
	if ok {
		out.Value = string(rune(b))
	}
	return out
}

func (h *host) FileReadBytes(path string) bindings.LmFileReadBytesOutcome {
	out := bindings.LmFileReadBytesOutcome{Status: bindings.StatusOk}
	data, err := os.ReadFile(path)
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "readBytes", path)
		return out
	}
	out.Value = data
	return out
}

func (h *host) FileWriteFile(path string, values []int64) bindings.LmFileWriteFileOutcome {
	out := bindings.LmFileWriteFileOutcome{Status: bindings.StatusOk}
	data := make([]byte, len(values))
	for i, v := range values {
		if v < 0 || v > 255 {
			out.Status = bindings.StatusDeclaredError
			out.Error.Case = writeInvalid
			out.Error.C1V0.F_696e646578 = int64(i)
			out.Error.C1V0.F_76616c7565 = v
			return out
		}
		data[i] = byte(v)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = writeIo
		out.Error.C2V0 = ioError(err, "writeFile", path)
	}
	return out
}

func (h *host) FileWriteBytes(path string, data []byte) bindings.LmFileWriteBytesOutcome {
	out := bindings.LmFileWriteBytesOutcome{Status: bindings.StatusOk}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = ioErrorOnly
		out.Error.C1V0 = ioError(err, "writeBytes", path)
	}
	return out
}

// xorshift32 (13, 17, 5), seeded from LAMINAR_SEED when set, else the clock.
func (h *host) RandomBelow(bound int64) bindings.LmRandomBelowOutcome {
	out := bindings.LmRandomBelowOutcome{Status: bindings.StatusOk}
	if bound < 1 || bound >= 1<<32 {
		out.Status = bindings.StatusDeclaredError
		out.Error.Case = badBound
		out.Error.C1V0 = bound
		return out
	}
	if h.rng == 0 {
		seed := uint32(time.Now().UnixMilli())
		if text, ok := os.LookupEnv("LAMINAR_SEED"); ok {
			n, _ := strconv.ParseFloat(text, 64)
			seed = uint32(uint64(n))
		}
		if seed == 0 {
			seed = 2463534242
		}
		h.rng = seed
	}
	x := h.rng
	x ^= x << 13
	x ^= x >> 17
	x ^= x << 5
	h.rng = x
	out.Value = int64(uint64(x) % uint64(bound))
	return out
}

func run() int {
	instance, fatal := bindings.New(&host{stdin: bufio.NewReader(os.Stdin)})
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
