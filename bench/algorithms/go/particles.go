package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"os"
)

type particle struct{ x, y, vx, vy float64 }

func advance(p particle) particle {
	if x := p.x + p.vx*0.25; x < 0 || x > 1000 {
		p.vx = -p.vx
	} else {
		p.x = x
	}
	if y := p.y + p.vy*0.25; y < 0 || y > 1000 {
		p.vy = -p.vy
	} else {
		p.y = y
	}
	return p
}
func kernel(v, out []int64) {
	for i, value := range v {
		x := float64(value)
		p := particle{x, x * 0.5, float64(value%7 - 3), float64(value%5 - 2)}
		for step := 0; step < 16; step++ {
			p = advance(p)
		}
		out[i] = int64(math.Floor(p.x + p.y))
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
