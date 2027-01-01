package main

import "fmt"

type Tuple_Int_Bool struct {
	item0 int64
	item1 bool
}

func identity_bool(x bool) bool {
	return x
}

func identity_int(x int64) int64 {
	return x
}

func entry() Tuple_Int_Bool {
	v4 := identity_int(int64(42))
	v9 := identity_bool(true)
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
