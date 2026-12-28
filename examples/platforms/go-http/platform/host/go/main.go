// The go-http adapter: a net/http server that turns every request into one entry of the
// program's exported wrapper. Trusted host code (platforms phase 6, stage 5); nothing here is a
// sandbox.
//
// One request is one entry on one fresh instance:
//
//   - A Go instance serves one entry and is then finished (the `single` entry policy), so the
//     server creates an instance per request and destroys it afterwards. No program state, handle
//     or poisoned instance survives a request, which is what keeps an unexpected failure from
//     affecting later ones.
//   - How many entries may be in flight is the host's `-concurrency` (platforms phase 6, stage 7;
//     the concurrency contract, decisions 1 and 3). The default is 1: requests are served one at
//     a time, as in stage 5. A larger N is an explicit opt-in: up to N requests run at once, each
//     on its own instance, and further requests wait for a slot. Instances share nothing, so the
//     program needs no change.
//   - The only host state instances share is stderr (Log.line). Its concurrency mode is
//     "synchronized": one lock makes each line atomic. The server's own counters are atomics.
//     Nothing else is shared, and no handle, borrow or resource crosses an entry.
//
// Wire contract with the program (see Http.lm): method, decoded path, raw query, request headers
// as `name: value` lines (names lower-case, sorted), body bytes in; status, header lines and body
// bytes out. Anything the host cannot represent faithfully is refused before the program runs
// (400, 413) or after it returns (500); an unexpected program failure is a 500 that says nothing
// about the cause (the cause goes to stderr).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"

	"gohttp/laminar_generated/bindings"
)

const (
	exitUsage      = 64
	exitUnexpected = 70
	// exitAbandoned: shutdown ended with entries still running (a handler that did not return
	// within the grace period). They are reported, never silently dropped.
	exitAbandoned = 71
)

// stderr is shared by the server and by every instance's Log.line, so lines never interleave:
// this lock is the "synchronized" concurrency mode of that shared host resource.
var (
	stderrLock sync.Mutex
)

// Instance accounting, so shutdown can say that every instance created was destroyed (or which
// ones were abandoned). Written by concurrent entries, hence atomics.
var (
	instancesCreated   atomic.Int64
	instancesDestroyed atomic.Int64
)

func logf(format string, args ...any) {
	stderrLock.Lock()
	defer stderrLock.Unlock()
	fmt.Fprintf(os.Stderr, format+"\n", args...)
}

// host implements the platform's hosted operations for one instance.
type host struct{}

// Log.line :: (String) ={!Write}> ()
func (host) LogLine(text string) bindings.LmLogLineOutcome {
	logf("log: %s", text)
	return bindings.LmLogLineOutcome{Status: bindings.StatusOk}
}

type server struct {
	// slots bounds the entries in flight: a request takes a slot for the whole entry and gives it
	// back afterwards. Capacity 1 is the sequential server; capacity N is the opt-in concurrent one.
	slots   chan struct{}
	maxBody int64
}

func plain(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, message+"\n")
}

// controlFree reports whether text has no ASCII control character other than tab.
func controlFree(text string) bool {
	for i := 0; i < len(text); i++ {
		c := text[i]
		if (c < 0x20 && c != '\t') || c == 0x7f {
			return false
		}
	}
	return true
}

// requestHeaders renders the headers the program sees: one `name: value` line per value, names
// lower-cased and sorted, `host` included. A value that is not valid UTF-8 cannot be a Laminar
// string, so the request is refused rather than silently altered.
func requestHeaders(r *http.Request) (string, error) {
	names := make([]string, 0, len(r.Header)+1)
	values := map[string][]string{}
	for name, list := range r.Header {
		lower := strings.ToLower(name)
		names = append(names, lower)
		values[lower] = list
	}
	if _, present := values["host"]; !present && r.Host != "" {
		names = append(names, "host")
		values["host"] = []string{r.Host}
	}
	sort.Strings(names)
	var lines strings.Builder
	for i, name := range names {
		if i > 0 && name == names[i-1] {
			continue
		}
		for _, value := range values[name] {
			if !utf8.ValidString(value) {
				return "", fmt.Errorf("header %s is not valid UTF-8", name)
			}
			if strings.ContainsAny(value, "\r\n\x00") {
				return "", fmt.Errorf("header %s holds a control character", name)
			}
			if lines.Len() > 0 {
				lines.WriteByte('\n')
			}
			lines.WriteString(name + ": " + value)
		}
	}
	return lines.String(), nil
}

