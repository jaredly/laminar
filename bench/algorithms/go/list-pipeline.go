package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type node[T any] struct {
	value T
	next  *node[T]
}

func mapList[T, U any](xs *node[T], f func(T) U) *node[U] {
	var head *node[U]
	end := &head
	for ; xs != nil; xs = xs.next {
		*end = &node[U]{value: f(xs.value)}
		end = &(*end).next
	}
	return head
}
func filter[T any](xs *node[T], keep func(T) bool) *node[T] {
	var head *node[T]
	end := &head
	for ; xs != nil; xs = xs.next {
		if keep(xs.value) {
			*end = &node[T]{value: xs.value}
			end = &(*end).next
		}
	}
	return head
}
func reverse[T any](xs *node[T]) *node[T] {
	var head *node[T]
	for ; xs != nil; xs = xs.next {
		head = &node[T]{xs.value, head}
	}
	return head
}
func fold[T, A any](xs *node[T], acc A, f func(A, T) A) A {
	for ; xs != nil; xs = xs.next {
		acc = f(acc, xs.value)
	}
	return acc
}
func kernel(v []int64) int64 {
	offset := int64(len(v) % 7)
	var xs *node[int64]
	for i := len(v) - 1; i >= 0; i-- {
		xs = &node[int64]{v[i], xs}
	}
	mapped := mapList(xs, func(x int64) int64 { return x*3 + offset })
	kept := filter(mapped, func(x int64) bool { return x%2 == 0 })
	return fold(reverse(kept), 0, func(h, x int64) int64 { return (h*131 + x) % 1000000007 })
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
