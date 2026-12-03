package main

import "fmt"

type Unit struct{}

const List_Int_nil uint32 = 0

const List_Int_cons uint32 = 1

type List_Int struct {
	tag uint32
	v0 Unit
	v1 *Tuple_Int_List_Int
}

type Tuple_Int_List_Int struct {
	item0 int64
	item1 List_Int
}

func entry() List_Int {
	v10 := List_Int{tag: List_Int_nil, v0: Unit{}}
	v31 := new(Tuple_Int_List_Int)
	*v31 = Tuple_Int_List_Int{item0: int64(1), item1: v10}
	v12 := List_Int{tag: List_Int_cons, v1: v31}
	v32 := new(Tuple_Int_List_Int)
	*v32 = Tuple_Int_List_Int{item0: int64(2), item1: v12}
	v14 := List_Int{tag: List_Int_cons, v1: v32}
	v33 := new(Tuple_Int_List_Int)
	*v33 = Tuple_Int_List_Int{item0: int64(3), item1: v14}
	v16 := List_Int{tag: List_Int_cons, v1: v33}
	v34 := new(Tuple_Int_List_Int)
	*v34 = Tuple_Int_List_Int{item0: int64(4), item1: v16}
	v18 := List_Int{tag: List_Int_cons, v1: v34}
	v35 := new(Tuple_Int_List_Int)
	*v35 = Tuple_Int_List_Int{item0: int64(5), item1: v18}
	v20 := List_Int{tag: List_Int_cons, v1: v35}
	v36 := new(Tuple_Int_List_Int)
	*v36 = Tuple_Int_List_Int{item0: int64(6), item1: v20}
	v22 := List_Int{tag: List_Int_cons, v1: v36}
	v37 := new(Tuple_Int_List_Int)
	*v37 = Tuple_Int_List_Int{item0: int64(7), item1: v22}
	v24 := List_Int{tag: List_Int_cons, v1: v37}
	v38 := new(Tuple_Int_List_Int)
	*v38 = Tuple_Int_List_Int{item0: int64(8), item1: v24}
	v26 := List_Int{tag: List_Int_cons, v1: v38}
	v39 := new(Tuple_Int_List_Int)
	*v39 = Tuple_Int_List_Int{item0: int64(9), item1: v26}
	v28 := List_Int{tag: List_Int_cons, v1: v39}
	v40 := new(Tuple_Int_List_Int)
	*v40 = Tuple_Int_List_Int{item0: int64(10), item1: v28}
	return List_Int{tag: List_Int_cons, v1: v40}
}

func printInt(x int64) {
	fmt.Print(x)
}

func print_List_Int(value List_Int) {
	first := true
	fmt.Print("[")
	for value.tag == List_Int_cons {
		if !first {
			fmt.Print(",")
		}
		first = false
		printInt((*value.v1).item0)
		value = (*value.v1).item1
	}
	fmt.Print("]")
}

func main() {
	result0 := entry()
	print_List_Int(result0)
	fmt.Println()
}
