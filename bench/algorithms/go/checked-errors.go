package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
)

type rejected struct{ value int64 }

func (rejected) Error() string { return "rejected" }

var missing = errors.New("missing")

//go:noinline
func check(x int64) (int64, error) {
	if x%5 == 0 {
		return 0, rejected{x}
	}
	if x%7 == 0 {
		return 0, missing
	}
	return x * 2, nil
}

//go:noinline
func recoverMissing(x int64) (int64, error) {
	value, err := check(x)
	if err == missing {
		return 7, nil
	}
	return value, err
}

//go:noinline
func nested(x int64) (int64, error) {
	value, err := recoverMissing(x)
	if err != nil {
		return 0, err
	}
	return value + 1, nil
}
func kernel(v, out []int64) {
	for i, x := range v {
		value, err := nested(x)
		if e, ok := err.(rejected); ok {
			value = e.value + 3
		}
		out[i] = value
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
