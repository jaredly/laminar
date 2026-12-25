package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

var weights = [...]int64{3, 1, 4, 1, 5, 9, 2, 6}

type curve interface{ at(x int64) int64 }
type line struct{ slope, base int64 }
type square int64

func (l line) at(x int64) int64   { return l.slope*x + l.base }
func (k square) at(x int64) int64 { return x*x + int64(k) }
func sample[C curve](c C, x int64) int64 {
	return c.at(x) + c.at(x+1)
}
func kernel(v, out []int64) {
	n := int64(len(v))
	rate := func(x int64) int64 { return x*11 + n }
	chain := []func(int64) int64{
		func(x int64) int64 { return x + n },
		func(x int64) int64 { return x * 2 },
		func(x int64) int64 { return x + 13 },
	}
	for i, x := range v {
		y := x
		for _, f := range chain {
			y = f(y)
		}
		curves := sample(line{3, 2}, x) + sample(square(5), x)
		out[i] = (y*weights[x%8] + curves + rate(x)) % 1009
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
