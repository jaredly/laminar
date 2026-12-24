package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type node struct {
	value int64
	next  *node
}

func main() {
	in := bufio.NewReader(os.Stdin)
	var n, b int
	if _, e := fmt.Fscan(in, &n, &b); e != nil || n < 0 || b < 1 {
		os.Exit(2)
	}
	v := make([]int64, n)
	for i := range v {
		if _, e := fmt.Fscan(in, &v[i]); e != nil || v[i] < 0 || v[i] > 1000 {
			os.Exit(2)
		}
	}
	var digest, total int64
	for r := 0; r < b; r++ {
		var head *node
		for _, x := range v {
			head = &node{value: x, next: head}
		}
		digest = 0
		for p := head; p != nil; p = p.next {
			digest = (digest*131 + p.value + 3) % 1000000007
		}
		total = (total + digest) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]int64{digest, total})
}
