package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type Node struct{ key, left, right, height int64 }

func h(v []Node, i int64) int64 {
	if i < 0 {
		return 0
	}
	return v[i].height
}
func update(v []Node, i int64) { v[i].height = 1 + max(h(v, v[i].left), h(v, v[i].right)) }
func rl(v []Node, i int64) int64 {
	j := v[i].right
	v[i].right = v[j].left
	v[j].left = i
	update(v, i)
	update(v, j)
	return j
}
func rr(v []Node, i int64) int64 {
	j := v[i].left
	v[i].left = v[j].right
	v[j].right = i
	update(v, i)
	update(v, j)
	return j
}
func balance(v []Node, i int64) int64 {
	update(v, i)
	l, r := v[i].left, v[i].right
	d := h(v, l) - h(v, r)
	if d > 1 {
		if h(v, v[l].left) < h(v, v[l].right) {
			v[i].left = rl(v, l)
		}
		return rr(v, i)
	}
	if d < -1 {
		if h(v, v[r].right) < h(v, v[r].left) {
			v[i].right = rr(v, r)
		}
		return rl(v, i)
	}
	return i
}
func insert(v []Node, i, k int64, next *int64) int64 {
	if i < 0 {
		at := *next
		*next++
		v[at] = Node{k, -1, -1, 1}
		return at
	}
	if k == v[i].key {
		return i
	}
	if k < v[i].key {
		v[i].left = insert(v, v[i].left, k, next)
	} else {
		v[i].right = insert(v, v[i].right, k, next)
	}
	return balance(v, i)
}
func removeKey(v []Node, i, k int64) int64 {
	if i < 0 {
		return -1
	}
	if k < v[i].key {
		v[i].left = removeKey(v, v[i].left, k)
	} else if k > v[i].key {
		v[i].right = removeKey(v, v[i].right, k)
	} else {
		l, r := v[i].left, v[i].right
		if l < 0 {
			return r
		}
		if r < 0 {
			return l
		}
		j := r
		for v[j].left >= 0 {
			j = v[j].left
		}
		v[i].key = v[j].key
		v[i].right = removeKey(v, r, v[j].key)
	}
	return balance(v, i)
}
func contains(v []Node, i, k int64) int64 {
	for i >= 0 {
		if k == v[i].key {
			return 1
		}
		if k < v[i].key {
			i = v[i].left
		} else {
			i = v[i].right
		}
	}
	return 0
}
func audit(v []Node, i, low, high int64, depth int) int64 {
	if depth > len(v) {
		panic("cycle")
	}
	if i < 0 {
		return 0
	}
	if i >= int64(len(v)) || v[i].key <= low || v[i].key >= high {
		panic("order")
	}
	a, b := audit(v, v[i].left, low, v[i].key, depth+1), audit(v, v[i].right, v[i].key, high, depth+1)
	if a-b > 1 || b-a > 1 {
		panic("balance")
	}
	ht := 1 + max(a, b)
	if v[i].height != ht {
		panic("height")
	}
	return ht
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
		v := make([]Node, n)
		var next int64
		root := int64(-1)
		out = make([]int64, n)
		for i, x := range ops {
			k := x / 3 % 97
			out[i] = contains(v, root, k)
			if x%3 == 0 {
				root = insert(v, root, k, &next)
			} else if x%3 == 2 {
				root = removeKey(v, root, k)
			}
			audit(v, root, -1, 97, 0)
		}
		var d int64
		for _, x := range out {
			d = (d*131 + x + 3) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]any{out, total})
}
