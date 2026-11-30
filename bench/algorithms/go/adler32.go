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
	v := make([]int64, n)
	for i := range v {
		if _, e := fmt.Fscan(in, &v[i]); e != nil || v[i] < 0 || v[i] > 255 {
			os.Exit(2)
		}
	}
	var digest, total int64
	for r := 0; r < b; r++ {
		a, z := int64(1), int64(0)
		for _, x := range v {
			a = (a + x) % 65521
			z = (z + a) % 65521
		}
		digest = z*65536 + a
		total = (total + digest) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]int64{digest, total})
}
