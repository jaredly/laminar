package main

// A synchronous, timed key reader mirroring src/hot/timed-input.ts (the behavioral specification).
// POSIX only: `/dev/tty` when stdin is a terminal, else `/dev/stdin`, opened non-blocking; on a
// terminal only ICANON|ECHO|ISIG are cleared (mirroring `stty -icanon -echo -isig`) and the saved
// state is restored on close, fatal paths and external signals. Ctrl-C is read as byte 0x03 and
// restores before exiting 130.

import (
	"errors"
	"fmt"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

const (
	escapeGraceMs = 25
	pollSliceMs   = 5
	readBuffer    = 256
)

type timedInput struct {
	mu        sync.Mutex
	fd        int
	saved     syscall.Termios
	haveSaved bool
	restored  bool
	closed    bool

	signalCh   chan os.Signal
	signalStop chan struct{}

	ended        bool
	pending      []byte
	pendingSince int64
	buffer       [readBuffer]byte
}

func nowMilli() int64 {
	return time.Now().UnixMilli()
}

func sleepMilli(milliseconds int64) {
	if milliseconds < 1 {
		milliseconds = 1
	}
	time.Sleep(time.Duration(milliseconds) * time.Millisecond)
}

// openTimedInput opens the terminal (or stdin when it is a pipe) and prepares non-blocking timed
// reads. Call close at the end of the host's life; installation of the signal restorer restores
// the terminal on external SIGINT/SIGTERM/SIGHUP before terminating with the default disposition.
func openTimedInput() (*timedInput, error) {
	isTTY := false
	if _, err := getTermios(int(os.Stdin.Fd())); err == nil {
		isTTY = true
	}
	flags := syscall.O_RDONLY | syscall.O_NONBLOCK
	path := "/dev/stdin"
	if isTTY {
		path = "/dev/tty"
	}
	fd, err := syscall.Open(path, flags, 0)
	if err != nil && isTTY {
		// `/dev/tty` needs a controlling terminal; stdin is the usual fallback.
		path = "/dev/stdin"
		fd, err = syscall.Open(path, flags, 0)
	}
	if errors.Is(err, syscall.ENXIO) {
		// Linux cannot open a socket by path, and a parent such as Node or Bun may pass one as
		// stdin. Read the inherited descriptor itself then.
		fd, err = syscall.Dup(int(os.Stdin.Fd()))
	}
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	// Opening /dev/stdin on macOS (a socketpair under Bun) can clear O_NONBLOCK on the new
	// descriptor, so set it explicitly after open.
	if err := syscall.SetNonblock(fd, true); err != nil {
		_ = syscall.Close(fd)
		return nil, fmt.Errorf("set nonblocking %s: %w", path, err)
	}
	reader := &timedInput{fd: fd}
	if isTTY {
		saved, err := getTermios(fd)
		if err != nil {
			_ = syscall.Close(fd)
			return nil, fmt.Errorf("read terminal state: %w", err)
		}
		raw := saved
		// Mirror `stty -icanon -echo -isig`: clear only those three local flags, preserving every
		// other attribute. -isig is off and Ctrl-C arrives as a byte handled in the read loop.
		raw.Lflag &^= syscall.ICANON | syscall.ECHO | syscall.ISIG
		if err := setTermios(fd, raw); err != nil {
			_ = syscall.Close(fd)
			return nil, fmt.Errorf("set terminal state: %w", err)
		}
		reader.saved = saved
		reader.haveSaved = true
		reader.installSignalRestore()
	}
	return reader, nil
}

// installSignalRestore catches externally delivered terminal signals, restores the saved state,
// then restores the default disposition and re-raises the signal so the process terminates as
// the signal dictates.
func (r *timedInput) installSignalRestore() {
	r.signalCh = make(chan os.Signal, 1)
	r.signalStop = make(chan struct{})
	signal.Notify(r.signalCh, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	go func() {
		select {
		case sig := <-r.signalCh:
			r.restore()
			signal.Reset(sig)
			if unixSignal, ok := sig.(syscall.Signal); ok {
				_ = syscall.Kill(os.Getpid(), unixSignal)
			}
		case <-r.signalStop:
		}
	}()
}

func (r *timedInput) restore() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.restoreLocked()
}

func (r *timedInput) restoreLocked() {
	if r.restored {
		return
	}
	r.restored = true
	if r.haveSaved && r.fd >= 0 {
		_ = setTermios(r.fd, r.saved)
	}
}

// close restores the terminal and releases the descriptor. Idempotent.
func (r *timedInput) close() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	r.restoreLocked()
	fd := r.fd
	r.fd = -1
	stop := r.signalStop
	r.signalStop = nil
	if r.signalCh != nil {
		signal.Stop(r.signalCh)
	}
	r.mu.Unlock()
	if stop != nil {
		close(stop)
	}
	if fd >= 0 {
		_ = syscall.Close(fd)
	}
}

