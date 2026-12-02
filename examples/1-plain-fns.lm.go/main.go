package main

import "fmt"

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_add5(x int64) int64 {
	return x + int64(2) + int64(3)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_width() int64 {
	return int64(20)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(n int64) int64 {
	var v11 int64
	if n < int64(2) {
		v11 = int64(1)
	} else {
		v27 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(n - int64(1))
		v11 = v27 + n
	}
	return v11
}

func entry() Tuple_Int_Int {
	v3 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_width()
	v6 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_add5(v3)
	v11 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(int64(5))
	return Tuple_Int_Int{item0: v6, item1: v11}
}

func printInt(x int64) {
	fmt.Print(x)
}

func main() {
	result0 := entry()
	fmt.Print("[")
	printInt(result0.item0)
	fmt.Print(",")
	printInt(result0.item1)
	fmt.Print("]")
	fmt.Println()
}