// token reports whether name is an RFC 9110 header field name.
func token(name string) bool {
	if name == "" {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z':
		case strings.IndexByte("!#$%&'*+-.^_`|~", c) >= 0:
		default:
			return false
		}
	}
	return true
}

// Headers the host owns: the program may not set them (Go frames the message itself).
var hostOwned = map[string]bool{
	"connection": true, "content-length": true, "keep-alive": true, "proxy-connection": true,
	"te": true, "trailer": true, "transfer-encoding": true, "upgrade": true,
}

type header struct{ name, value string }

// responseHeaders parses the program's header lines. An invalid line fails the whole response.
func responseHeaders(text string) ([]header, error) {
	var parsed []header
	if text == "" {
		return parsed, nil
	}
	for _, line := range strings.Split(text, "\n") {
		if line == "" {
			continue
		}
		colon := strings.IndexByte(line, ':')
		if colon < 0 {
			return nil, fmt.Errorf("header line without a colon: %q", line)
		}
		name, value := line[:colon], strings.TrimSpace(line[colon+1:])
		if !token(name) {
			return nil, fmt.Errorf("invalid header name %q", name)
		}
		if hostOwned[strings.ToLower(name)] {
			return nil, fmt.Errorf("header %s is set by the host", name)
		}
		if !controlFree(value) {
			return nil, fmt.Errorf("header %s holds a control character", name)
		}
		parsed = append(parsed, header{name, value})
	}
	return parsed, nil
}

// enter runs the program once, on a fresh instance, in one of the server's slots. It returns the
// program's response, or a description of the unexpected failure. Whatever happens, the slot is
// given back and the instance is destroyed: an unexpected failure poisons only its own instance.
func (s *server) enter(args bindings.LmPlatformHandleArgs) (bindings.LmPlatformHandleOutcome, error) {
	s.slots <- struct{}{}
	defer func() { <-s.slots }()
	instance, fatal := bindings.New(host{})
	if fatal != nil {
		return bindings.LmPlatformHandleOutcome{}, fmt.Errorf("%s: %s", fatal.Code, fatal.Message)
	}
	instancesCreated.Add(1)
	out := instance.PlatformHandle(args)
	destroyed := instance.Destroy()
	if destroyed == nil {
		instancesDestroyed.Add(1)
	}
	if destroyed != nil && out.Status == bindings.StatusOk {
		return out, fmt.Errorf("destroy: %s", destroyed.Message)
	}
	if out.Status != bindings.StatusOk {
		message := fmt.Sprintf("status %d", out.Status)
		if out.Failure != nil {
			message = fmt.Sprintf("%s: %s", out.Failure.Code, out.Failure.Message)
		}
		return out, errors.New(message)
	}
	return out, nil
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Everything the host can refuse is refused before the program runs and before a slot is
	// taken, so a slow or hostile client never holds up an entry.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, s.maxBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			plain(w, http.StatusRequestEntityTooLarge, "request body too large")
		} else {
			plain(w, http.StatusBadRequest, "request body could not be read")
		}
		return
	}
	if !utf8.ValidString(r.URL.Path) || !utf8.ValidString(r.URL.RawQuery) || !utf8.ValidString(r.Method) {
		plain(w, http.StatusBadRequest, "request target is not valid UTF-8")
		return
	}
	headers, err := requestHeaders(r)
	if err != nil {
		plain(w, http.StatusBadRequest, err.Error())
		return
	}

	var args bindings.LmPlatformHandleArgs
	args.A0.F_6d6574686f64 = r.Method // method
	args.A0.F_70617468 = r.URL.Path   // path
	args.A0.F_7175657279 = r.URL.RawQuery
	args.A0.F_68656164657273 = headers
	args.A0.F_626f6479 = body
	if args.A0.F_626f6479 == nil {
		args.A0.F_626f6479 = []byte{}
	}

	out, err := s.enter(args)
	if err != nil {
		// An unexpected failure: a trap, a host fault, a lifecycle error. The instance is gone
		// and the next request starts a new one. The client learns nothing about the cause.
		logf("fatal: %v", err)
		plain(w, http.StatusInternalServerError, "internal error")
		return
	}

	status := int(out.Value.F_737461747573)
	if status < 200 || status > 599 {
		logf("bad response: status %d is outside 200..599", status)
		plain(w, http.StatusInternalServerError, "internal error")
		return
	}
	parsed, err := responseHeaders(out.Value.F_68656164657273)
	if err != nil {
		logf("bad response: %v", err)
		plain(w, http.StatusInternalServerError, "internal error")
		return
	}
	hasType := false
	for _, h := range parsed {
		w.Header().Add(h.name, h.value)
		if strings.EqualFold(h.name, "content-type") {
			hasType = true
		}
	}
	if !hasType {
		// Never let Go sniff the body: the type is what the program said, or opaque bytes.
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	// The whole body is known, so say how long it is: no chunked framing, whatever the size.
	w.Header().Set("Content-Length", strconv.Itoa(len(out.Value.F_626f6479)))
	w.WriteHeader(status)
	_, _ = w.Write(out.Value.F_626f6479)
}

