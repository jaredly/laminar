package main

import "fmt"

type Lens_int64 struct {
	read *int64
	restore Func_int64_to_Unit_3a1e92479c
	context any
}

type Unit struct{}

type Func_int64_to_Unit_3a1e92479c func(environment any, arg0 int64) Unit

type Backing_int64_fd2aeff465 struct {
	read0 int64
}

func inc(x Lens_int64) Unit {
	x_2 := *x.read
	*x.read = x_2 + int64(1)
	return Unit{}
}

func entry() int64 {
	var back0 Backing_int64_fd2aeff465
	back0.read0 = int64(3)
	inc(Lens_int64{read: &back0.read0})
	return back0.read0
}

func printInt(x int64) {
	fmt.Print(x)
}

func main() {
	result0 := entry()
	printInt(result0)
	fmt.Println()
}
