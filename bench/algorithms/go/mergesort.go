package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type Item [2]int64

func sort(a, scratch []Item) {
	for w := 1; w < len(a); w *= 2 {
		for start := 0; start < len(a); start += 2 * w {
			mid := min(start+w, len(a))
			end := min(start+2*w, len(a))
			i, j := start, mid
			for k := start; k < end; k++ {
				if i < mid && (j == end || a[i][0] <= a[j][0]) {
					scratch[k] = a[i]
					i++
				} else {
					scratch[k] = a[j]
					j++
				}
			}
			copy(a[start:end], scratch[start:end])
		}
	}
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
	var a []Item
	var total int64
	for repeat := 0; repeat < b; repeat++ {
		a = make([]Item, n)
		scratch := make([]Item, n)
		for i := range v {
			a[i] = Item{v[i], int64(i)}
		}
		sort(a, scratch)
		var d int64
		for _, x := range a {
			d = (d*131 + x[0]*17 + x[1]) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]any{a, total})
}