// settle resolves an incomplete escape sequence once its grace window has passed.
func (r *timedInput) settle(keys *[]string) {
	if len(r.pending) == 0 {
		r.pendingSince = 0
		return
	}
	now := nowMilli()
	if r.pendingSince == 0 {
		r.pendingSince = now
	}
	if now-r.pendingSince < escapeGraceMs {
		return
	}
	if len(r.pending) == 1 && r.pending[0] == 0x1b {
		*keys = append(*keys, "Escape")
	}
	r.pending = nil
	r.pendingSince = 0
}

// readEvents returns the key events received before deadlineMs elapses, in arrival order. A
// deadlineMs of 0 or less waits until at least one key arrives. ok=false with a nil error means
// end of input and release of the descriptor; the error is a fatal read/open failure.
func (r *timedInput) readEvents(deadlineMs int64) (events []string, ok bool, err error) {
	r.mu.Lock()
	closed := r.closed
	r.mu.Unlock()
	if closed {
		return nil, false, nil
	}
	untilKey := deadlineMs <= 0
	var deadline int64
	if !untilKey {
		deadline = nowMilli() + deadlineMs
	}
	keys := []string{}
	for {
		if !r.ended {
			// Drain every byte currently available; a non-blocking read reports EAGAIN idle.
			for {
				count, readErr := syscall.Read(r.fd, r.buffer[:])
				if readErr != nil {
					if readErr == syscall.EAGAIN || readErr == syscall.EWOULDBLOCK {
						break
					}
					if readErr == syscall.EINTR {
						continue
					}
					r.close()
					return nil, false, fmt.Errorf("read input: %w", readErr)
				}
				if count == 0 {
					r.ended = true
					break
				}
				for index := 0; index < count; index++ {
					b := r.buffer[index]
					if b == 0x03 {
						// Ctrl-C under -isig: restore before exiting, so the shell prompt after the
						// interrupt is clean.
						r.close()
						os.Exit(130)
					}
					r.pending = append(r.pending, b)
				}
			}
		}

		if len(r.pending) > 0 {
			decoded, rest := decodeKeys(r.pending)
			r.pending = rest
			keys = append(keys, decoded...)
			if len(r.pending) == 0 {
				r.pendingSince = 0
			}
		}
		r.settle(&keys)

		if r.ended {
			if len(keys) == 0 && len(r.pending) > 0 {
				// Let a final lone ESC settle before reporting end of input.
				sleepMilli(pollSliceMs)
				continue
			}
			if len(keys) == 0 {
				r.close()
				return nil, false, nil
			}
			if untilKey {
				return keys, true, nil
			}
			// With fps > 0, finish the frame window so frames stay paced when input ends.
		}

		if untilKey {
			if len(keys) > 0 {
				return keys, true, nil
			}
		} else if nowMilli() >= deadline {
			return keys, true, nil
		}

		now := nowMilli()
		slice := int64(pollSliceMs)
		if !untilKey {
			if remaining := deadline - now; remaining < slice {
				slice = remaining
			}
		}
		if len(r.pending) > 0 && r.pendingSince != 0 {
			if remaining := int64(escapeGraceMs) - (now - r.pendingSince); remaining < slice {
				slice = remaining
			}
		}
		sleepMilli(slice)
	}
}
