// Room membership and fan-out: the only mutable state connections share besides the database.
package main

import (
	"sort"
	"sync"
)

type hub struct {
	// One lock for membership and enqueueing, so every member of a room sees the same order.
	mu    sync.Mutex
	rooms map[string]map[*client]string // room -> connection -> display name
}

// deliver never blocks: a client that has fallen a whole buffer behind is disconnected.
func (c *client) deliver(text string) {
	select {
	case c.outbox <- text:
	default:
		c.cancel()
	}
}

func (h *hub) join(c *client, room, name string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.remove(c)
	if h.rooms[room] == nil {
		h.rooms[room] = map[*client]string{}
	}
	h.rooms[room][c] = name
	c.room = room
}

// remove expects the lock to be held.
func (h *hub) remove(c *client) {
	members := h.rooms[c.room]
	delete(members, c)
	if len(members) == 0 {
		delete(h.rooms, c.room)
	}
	c.room = ""
}

func (h *hub) leave(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.remove(c)
}

func (h *hub) broadcast(room, text string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.rooms[room] {
		c.deliver(text)
	}
}

func (h *hub) members(room string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	names := []string{}
	for _, name := range h.rooms[room] {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}
