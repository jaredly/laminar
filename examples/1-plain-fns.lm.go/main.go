package main

import "fmt"

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

func width() int64 {
	return int64(20)
}

func fib(n int64) int64 {
	var v5 int64
	if n < int64(2) {
		v5 = int64(1)
	} else {
		v14 := fib(n - int64(1))
		v5 = v14 + n
	}
	return v5
}

func add5(x int64) int64 {
	return x + int64(2) + int64(3)
}

func entry() Tuple_Int_Int {
	v3 := width()
	v6 := add5(v3)
	v11 := fib(int64(5))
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
