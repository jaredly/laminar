package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
)

type entry struct {
	next  *entry
	word  string
	count int64
}

func kernel(v, out []int64) {
	var head *entry
	for i, x := range v {
		word := "item-" + strconv.FormatInt(x%32, 10)
		at := &head
		for *at != nil && (*at).word != word {
			at = &(*at).next
		}
		if *at == nil {
			*at = &entry{word: word}
		}
		(*at).count++
		out[i] = (*at).count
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
	var out []int64
	var total int64
	for r := 0; r < b; r++ {
		out = make([]int64, n)
		kernel(v, out)
		var d int64
		for _, x := range out {
			d = (d*131 + x + 3) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]any{out, total})
}
