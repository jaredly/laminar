package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
)

func kernel(v []int64) int64 {
	var text strings.Builder
	for _, x := range v {
		text.WriteString(strconv.FormatInt(x, 10))
		text.WriteByte(',')
	}
	var h int64
	for _, c := range text.String() {
		h = (h*131 + int64(c)) % 1000000007
	}
	return h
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
	var result, total int64
	for r := 0; r < b; r++ {
		result = kernel(v)
		total = (total + result) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]int64{result, total})
}
