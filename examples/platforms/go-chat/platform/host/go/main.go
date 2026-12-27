// The go-chat adapter: an HTTP server whose /ws connections each run one program instance for as
// long as the connection lasts. Trusted host code; nothing here is a sandbox.
package main

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
	"golang.org/x/crypto/bcrypt"

	"gochat/laminar_generated/bindings"
)

//go:embed index.html
var page []byte

const (
	maxMessage = 4096 // bytes in one incoming message
	outboxSize = 256  // must exceed the history a join replays
	exitUsage  = 64
	exitFatal  = 70
)

type server struct {
	db  *sql.DB
	hub hub
	// Cancelled at shutdown, which ends every connection.
	ctx         context.Context
	connections sync.WaitGroup
}

// client is the host value of one instance: the operations of one connection.
type client struct {
	server *server
	conn   *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc
	outbox chan string
	// Messages from the peer, closed when there will be no more. A reader of its own lets a
	// cancelled `receive` give up without touching the connection.
	incoming chan bindings.LmSocketReceiveResult
	room     string // guarded by server.hub.mu
}

var (
	unit    = bindings.LmSocketSendOutcome{Status: bindings.StatusOk}
	noMatch = sync.OnceValue(func() []byte {
		hash, err := bcrypt.GenerateFromPassword([]byte("no such user"), bcrypt.DefaultCost)
		if err != nil {
			panic(err)
		}
		return hash
	})
)

func (c *client) LogLine(text string) bindings.LmLogLineOutcome {
	log.Print(text)
	return unit
}

// SocketReceive is `!Async`: ctx is cancelled when the program's task is.
func (c *client) SocketReceive(ctx context.Context) bindings.LmSocketReceiveOutcome {
	select {
	case message, open := <-c.incoming:
		if !open {
			message = bindings.LmSocketReceiveResult_Closed()
		}
		return bindings.LmSocketReceiveOutcome{Status: bindings.StatusOk, Value: message}
	case <-ctx.Done():
		return bindings.LmSocketReceiveOutcome{Status: bindings.StatusCancelled}
	}
}

// read turns the peer's messages into `Socket.Incoming` values, one ahead of the program.
func (c *client) read() {
	defer close(c.incoming)
	for {
		kind, data, err := c.conn.Read(c.ctx)
		if err != nil {
			return
		}
		if kind != websocket.MessageText || !utf8.Valid(data) {
			c.conn.Close(websocket.StatusUnsupportedData, "text messages only")
			return
		}
		message := bindings.LmSocketReceiveResult_Invalid()
		if document, err := parseJSON(data); err == nil {
			message = bindings.LmSocketReceiveResult_Message(document)
		}
		select {
		case c.incoming <- message:
		case <-c.ctx.Done():
			return
		}
	}
}

func (c *client) SocketSend(document bindings.LmSocketSendArg0) bindings.LmSocketSendOutcome {
	c.deliver(printJSON(document))
	return unit
}

func (c *client) RoomsJoin(room, name string) bindings.LmRoomsJoinOutcome {
	c.server.hub.join(c, room, name)
	return unit
}

func (c *client) RoomsLeave() bindings.LmRoomsLeaveOutcome {
	c.server.hub.leave(c)
	return unit
}

func (c *client) RoomsBroadcast(room string, document bindings.LmRoomsBroadcastArg1) bindings.LmRoomsBroadcastOutcome {
	c.server.hub.broadcast(room, printJSON(document))
	return unit
}

func (c *client) RoomsMembers(room string) bindings.LmRoomsMembersOutcome {
	return bindings.LmRoomsMembersOutcome{Status: bindings.StatusOk, Value: c.server.hub.members(room)}
}

func (c *client) PasswordHash(password string) (out bindings.LmPasswordHashOutcome) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if errors.Is(err, bcrypt.ErrPasswordTooLong) {
		out.Status, out.Error.Case = bindings.StatusDeclaredError, 1 // TooLong
		return out
	}
	if err != nil {
		panic(err)
	}
	return bindings.LmPasswordHashOutcome{Status: bindings.StatusOk, Value: string(hash)}
}

func (c *client) PasswordVerify(password, hash string) bindings.LmPasswordVerifyOutcome {
	stored := []byte(hash)
	if _, err := bcrypt.Cost(stored); err != nil {
		// No such user. Spend the same time, then say no.
		bcrypt.CompareHashAndPassword(noMatch(), []byte(password))
		return bindings.LmPasswordVerifyOutcome{Status: bindings.StatusOk, Value: false}
	}
	matches := bcrypt.CompareHashAndPassword(stored, []byte(password)) == nil
	return bindings.LmPasswordVerifyOutcome{Status: bindings.StatusOk, Value: matches}
}

