package main

import "fmt"

type Tuple_Int_String struct {
	item0 int64
	item1 string
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Frecords_u25_2Elm_u40_main() Tuple_Int_String {
	return Tuple_Int_String{item0: int64(5), item1: "Yes"}
}

func entry() Tuple_Int_String {
	return _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Frecords_u25_2Elm_u40_main()
}

func printInt(x int64) {
	fmt.Print(x)
}

func printString(s string) {
	out := []byte{'"'}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '"' || c == '\\' {
			out = append(out, '\\', c)
		} else if c < 32 {
			out = append(out, fmt.Sprintf("\\u%04x", c)...)
		} else {
			out = append(out, c)
		}
	}
	out = append(out, '"')
	fmt.Print(string(out))
}

func main() {
	result0 := entry()
	fmt.Print("[")
	printInt(result0.item0)
	fmt.Print(",")
	printString(result0.item1)
	fmt.Print("]")
	fmt.Println()
}
