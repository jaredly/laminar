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

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F2_u2d_little_u2d_lens_u25_2Elm_u40_inc(x Lens_int64) Unit {
	x_2 := *x.read
	*x.read = x_2 + int64(1)
	return Unit{}
}

func entry() int64 {
	var back0 Backing_int64_fd2aeff465
	back0.read0 = int64(3)
	_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F2_u2d_little_u2d_lens_u25_2Elm_u40_inc(Lens_int64{read: &back0.read0})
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
