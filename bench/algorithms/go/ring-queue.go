package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type Queue struct {
	buf         []int64
	head, count int
}

func (q *Queue) push(value int64) {
	if q.count == len(q.buf) {
		next := make([]int64, len(q.buf)*2)
		for i := 0; i < q.count; i++ {
			next[i] = q.buf[(q.head+i)%len(q.buf)]
		}
		q.buf = next
		q.head = 0
	}
	q.buf[(q.head+q.count)%len(q.buf)] = value
	q.count++
}
func (q *Queue) pop() int64 {
	if q.count == 0 {
		return -1
	}
	v := q.buf[q.head]
	q.head = (q.head + 1) % len(q.buf)
	q.count--
	return v
}
func main() {
	in := bufio.NewReader(os.Stdin)
	var n, b int
	if _, err := fmt.Fscan(in, &n, &b); err != nil || n < 0 || b < 1 {
		os.Exit(2)
	}
	ops := make([]int64, n)
	for i := range ops {
		if _, err := fmt.Fscan(in, &ops[i]); err != nil {
			os.Exit(2)
		}
	}
	var out []int64
	var total int64
	for repeat := 0; repeat < b; repeat++ {
		q := Queue{buf: make([]int64, 2)}
		out = make([]int64, n)
		for i, x := range ops {
			if x < 0 {
				out[i] = q.pop()
			} else {
				q.push(x)
				out[i] = -2
			}
		}
		var d int64
		for _, x := range out {
			d = (d*131 + x + 3) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]any{out, total})
}
