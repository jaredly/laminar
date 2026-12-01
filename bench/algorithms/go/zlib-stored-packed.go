package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

func adler(v []uint8) int64 {
	a, b := int64(1), int64(0)
	for _, x := range v {
		a = (a + int64(x)) % 65521
		b = (b + a) % 65521
	}
	return b*65536 + a
}
func encode(v []uint8) []uint8 {
	n := len(v)
	s := make([]uint8, n+11)
	s[0] = 120
	s[1] = 1
	s[2] = 1
	s[3] = uint8(int64(n) % 256)
	s[4] = uint8(int64(n) / 256)
	s[5] = uint8((65535 - int64(n)) % 256)
	s[6] = uint8((65535 - int64(n)) / 256)
	copy(s[7:], v)
	d := adler(v)
	s[n+7] = uint8(d / 16777216)
	s[n+8] = uint8(d / 65536 % 256)
	s[n+9] = uint8(d / 256 % 256)
	s[n+10] = uint8(d % 256)
	return s
}
func decode(s []uint8) ([]uint8, bool) {
	if len(s) < 11 {
		return nil, false
	}
	n := int(int64(s[3]) + int64(s[4])*256)
	complement := int64(s[5]) + int64(s[6])*256
	if s[0] != 120 || s[1] != 1 || s[2] != 1 || int64(n)+complement != 65535 || n+11 != len(s) {
		return nil, false
	}
	v := make([]uint8, n)
	copy(v, s[7:7+n])
	d := int64(s[n+7])*16777216 + int64(s[n+8])*65536 + int64(s[n+9])*256 + int64(s[n+10])
	return v, adler(v) == d
}
func main() {
	in := bufio.NewReader(os.Stdin)
	var n, b int
	if _, e := fmt.Fscan(in, &n, &b); e != nil || n < 0 || n > 65535 || b < 1 {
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
	var s []uint8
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
			d = (d*131 + int64(x) + 3) % 1000000007
		}
		total = (total + d) % 1000000007
	}
	out := make([]int64, len(s))
	for i, x := range s {
		out[i] = int64(x)
	}
	json.NewEncoder(os.Stdout).Encode([2]any{out, total})
}
