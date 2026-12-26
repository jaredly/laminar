// The host of test/go/hot-go.test.ts, on the operations of demo-net. It runs several instances
// of the program at once, each with a queue of lines that `Network.recv` takes from. It writes `?` when one waits. Commands:
//
//	new <name>            starts an instance
//	<name> <line>         gives an instance a line
//	end <name>            ends its input
//	collected <name>      waits until nothing refers to the instance any more
package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"runtime"
	"strings"
	"time"

	"demonet/laminar_generated/bindings"
)

type host struct {
	name  string
	lines chan string
}

func (h *host) ConsolePrint(text string) bindings.LmConsolePrintOutcome {
	if text == "fail" {
		return bindings.LmConsolePrintOutcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "no more paper"}}
	}
	fmt.Println(h.name + " " + text)
	return bindings.LmConsolePrintOutcome{Status: bindings.StatusOk}
}

func (h *host) NetworkRecv(ctx context.Context, handle int64) bindings.LmNetworkRecvOutcome {
	fmt.Println("?")
	return bindings.LmNetworkRecvOutcome{Status: bindings.StatusOk, Value: <-h.lines}
}

func (h *host) NetworkListen(port int64) (out bindings.LmNetworkListenOutcome) { return }
func (h *host) NetworkAccept(ctx context.Context, handle int64) (out bindings.LmNetworkAcceptOutcome) {
	return
}
func (h *host) NetworkSend(handle int64, text string) (out bindings.LmNetworkSendOutcome)  { return }
func (h *host) NetworkCloseHandle(handle int64) (out bindings.LmNetworkCloseHandleOutcome) { return }

func run(instance *bindings.Instance, h *host) {
	out := instance.PlatformRun()
	if out.Failure != nil {
		fmt.Println(h.name, "failed", out.Failure.Code, out.Failure.Message)
	} else {
		fmt.Println(h.name, "returned", out.Value)
	}
	instance.Destroy()
}

func collected(done chan struct{}) string {
	for range 100 {
		runtime.GC()
		select {
		case <-done:
			return "collected"
		case <-time.After(10 * time.Millisecond):
		}
	}
	return "leaked"
}

func main() {
	hosts := map[string]*host{}
	gone := map[string]chan struct{}{}
	commands := bufio.NewScanner(os.Stdin)
	for commands.Scan() {
		word, rest, _ := strings.Cut(commands.Text(), " ")
		switch word {
		case "new":
			h := &host{rest, make(chan string)}
			instance, fatal := bindings.New(h)
			if fatal != nil {
				panic(fatal.Message)
			}
			hosts[rest], gone[rest] = h, make(chan struct{})
			runtime.AddCleanup(instance, func(done chan struct{}) { close(done) }, gone[rest])
			go run(instance, h)
		case "end":
			close(hosts[rest].lines)
			delete(hosts, rest)
		case "collected":
			fmt.Println(rest, collected(gone[rest]))
		case "":
		default:
			hosts[word].lines <- rest
		}
	}
}
