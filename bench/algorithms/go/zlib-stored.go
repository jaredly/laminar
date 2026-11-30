package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

func adler(v []int64) int64 {
	a, b := int64(1), int64(0)
	for _, x := range v {
		a = (a + x) % 65521
		b = (b + a) % 65521
	}
	return b*65536 + a
}
func encode(v []int64) []int64 {
	n := len(v)
	s := make([]int64, n+11)
	s[0] = 120
	s[1] = 1
	s[2] = 1
	s[3] = int64(n) % 256
	s[4] = int64(n) / 256
	s[5] = (65535 - int64(n)) % 256
	s[6] = (65535 - int64(n)) / 256
	copy(s[7:], v)
	d := adler(v)
	s[n+7] = d / 16777216
	s[n+8] = d / 65536 % 256
	s[n+9] = d / 256 % 256
	s[n+10] = d % 256
	return s
}
func decode(s []int64) ([]int64, bool) {
	if len(s) < 11 {
		return nil, false
	}
	for _, x := range s {
		if x < 0 || x > 255 {
			return nil, false
		}
	}
	n := int(s[3] + s[4]*256)
	complement := s[5] + s[6]*256
	if s[0] != 120 || s[1] != 1 || s[2] != 1 || int64(n)+complement != 65535 || n+11 != len(s) {
		return nil, false
	}
	v := make([]int64, n)
	copy(v, s[7:7+n])
	d := s[n+7]*16777216 + s[n+8]*65536 + s[n+9]*256 + s[n+10]
	return v, adler(v) == d
}
func main() {
	in := bufio.NewReader(os.Stdin)
	var n, b int
	if _, e := fmt.Fscan(in, &n, &b); e != nil || n < 0 || n > 65535 || b < 1 {
		os.Exit(2)
	}
	v := make([]int64, n)
	for i := range v {
		if _, e := fmt.Fscan(in, &v[i]); e != nil || v[i] < 0 || v[i] > 255 {
			os.Exit(2)
		}
	}
	var s []int64
	var total int64
	for r := 0; r < b; r++ {
		s = encode(v)
		decoded, ok := decode(s)
		if !ok {
			panic("decode")
		}
		for i, x := range v {
			if decoded[i] != x {
				panic("roundtrip")
			}
		}
		var d int64
		for _, x := range s {
			d = (d*131 + x + 3) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	json.NewEncoder(os.Stdout).Encode([2]any{s, total})
}
