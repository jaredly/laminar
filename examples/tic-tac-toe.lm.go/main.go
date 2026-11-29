package main

import (
	"bufio"
	"fmt"
	"math"
	"os"
)

type Unit struct{}

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0 uint32 = 0

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1 uint32 = 1

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2 uint32 = 2

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3 uint32 = 3

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4 uint32 = 4

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5 uint32 = 5

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6 uint32 = 6

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7 uint32 = 7

const Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8 uint32 = 8

type Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 struct {
	tag uint32
	v0 Unit
	v1 Unit
	v2 Unit
	v3 Unit
	v4 Unit
	v5 Unit
	v6 Unit
	v7 Unit
	v8 Unit
}

const Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some uint32 = 0

const Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None uint32 = 1

type Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 struct {
	tag uint32
	v0 Union_C0_C1_C2_C3_C4_C5_C6_C7_C8
	v1 Unit
}

const Union_Empty_O_X_Empty uint32 = 0

const Union_Empty_O_X_O uint32 = 1

const Union_Empty_O_X_X uint32 = 2

type Union_Empty_O_X struct {
	tag uint32
	v0 Unit
	v1 Unit
	v2 Unit
}

const Union_Draw_Won_Union_Empty_O_X_Draw uint32 = 0

const Union_Draw_Won_Union_Empty_O_X_Won uint32 = 1

type Union_Draw_Won_Union_Empty_O_X struct {
	tag uint32
	v0 Unit
	v1 Union_Empty_O_X
}

type Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df struct {
	item0 Union_C0_C1_C2_C3_C4_C5_C6_C7_C8
	item1 Union_C0_C1_C2_C3_C4_C5_C6_C7_C8
	item2 Union_C0_C1_C2_C3_C4_C5_C6_C7_C8
}

type Vector_Union_Empty_O_X []Union_Empty_O_X

const List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_nil uint32 = 0

const List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons uint32 = 1

type List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead struct {
	tag uint32
	v0 Unit
	v1 *Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429
}

type Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429 struct {
	item0 Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df
	item1 List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead
}

type Lens_Vector_Union_Empty_O_X struct {
	read *Vector_Union_Empty_O_X
	restore Func_Vector_Union_Empty_O_X_to_Unit_73250dc71f
	context any
}

type Func_Vector_Union_Empty_O_X_to_Unit_73250dc71f func(environment any, arg0 Vector_Union_Empty_O_X) Unit

type Backing_Vector_Union_Empty_O_X_373a04a4d1 struct {
	read0 Vector_Union_Empty_O_X
}

var stdin *bufio.Reader

func render(board Lens_Vector_Union_Empty_O_X) Unit {
	v3 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
	v4 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, v1: Unit{}}
	v5 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
	v8 := row(v3, v4, v5, board)
	hostPrint_Unit(v8)
	v17 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, v3: Unit{}}
	v18 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
	v19 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, v5: Unit{}}
	v22 := row(v17, v18, v19, board)
	hostPrint_Unit(v22)
	v31 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
	v32 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, v7: Unit{}}
	v33 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
	v36 := row(v31, v32, v33, board)
	hostPrint_Unit(v36)
	return Unit{}
}

func winner(board Lens_Vector_Union_Empty_O_X) Union_Empty_O_X {
	v2 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
	v3 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, v1: Unit{}}
	v4 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
	v6 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, v3: Unit{}}
	v7 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
	v8 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, v5: Unit{}}
	v10 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
	v11 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, v7: Unit{}}
	v12 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
	v14 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
	v15 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, v3: Unit{}}
	v16 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
	v18 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, v1: Unit{}}
	v19 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
	v20 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, v7: Unit{}}
	v22 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
	v23 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, v5: Unit{}}
	v24 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
	v26 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
	v27 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
	v28 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
	v30 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
	v31 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
	v32 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
	v34 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_nil, v0: Unit{}}
	v46 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v46 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v30, item1: v31, item2: v32}, item1: v34}
	v35 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v46}
	v47 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v47 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v26, item1: v27, item2: v28}, item1: v35}
	v36 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v47}
	v48 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v48 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v22, item1: v23, item2: v24}, item1: v36}
	v37 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v48}
	v49 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v49 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v18, item1: v19, item2: v20}, item1: v37}
	v38 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v49}
	v50 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v50 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v14, item1: v15, item2: v16}, item1: v38}
	v39 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v50}
	v51 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v51 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v10, item1: v11, item2: v12}, item1: v39}
	v40 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v51}
	v52 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v52 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v6, item1: v7, item2: v8}, item1: v40}
	v41 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v52}
	v53 := new(Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429)
	*v53 = Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_9afc0b6429{item0: Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_80842269df{item0: v2, item1: v3, item2: v4}, item1: v41}
	v42 := List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead{tag: List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons, v1: v53}
	return winnerIn(v42, board)
}

