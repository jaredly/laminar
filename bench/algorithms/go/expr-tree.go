package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type kind int

const (
	num kind = iota
	add
	mul
	neg
)

type expr struct {
	kind kind
	n    int64
	a, b *expr
}

func build(v []int64) *expr {
	if len(v) == 0 {
		return &expr{}
	}
	if len(v) == 1 {
		return &expr{n: v[0] % 10}
	}
	mid := len(v) / 2
	a, b := build(v[:mid]), build(v[mid:])
	if len(v)%3 == 0 {
		return &expr{kind: mul, a: a, b: b}
	}
	sum := &expr{kind: add, a: a, b: b}
	if len(v)%3 == 1 {
		return sum
	}
	return &expr{kind: neg, a: sum}
}
func zero(e *expr) bool { return e.kind == num && e.n == 0 }
func simplify(e *expr) *expr {
	if e.kind == num {
		return &expr{n: e.n}
	}
	a := simplify(e.a)
	if e.kind == neg {
		if a.kind == neg {
			return a.a
		}
		return &expr{kind: neg, a: a}
	}
	b := simplify(e.b)
	if e.kind == add && zero(a) {
		return b
	}
	if e.kind == add && zero(b) {
		return a
	}
	if e.kind == mul && (zero(a) || zero(b)) {
		return &expr{}
	}
	return &expr{kind: e.kind, a: a, b: b}
}
func eval(e *expr) int64 {
	switch e.kind {
	case num:
		return e.n
	case neg:
		return (1009 - eval(e.a)) % 1009
	case add:
		return (eval(e.a) + eval(e.b)) % 1009
	default:
		return eval(e.a) * eval(e.b) % 1009
	}
}
func nodes(e *expr) int64 {
	if e == nil {
		return 0
	}
	return 1 + nodes(e.a) + nodes(e.b)
}
func kernel(v []int64) int64 {
	e := simplify(build(v))
	return (eval(e)*4096 + nodes(e)) % 1000000007
}
func main() {
	in := bufio.NewReader(os.Stdin)
	var n, b int
	if _, err := fmt.Fscan(in, &n, &b); err != nil || n < 0 || b < 1 {
		os.Exit(2)
	}
	v := make([]int64, n)
	for i := range v {
		if _, err := fmt.Fscan(in, &v[i]); err != nil {
			os.Exit(2)
		}
	}
	var result, total int64
	for r := 0; r < b; r++ {
		result = kernel(v)
		total = (total + result) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]int64{result, total})
}
