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
	v := make([]uint8, n)
	for i := range v {
		var x int64
		if _, e := fmt.Fscan(in, &x); e != nil || x < 0 || x > 255 {
			os.Exit(2)
		}
		v[i] = uint8(x)
	}
	var digest, total int64
	for r := 0; r < b; r++ {
		a, z := int64(1), int64(0)
		for _, x := range v {
			a = (a + int64(x)) % 65521
			z = (z + a) % 65521
		}
		digest = z*65536 + a
		total = (total + digest) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]int64{digest, total})
}