// write sends the outbox to the peer and pings it, so a vanished peer is noticed.
func (c *client) write(done chan<- struct{}) {
	defer close(done)
	defer c.cancel()
	ping := time.NewTicker(30 * time.Second)
	defer ping.Stop()
	send := func(text string) error {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return c.conn.Write(ctx, websocket.MessageText, []byte(text))
	}
	for {
		select {
		case text := <-c.outbox:
			if send(text) != nil {
				return
			}
		case <-ping.C:
			ctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
			err := c.conn.Ping(ctx)
			cancel()
			if err != nil {
				return
			}
		case <-c.ctx.Done():
			// Flush what was queued before the session ended.
			for {
				select {
				case text := <-c.outbox:
					if send(text) != nil {
						return
					}
				default:
					return
				}
			}
		}
	}
}

func (s *server) serveSocket(w http.ResponseWriter, r *http.Request) {
	// Accept refuses a browser page from another origin.
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	s.connections.Add(1)
	defer s.connections.Done()
	conn.SetReadLimit(maxMessage)

	ctx, cancel := context.WithCancel(s.ctx)
	c := &client{server: s, conn: conn, ctx: ctx, cancel: cancel, outbox: make(chan string, outboxSize),
		incoming: make(chan bindings.LmSocketReceiveResult)}
	written := make(chan struct{})
	go c.write(written)
	go c.read()
	defer func() {
		s.hub.leave(c)
		cancel()
		<-written
		conn.Close(websocket.StatusNormalClosure, "")
	}()

	instance, fatal := bindings.New(c)
	if fatal != nil {
		log.Printf("fatal: %s: %s", fatal.Code, fatal.Message)
		return
	}
	defer instance.Destroy()
	// The whole conversation happens inside this call.
	if out := instance.PlatformSession(); out.Status != bindings.StatusOk {
		logOutcome("session", out.Status, out.Failure)
	}
}

func logOutcome(what string, status bindings.Status, failure *bindings.Fatal) {
	if failure != nil {
		log.Printf("fatal: %s: %s: %s", what, failure.Code, failure.Message)
	} else {
		log.Printf("fatal: %s: status %d", what, status)
	}
}

// setup runs the program's one-time entry before anything listens.
func (s *server) setup() error {
	instance, fatal := bindings.New(&client{server: s})
	if fatal != nil {
		return errors.New(fatal.Message)
	}
	defer instance.Destroy()
	out := instance.PlatformSetup()
	if out.Status != bindings.StatusOk {
		logOutcome("setup", out.Status, out.Failure)
	}
	if out.Status != bindings.StatusOk || !out.Value {
		return errors.New("setup failed")
	}
	return nil
}

func run() int {
	address := flag.String("addr", "127.0.0.1:8080", "listen address (host:port; port 0 picks one)")
	path := flag.String("db", "chat.db", "SQLite database file")
	clientDir := flag.String("client-dir", "", "dist directory of the built ts-browser chat client")
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		return exitUsage
	}

	const clientPage = "host/ts-browser/"
	if *clientDir != "" {
		info, err := os.Stat(filepath.Join(*clientDir, clientPage, "index.html"))
		if err != nil || !info.Mode().IsRegular() {
			log.Print("client-dir must be the dist directory of a built ts-browser chat client")
			return exitUsage
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	db, err := openDatabase(*path)
	if err != nil {
		log.Printf("database: %v", err)
		return exitFatal
	}
	defer db.Close()
	s := &server{db: db, ctx: ctx, hub: hub{rooms: map[string]map[*client]string{}}}
	if err := s.setup(); err != nil {
		log.Print(err)
		return exitFatal
	}

	listener, err := net.Listen("tcp", *address)
	if err != nil {
		log.Printf("listen: %v", err)
		return exitUsage
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ws", s.serveSocket)
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(page)
	})
	if *clientDir != "" {
		mux.Handle("GET /", http.FileServer(http.Dir(*clientDir)))
		mux.HandleFunc("GET /chat", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/"+clientPage, http.StatusFound)
		})
	}
	httpServer := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	served := make(chan error, 1)
	go func() { served <- httpServer.Serve(listener) }()
	fmt.Printf("listening http://%s\n", listener.Addr())

	select {
	case err := <-served:
		log.Printf("serve: %v", err)
		return exitFatal
	case <-ctx.Done():
	}
	// Shutdown does not wait for upgraded connections; the cancelled context ends them.
	grace, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	httpServer.Shutdown(grace)
	s.connections.Wait()
	return 0
}

func main() { os.Exit(run()) }
