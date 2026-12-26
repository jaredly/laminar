package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"

	"asynccli/laminar_generated/bindings"
)

// Each checked error is the only one of its operation, and cases are numbered from one.
const onlyCase = 1

// Tasks share one host, and run in parallel.
type host struct {
	printMu sync.Mutex
}

// Console.line :: (String) ={OutputError, !Stdout}> ()
func (h *host) ConsoleLine(text string) bindings.LmConsoleLineOutcome {
	h.printMu.Lock()
	defer h.printMu.Unlock()
	if slices.Contains(os.Args[1:], "--fail-output") {
		return lineFailed()
	}
	if _, err := os.Stdout.WriteString(text + "\n"); err != nil {
		return lineFailed()
	}
	return bindings.LmConsoleLineOutcome{Status: bindings.StatusOk}
}

func lineFailed() bindings.LmConsoleLineOutcome {
	out := bindings.LmConsoleLineOutcome{Status: bindings.StatusDeclaredError}
	out.Error.Case = onlyCase
	return out
}

// Http.fetch :: (String) ={Error, !Fetch, !Async}> String
func (h *host) HttpFetch(ctx context.Context, url string) bindings.LmHttpFetchOutcome {
	text, err := get(ctx, url)
	if err == nil {
		return bindings.LmHttpFetchOutcome{Status: bindings.StatusOk, Value: text}
	}
	// The task was cancelled, and is to unwind.
	if ctx.Err() != nil {
		return bindings.LmHttpFetchOutcome{Status: bindings.StatusCancelled}
	}
	out := bindings.LmHttpFetchOutcome{Status: bindings.StatusDeclaredError}
	out.Error.Case = onlyCase
	out.Error.C1V0 = fmt.Sprintf("%s: %s", url, err)
	return out
}

func get(ctx context.Context, url string) (string, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if response.StatusCode/100 != 2 {
		return "", fmt.Errorf("%d", response.StatusCode)
	}
	body, err := io.ReadAll(response.Body)
	return strings.ToValidUTF8(string(body), "\uFFFD"), err
}

func run() int {
	instance, fatal := bindings.New(&host{})
	if fatal != nil {
		fmt.Fprintln(os.Stderr, fatal.Message)
		return 70
	}
	out := instance.PlatformRun()
	if out.Status != bindings.StatusOk {
		if out.Failure != nil {
			fmt.Fprintln(os.Stderr, out.Failure.Message)
		}
		return 70
	}
	return int(out.Value)
}

func main() { os.Exit(run()) }