func parseSquare(input string) Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 {
	var v5 Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8
	switch input {
	case "1":
		v6 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v6}
	case "2":
		v8 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, v1: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v8}
	case "3":
		v10 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v10}
	case "4":
		v12 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, v3: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v12}
	case "5":
		v14 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v14}
	case "6":
		v16 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, v5: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v16}
	case "7":
		v18 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v18}
	case "8":
		v20 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, v7: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v20}
	case "9":
		v22 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v22}
	default:
		v5 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None, v1: Unit{}}
	}
	return v5
}

func cellAt(sq Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, board Lens_Vector_Union_Empty_O_X) Union_Empty_O_X {
	v8 := slot(sq)
	v13 := vector_at_Vector_Union_Empty_O_X(*board.read, v8)
	return *v13
}

func game() Union_Draw_Won_Union_Empty_O_X {
	v2 := Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	board := vector_array_Vector_Union_Empty_O_X(int64(9), v2)
	v9 := Union_Empty_O_X{tag: Union_Empty_O_X_X, v2: Unit{}}
	var back0 Backing_Vector_Union_Empty_O_X_373a04a4d1
	back0.read0 = board
	result_2 := play(v9, int64(0), Lens_Vector_Union_Empty_O_X{read: &back0.read0})
	switch result_2.tag {
	case Union_Draw_Won_Union_Empty_O_X_Won:
		v22 := result_2.v1
		v30 := symbol(v22)
		hostPrint_Unit(v30 + " wins!")
	case Union_Draw_Won_Union_Empty_O_X_Draw:
		hostPrint_Unit("It's a draw.")
	}
	return result_2
}

func symbol(c Union_Empty_O_X) string {
	var v5 string
	switch c.tag {
	case Union_Empty_O_X_Empty:
		v5 = "."
	case Union_Empty_O_X_X:
		v5 = "X"
	case Union_Empty_O_X_O:
		v5 = "O"
	}
	return v5
}

func play(player Union_Empty_O_X, turns int64, board Lens_Vector_Union_Empty_O_X) Union_Draw_Won_Union_Empty_O_X {
	render(board)
	v11 := winner(board)
	var v14 Union_Draw_Won_Union_Empty_O_X
	switch v11.tag {
	case Union_Empty_O_X_Empty:
		var v27 Union_Draw_Won_Union_Empty_O_X
		if (turns == int64(9)) {
			v27 = Union_Draw_Won_Union_Empty_O_X{tag: Union_Draw_Won_Union_Empty_O_X_Draw, v0: Unit{}}
		} else {
			takeTurn(player, board)
			v48 := other(player)
			v27 = play(v48, turns + int64(1), board)
		}
		v14 = v27
	default:
		v14 = Union_Draw_Won_Union_Empty_O_X{tag: Union_Draw_Won_Union_Empty_O_X_Won, v1: v11}
	}
	return v14
}

func slot(sq Union_C0_C1_C2_C3_C4_C5_C6_C7_C8) int64 {
	var v5 int64
	switch sq.tag {
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0:
		v5 = int64(0)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1:
		v5 = int64(1)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2:
		v5 = int64(2)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3:
		v5 = int64(3)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4:
		v5 = int64(4)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5:
		v5 = int64(5)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6:
		v5 = int64(6)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7:
		v5 = int64(7)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8:
		v5 = int64(8)
	}
	return v5
}

func other(player Union_Empty_O_X) Union_Empty_O_X {
	var v5 Union_Empty_O_X
	switch player.tag {
	case Union_Empty_O_X_X:
		v5 = Union_Empty_O_X{tag: Union_Empty_O_X_O, v1: Unit{}}
	default:
		v5 = Union_Empty_O_X{tag: Union_Empty_O_X_X, v2: Unit{}}
	}
	return v5
}

func lineOwner(a Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, b Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, c Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, board Lens_Vector_Union_Empty_O_X) Union_Empty_O_X {
	first := cellAt(a, board)
	v15 := Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	var v20 bool
	if (!vector_equal_Union_Empty_O_X(first, v15)) {
		v34 := cellAt(b, board)
		v20 = vector_equal_Union_Empty_O_X(first, v34)
	} else {
		v20 = false
	}
	var v42 bool
	if v20 {
		v56 := cellAt(c, board)
		v42 = vector_equal_Union_Empty_O_X(first, v56)
	} else {
		v42 = false
	}
	var v64 Union_Empty_O_X
	if v42 {
		v64 = first
	} else {
		v64 = Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	}
	return v64
}

