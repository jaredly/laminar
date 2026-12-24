package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
)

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
	text := make([]byte, 0, 5*n)
	for r := 0; r < b; r++ {
		text = text[:0]
		for _, x := range v {
			text = strconv.AppendInt(text, x, 10)
			text = append(text, ',')
		}
		digest = 0
		for _, c := range text {
			digest = (digest*131 + int64(c) + 3) % 1000000007
		}
		total = (total + digest) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]int64{digest, total})
}
