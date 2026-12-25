package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

func kernel(v, out []int64) {
	grid := make([][]int64, len(v)+1)
	for i := range grid {
		grid[i] = make([]int64, 17)
	}
	for i, x := range v {
		for j := 0; j < 16; j++ {
			best := max(grid[i][j+1], grid[i+1][j])
			if x%4 == int64((j*7+j/3)%4) {
				best = grid[i][j] + 1
			}
			grid[i+1][j+1] = best
		}
		out[i] = grid[i+1][16]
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
