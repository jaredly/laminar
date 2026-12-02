package main

import "fmt"

type Tuple_Int_Bool struct {
	item0 int64
	item1 bool
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_int(x int64) int64 {
	return x
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_bool(x bool) bool {
	return x
}

func entry() Tuple_Int_Bool {
	v4 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_int(int64(42))
	v9 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_bool(true)
	return Tuple_Int_Bool{item0: v4, item1: v9}
}

func printInt(x int64) {
	fmt.Print(x)
}

func main() {
	result0 := entry()
	fmt.Print("[")
	printInt(result0.item0)
	fmt.Print(",")
	if result0.item1 { fmt.Print("true") } else { fmt.Print("false") }
	fmt.Print("]")
	fmt.Println()
}