func row(a Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, b Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, c Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, board Lens_Vector_Union_Empty_O_X) string {
	v9 := cellAt(a, board)
	v12 := symbol(v9)
	v22 := cellAt(b, board)
	v25 := symbol(v22)
	v35 := cellAt(c, board)
	v38 := symbol(v35)
	return v12 + " " + v25 + " " + v38
}

func winnerIn(lines List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead, board Lens_Vector_Union_Empty_O_X) Union_Empty_O_X {
	var v5 Union_Empty_O_X
	switch lines.tag {
	case List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_nil:
		v5 = Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	case List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons:
		v8 := *lines.v1
		a := v8.item0.item0
		b := v8.item0.item1
		c := v8.item0.item2
		v25 := lineOwner(a, b, c, board)
		var v28 Union_Empty_O_X
		switch v25.tag {
		case Union_Empty_O_X_Empty:
			rest := v8.item1
			v28 = winnerIn(rest, board)
		default:
			v28 = v25
		}
		v5 = v28
	}
	return v5
}

func takeTurn(player Union_Empty_O_X, board Lens_Vector_Union_Empty_O_X) Unit {
	for {
		v7 := symbol(player)
		input := hostInput(v7 + ", pick a square (1-9): ")
		v20 := parseSquare(input)
		switch v20.tag {
		case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None:
			hostPrint_Unit("Please pick a number from 1 to 9.")
			continue
		case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some:
			v42 := v20.v0
			v52 := cellAt(v42, board)
			v53 := Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
			if (!vector_equal_Union_Empty_O_X(v52, v53)) {
				hostPrint_Unit("That square is taken.")
				continue
			} else {
				v85 := slot(v42)
				v90 := vector_at_Vector_Union_Empty_O_X(*board.read, v85)
				*v90 = player
			}
		}
		return Unit{}
	}
}

func entry() Union_Draw_Won_Union_Empty_O_X {
	return game()
}

func hostPrint_Unit(value string) Unit {
	fmt.Print(value + "\n")
	return Unit{}
}

func vector_at_Vector_Union_Empty_O_X(value Vector_Union_Empty_O_X, index int64) *Union_Empty_O_X {
	if index < 0 || index >= int64(len(value)) {
		panic("vector index out of bounds")
	}
	return &value[int(index)]
}

func vector_array_Vector_Union_Empty_O_X(length int64, init Union_Empty_O_X) Vector_Union_Empty_O_X {
	if length < 0 || length > math.MaxInt32 {
		panic("array length must be a non-negative integer")
	}
	out := make(Vector_Union_Empty_O_X, int(length))
	for i := range out {
		if i+1 == len(out) {
			out[i] = init
		} else {
			out[i] = init
		}
	}
	return out
}

func vector_equal_Union_Empty_O_X(left Union_Empty_O_X, right Union_Empty_O_X) bool {
	if left.tag != right.tag {
		return false
	}
	if left.tag == Union_Empty_O_X_Empty {
		return (left.v0 == right.v0)
	}
	if left.tag == Union_Empty_O_X_O {
		return (left.v1 == right.v1)
	}
	if left.tag == Union_Empty_O_X_X {
		return (left.v2 == right.v2)
	}
	return true
}

func hostInput(prompt string) string {
	fmt.Print(prompt)
	if stdin == nil {
		stdin = bufio.NewReader(os.Stdin)
	}
	line, _ := stdin.ReadString('\n')
	if len(line) > 0 && line[len(line)-1] == '\n' {
		line = line[:len(line)-1]
	}
	return line
}

func print_Union_Empty_O_X(value Union_Empty_O_X) {
	if value.tag == Union_Empty_O_X_Empty {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Empty\",\"items\":[")
		fmt.Print("]}")
	} else if value.tag == Union_Empty_O_X_O {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"O\",\"items\":[")
		fmt.Print("]}")
	} else if value.tag == Union_Empty_O_X_X {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"X\",\"items\":[")
		fmt.Print("]}")
	}
}

func print_Union_Draw_Won_Union_Empty_O_X(value Union_Draw_Won_Union_Empty_O_X) {
	if value.tag == Union_Draw_Won_Union_Empty_O_X_Draw {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Draw\",\"items\":[")
		fmt.Print("]}")
	} else if value.tag == Union_Draw_Won_Union_Empty_O_X_Won {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Won\",\"items\":[")
		print_Union_Empty_O_X(value.v1)
		fmt.Print("]}")
	}
}

func main() {
	result0 := entry()
	fmt.Print("\x1e")
	print_Union_Draw_Won_Union_Empty_O_X(result0)
	fmt.Println()
}