func run() int {
	address := flag.String("addr", envOr("GO_HTTP_ADDR", "127.0.0.1:8080"), "listen address (host:port; port 0 picks one)")
	maxBody := flag.Int64("max-body", 1<<20, "largest accepted request body in bytes")
	concurrency := flag.Int("concurrency", 1, "entries in flight at once (1 serves one request at a time)")
	grace := flag.Duration("grace", 10*time.Second, "how long shutdown waits for entries in flight")
	flag.Parse()
	if flag.NArg() != 0 || *maxBody < 0 || *concurrency < 1 || *grace < 0 {
		fmt.Fprintln(os.Stderr, "usage: go-http [-addr host:port] [-max-body bytes] [-concurrency n] [-grace duration]")
		return exitUsage
	}
	listener, err := net.Listen("tcp", *address)
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen: %v\n", err)
		return exitUsage
	}
	httpServer := &http.Server{
		Handler:           &server{maxBody: *maxBody, slots: make(chan struct{}, *concurrency)},
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          nil,
	}
	served := make(chan error, 1)
	go func() { served <- httpServer.Serve(listener) }()
	// The one line on stdout: a supervisor (or a test) learns the bound address from it.
	fmt.Printf("listening http://%s\n", listener.Addr())

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case err := <-served:
		fmt.Fprintf(os.Stderr, "serve: %v\n", err)
		return exitUnexpected
	case <-stop:
	}
	// Shutdown closes the listener at once and waits for the requests in flight, so every entry
	// that started completes. An entry that does not return within the grace period is reported
	// and abandoned (it cannot be interrupted: entries are not preemptible), the process exits
	// with exitAbandoned, and the instance is counted as live, never reused.
	ctx, cancel := context.WithTimeout(context.Background(), *grace)
	defer cancel()
	err = httpServer.Shutdown(ctx)
	created, destroyed := instancesCreated.Load(), instancesDestroyed.Load()
	logf("shutdown: instances created=%d destroyed=%d live=%d", created, destroyed, created-destroyed)
	if created != destroyed {
		logf("shutdown: %d entr%s abandoned", created-destroyed, plural(created-destroyed))
		return exitAbandoned
	}
	if err != nil {
		logf("shutdown: %v", err)
		return exitUnexpected
	}
	return 0
}

func plural(n int64) string {
	if n == 1 {
		return "y"
	}
	return "ies"
}

func envOr(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok && value != "" {
		return value
	}
	return fallback
}

func main() { os.Exit(run()) }
