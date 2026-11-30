package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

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
		v := make([]int64, n)
		count := 0
		out = make([]int64, n)
		for k, x := range ops {
			if x >= 0 {
				i := count
				count++
				v[i] = x
				for i > 0 {
					p := (i - 1) / 2
					if v[p] <= v[i] {
						break
					}
					v[p], v[i] = v[i], v[p]
					i = p
				}
				out[k] = -2
			} else if count == 0 {
				out[k] = -1
			} else {
				out[k] = v[0]
				count--
				if count > 0 {
					v[0] = v[count]
					i := 0
					for 2*i+1 < count {
						j := 2*i + 1
						if j+1 < count && v[j+1] < v[j] {
							j++
						}
						if v[i] <= v[j] {
							break
						}
						v[i], v[j] = v[j], v[i]
						i = j
					}
				}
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
