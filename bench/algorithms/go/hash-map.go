package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type Slot struct{ status, key, value int64 }
type Map struct {
	slots []Slot
	count int
}

func (m *Map) find(key int64) int {
	i := int(key*17) % len(m.slots)
	tomb := -1
	for step := 0; step < len(m.slots); step++ {
		s := m.slots[i]
		if s.status == 0 {
			if tomb >= 0 {
				return tomb
			}
			return i
		}
		if s.status == 1 && s.key == key {
			return i
		}
		if s.status == 2 && tomb < 0 {
			tomb = i
		}
		i = (i + 1) % len(m.slots)
	}
	return tomb
}
func (m *Map) grow() {
	next := Map{slots: make([]Slot, len(m.slots)*2), count: m.count}
	for _, s := range m.slots {
		if s.status == 1 {
			next.slots[next.find(s.key)] = s
		}
	}
	*m = next
}
func (m *Map) operate(code int64) int64 {
	op, key, value := code%3, code/3%23, code/69
	if op == 0 && m.count*2 >= len(m.slots) {
		m.grow()
	}
	at := m.find(key)
	present := at >= 0 && m.slots[at].status == 1
	if op == 0 {
		if at < 0 {
			panic("full")
		}
		if !present {
			m.count++
		}
		m.slots[at] = Slot{1, key, value}
		return value
	}
	if !present {
		return -1
	}
	old := m.slots[at].value
	if op == 2 {
		m.slots[at] = Slot{2, 0, 0}
		m.count--
	}
	return old
}
func main() {
	in := bufio.NewReader(os.Stdin)
	var n, b int
	if _, e := fmt.Fscan(in, &n, &b); e != nil || n < 0 || b < 1 {
		os.Exit(2)
	}
	ops := make([]int64, n)
	for i := range ops {
		if _, e := fmt.Fscan(in, &ops[i]); e != nil {
			os.Exit(2)
		}
	}
	var out []int64
	var total int64
	for r := 0; r < b; r++ {
		m := Map{slots: make([]Slot, 8)}
		out = make([]int64, n)
		for i, x := range ops {
			out[i] = m.operate(x)
		}
		var d int64
		for _, x := range out {
			d = (d*131 + x + 3) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]any{out, total})
}
