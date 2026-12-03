package main

import (
	"bufio"
	"fmt"
	"io"
	"math"
	"os"
	"unsafe"
)

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

type Tuple_String_String_String struct {
	item0 string
	item1 string
	item2 string
}

const Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IndexOutOfBounds uint32 = 0

const Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_InvalidArrayLength uint32 = 1

const Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IoError uint32 = 2

const Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_ResourceLimit uint32 = 3

type Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528 struct {
	tag uint32
	v0 Tuple_Int_Int
	v1 int64
	v2 Tuple_String_String_String
	v3 string
}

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

const Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength uint32 = 0

const Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit uint32 = 1

type Union_InvalidArrayLength_ResourceLimit_Int_String struct {
	tag uint32
	v0 int64
	v1 string
}

const Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds uint32 = 0

const Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError uint32 = 1

type Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_Int_Int
	v1 Tuple_String_String_String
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

const Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8_Completed uint32 = 0

const Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8_Failed uint32 = 1

type Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8 struct {
	tag uint32
	v0 Union_Draw_Won_Union_Empty_O_X
	v1 Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528
}

type Lens_Vector_Union_Empty_O_X struct {
	read *Vector_Union_Empty_O_X
	restore Func_Vector_Union_Empty_O_X_to_Unit_73250dc71f
	context any
}

type Lens_Union_Empty_O_X struct {
	read *Union_Empty_O_X
	restore Func_Union_Empty_O_X_to_Unit_9104ae46f7
	context any
}

const Union_IoError_Tuple_String_String_String_IoError uint32 = 0

type Union_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_String_String_String
}

const Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds uint32 = 0

type Union_IndexOutOfBounds_Tuple_Int_Int struct {
	tag uint32
	v0 Tuple_Int_Int
}

type Func_Vector_Union_Empty_O_X_to_Unit_73250dc71f func(environment any, arg0 Vector_Union_Empty_O_X) Unit

type Func_Union_Empty_O_X_to_Unit_9104ae46f7 func(environment any, arg0 Union_Empty_O_X) Unit

var checkedStdin *bufio.Reader

type Backing_Union_Empty_O_X_48f7e2d8a1 struct {
	read0 Union_Empty_O_X
}

type Backing_Vector_Union_Empty_O_X_373a04a4d1 struct {
	read0 Vector_Union_Empty_O_X
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_winnerIn(lines List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead, board Lens_Vector_Union_Empty_O_X) (Union_Empty_O_X, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	var v1 Union_Empty_O_X
	switch lines.tag {
	case List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_nil:
		v1 = Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	case List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_9ced49cead_cons:
		v4 := *lines.v1
		a := v4.item0.item0
		b := v4.item0.item1
		c := v4.item0.item2
		raised0_value, raised0_error, raised0_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_lineOwner(a, b, c, board)
		_, _ = raised0_value, raised0_error
		if raised0_failed {
			return Union_Empty_O_X{}, raised0_error, true
		}
		v9 := raised0_value
		var v12 Union_Empty_O_X
		switch v9.tag {
		case Union_Empty_O_X_Empty:
			rest := v4.item1
			raised1_value, raised1_error, raised1_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_winnerIn(rest, board)
			_, _ = raised1_value, raised1_error
			if raised1_failed {
				return Union_Empty_O_X{}, raised1_error, true
			}
			v12 = raised1_value
		default:
			v12 = v9
		}
		v1 = v12
	}
	return v1, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_takeTurn(player Lens_Union_Empty_O_X, board Lens_Vector_Union_Empty_O_X) (Unit, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String, bool) {
	for {
		player_2 := *player.read
		v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_symbol(player_2)
		raised2_value, raised2_error, raised2_failed := native1(nil, v7 + ", pick a square (1-9): ")
		_, _ = raised2_value, raised2_error
		if raised2_failed {
			return Unit{}, convertError0(raised2_error), true
		}
		input := raised2_value
		v16 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_parseSquare(input)
		switch v16.tag {
		case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None:
			raised3_value, raised3_error, raised3_failed := native3(nil, "Please pick a number from 1 to 9.")
			_, _ = raised3_value, raised3_error
			if raised3_failed {
				return Unit{}, convertError0(raised3_error), true
			}
			continue
		case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some:
			v36 := v16.v0
			raised5_value, raised5_error, raised5_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(v36, board)
			_, _ = raised5_value, raised5_error
			if raised5_failed {
				return Unit{}, convertError1(raised5_error), true
			}
			v46 := raised5_value
			v47 := Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
			if (!vector_equal_Union_Empty_O_X(v46, v47)) {
				raised6_value, raised6_error, raised6_failed := native3(nil, "That square is taken.")
				_, _ = raised6_value, raised6_error
				if raised6_failed {
					return Unit{}, convertError0(raised6_error), true
				}
				continue
			} else {
				v73 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_slot(v36)
				raised8_value, raised8_error, raised8_failed := native2(nil, v73, Lens_Vector_Union_Empty_O_X{read: board.read})
				_, _ = raised8_value, raised8_error
				if raised8_failed {
					return Unit{}, convertError1(raised8_error), true
				}
				v77 := raised8_value
				player_3 := *player.read
				if v77.restore != nil {
					v77.restore(v77.context, player_3)
				} else {
					*v77.read = player_3
				}
			}
		}
		return Unit{}, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_play(player Union_Empty_O_X, turns int64, board Lens_Vector_Union_Empty_O_X) (Union_Draw_Won_Union_Empty_O_X, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String, bool) {
	raised9_value, raised9_error, raised9_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_render(board)
	_, _ = raised9_value, raised9_error
	if raised9_failed {
		return Union_Draw_Won_Union_Empty_O_X{}, raised9_error, true
	}
	raised10_value, raised10_error, raised10_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_winner(board)
	_, _ = raised10_value, raised10_error
	if raised10_failed {
		return Union_Draw_Won_Union_Empty_O_X{}, convertError1(raised10_error), true
	}
	v11 := raised10_value
	var v14 Union_Draw_Won_Union_Empty_O_X
	switch v11.tag {
	case Union_Empty_O_X_Empty:
		var v21 Union_Draw_Won_Union_Empty_O_X
		if (turns == int64(9)) {
			v21 = Union_Draw_Won_Union_Empty_O_X{tag: Union_Draw_Won_Union_Empty_O_X_Draw, v0: Unit{}}
		} else {
			var back1 Backing_Union_Empty_O_X_48f7e2d8a1
			back1.read0 = player
			raised11_value, raised11_error, raised11_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_takeTurn(Lens_Union_Empty_O_X{read: &back1.read0}, board)
			_, _ = raised11_value, raised11_error
			if raised11_failed {
				return Union_Draw_Won_Union_Empty_O_X{}, raised11_error, true
			}
			player_2 := back1.read0
			v36 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_other(player_2)
			raised12_value, raised12_error, raised12_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_play(v36, turns + int64(1), board)
			_, _ = raised12_value, raised12_error
			if raised12_failed {
				return Union_Draw_Won_Union_Empty_O_X{}, raised12_error, true
			}
			v21 = raised12_value
		}
		v14 = v21
	default:
		v14 = Union_Draw_Won_Union_Empty_O_X{tag: Union_Draw_Won_Union_Empty_O_X_Won, v1: v11}
	}
	return v14, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_other(player Union_Empty_O_X) Union_Empty_O_X {
	var v1 Union_Empty_O_X
	switch player.tag {
	case Union_Empty_O_X_X:
		v1 = Union_Empty_O_X{tag: Union_Empty_O_X_O, v1: Unit{}}
	default:
		v1 = Union_Empty_O_X{tag: Union_Empty_O_X_X, v2: Unit{}}
	}
	return v1
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(sq Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, board Lens_Vector_Union_Empty_O_X) (Union_Empty_O_X, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	v4 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_slot(sq)
	raised13_value, raised13_error, raised13_failed := native2(nil, v4, Lens_Vector_Union_Empty_O_X{read: board.read})
	_, _ = raised13_value, raised13_error
	if raised13_failed {
		return Union_Empty_O_X{}, raised13_error, true
	}
	v8 := raised13_value
	v12 := *v8.read
	v13 := *v8.read
	if v8.restore != nil {
		v8.restore(v8.context, v13)
	} else {
	}
	return v12, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_render(board Lens_Vector_Union_Empty_O_X) (Unit, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String, bool) {
	v3 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
	v4 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, v1: Unit{}}
	v5 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
	raised14_value, raised14_error, raised14_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_row(v3, v4, v5, board)
	_, _ = raised14_value, raised14_error
	if raised14_failed {
		return Unit{}, convertError1(raised14_error), true
	}
	v8 := raised14_value
	raised15_value, raised15_error, raised15_failed := native3(nil, v8)
	_, _ = raised15_value, raised15_error
	if raised15_failed {
		return Unit{}, convertError0(raised15_error), true
	}
	v17 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, v3: Unit{}}
	v18 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
	v19 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, v5: Unit{}}
	raised16_value, raised16_error, raised16_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_row(v17, v18, v19, board)
	_, _ = raised16_value, raised16_error
	if raised16_failed {
		return Unit{}, convertError1(raised16_error), true
	}
	v22 := raised16_value
	raised17_value, raised17_error, raised17_failed := native3(nil, v22)
	_, _ = raised17_value, raised17_error
	if raised17_failed {
		return Unit{}, convertError0(raised17_error), true
	}
	v31 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
	v32 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, v7: Unit{}}
	v33 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
	raised18_value, raised18_error, raised18_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_row(v31, v32, v33, board)
	_, _ = raised18_value, raised18_error
	if raised18_failed {
		return Unit{}, convertError1(raised18_error), true
	}
	v36 := raised18_value
	raised19_value, raised19_error, raised19_failed := native3(nil, v36)
	_, _ = raised19_value, raised19_error
	if raised19_failed {
		return Unit{}, convertError0(raised19_error), true
	}
	return Unit{}, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_game() (Union_Draw_Won_Union_Empty_O_X, Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528, bool) {
	v2 := Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	raised20_value, raised20_error, raised20_failed := native0(nil, int64(9), v2)
	_, _ = raised20_value, raised20_error
	if raised20_failed {
		return Union_Draw_Won_Union_Empty_O_X{}, convertError2(raised20_error), true
	}
	board := raised20_value
	v9 := Union_Empty_O_X{tag: Union_Empty_O_X_X, v2: Unit{}}
	var back3 Backing_Vector_Union_Empty_O_X_373a04a4d1
	back3.read0 = board
	raised21_value, raised21_error, raised21_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_play(v9, int64(0), Lens_Vector_Union_Empty_O_X{read: &back3.read0})
	_, _ = raised21_value, raised21_error
	if raised21_failed {
		return Union_Draw_Won_Union_Empty_O_X{}, convertError3(raised21_error), true
	}
	result_2 := raised21_value
	switch result_2.tag {
	case Union_Draw_Won_Union_Empty_O_X_Won:
		v22 := result_2.v1
		v26 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_symbol(v22)
		raised22_value, raised22_error, raised22_failed := native3(nil, v26 + " wins!")
		_, _ = raised22_value, raised22_error
		if raised22_failed {
			return Union_Draw_Won_Union_Empty_O_X{}, convertError4(raised22_error), true
		}
	case Union_Draw_Won_Union_Empty_O_X_Draw:
		raised23_value, raised23_error, raised23_failed := native3(nil, "It's a draw.")
		_, _ = raised23_value, raised23_error
		if raised23_failed {
			return Union_Draw_Won_Union_Empty_O_X{}, convertError4(raised23_error), true
		}
	}
	return result_2, Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_parseSquare(input string) Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 {
	var v1 Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8
	switch input {
	case "1":
		v2 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, v0: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v2}
	case "2":
		v4 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, v1: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v4}
	case "3":
		v6 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, v2: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v6}
	case "4":
		v8 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, v3: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v8}
	case "5":
		v10 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, v4: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v10}
	case "6":
		v12 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, v5: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v12}
	case "7":
		v14 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, v6: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v14}
	case "8":
		v16 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, v7: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v16}
	case "9":
		v18 := Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, v8: Unit{}}
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, v0: v18}
	default:
		v1 = Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8{tag: Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None, v1: Unit{}}
	}
	return v1
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_symbol(c Union_Empty_O_X) string {
	var v1 string
	switch c.tag {
	case Union_Empty_O_X_Empty:
		v1 = "."
	case Union_Empty_O_X_X:
		v1 = "X"
	case Union_Empty_O_X_O:
		v1 = "O"
	}
	return v1
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_slot(sq Union_C0_C1_C2_C3_C4_C5_C6_C7_C8) int64 {
	var v1 int64
	switch sq.tag {
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0:
		v1 = int64(0)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1:
		v1 = int64(1)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2:
		v1 = int64(2)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3:
		v1 = int64(3)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4:
		v1 = int64(4)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5:
		v1 = int64(5)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6:
		v1 = int64(6)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7:
		v1 = int64(7)
	case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8:
		v1 = int64(8)
	}
	return v1
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_row(a Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, b Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, c Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, board Lens_Vector_Union_Empty_O_X) (string, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	raised24_value, raised24_error, raised24_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(a, board)
	_, _ = raised24_value, raised24_error
	if raised24_failed {
		return "", raised24_error, true
	}
	v5 := raised24_value
	v8 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_symbol(v5)
	raised25_value, raised25_error, raised25_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(b, board)
	_, _ = raised25_value, raised25_error
	if raised25_failed {
		return "", raised25_error, true
	}
	v14 := raised25_value
	v17 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_symbol(v14)
	raised26_value, raised26_error, raised26_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(c, board)
	_, _ = raised26_value, raised26_error
	if raised26_failed {
		return "", raised26_error, true
	}
	v23 := raised26_value
	v26 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_symbol(v23)
	return v8 + " " + v17 + " " + v26, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_lineOwner(a Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, b Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, c Union_C0_C1_C2_C3_C4_C5_C6_C7_C8, board Lens_Vector_Union_Empty_O_X) (Union_Empty_O_X, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	raised27_value, raised27_error, raised27_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(a, board)
	_, _ = raised27_value, raised27_error
	if raised27_failed {
		return Union_Empty_O_X{}, raised27_error, true
	}
	first := raised27_value
	v10 := Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	var v14 bool
	if (!vector_equal_Union_Empty_O_X(first, v10)) {
		raised28_value, raised28_error, raised28_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(b, board)
		_, _ = raised28_value, raised28_error
		if raised28_failed {
			return Union_Empty_O_X{}, raised28_error, true
		}
		v24 := raised28_value
		v14 = vector_equal_Union_Empty_O_X(first, v24)
	} else {
		v14 = false
	}
	var v32 bool
	if v14 {
		raised29_value, raised29_error, raised29_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_cellAt(c, board)
		_, _ = raised29_value, raised29_error
		if raised29_failed {
			return Union_Empty_O_X{}, raised29_error, true
		}
		v42 := raised29_value
		v32 = vector_equal_Union_Empty_O_X(first, v42)
	} else {
		v32 = false
	}
	var v50 Union_Empty_O_X
	if v32 {
		v50 = first
	} else {
		v50 = Union_Empty_O_X{tag: Union_Empty_O_X_Empty, v0: Unit{}}
	}
	return v50, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_winner(board Lens_Vector_Union_Empty_O_X) (Union_Empty_O_X, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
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
	raised30_value, raised30_error, raised30_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_winnerIn(v42, board)
	_, _ = raised30_value, raised30_error
	if raised30_failed {
		return Union_Empty_O_X{}, raised30_error, true
	}
	v45 := raised30_value
	return v45, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func entry() Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8 {
	v1 := Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{}
	v2 := false
	_ = v1
	var v12 Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8
	caught31: for {
		raised32_value, raised32_error, raised32_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u2d_pure_u25_2Elm_u40_game()
		_, _ = raised32_value, raised32_error
		if raised32_failed {
			v1 = raised32_error
			v2 = true
			break caught31
		}
		v5 := raised32_value
		v12 = Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8{tag: Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8_Completed, v0: v5}
		break caught31
	}
	if v2 {
		var v10 Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8
		error := v1
		v10 = Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8{tag: Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8_Failed, v1: error}
		v12 = v10
	}
	return v12
}

func printInt(x int64) {
	fmt.Print(x)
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

func native0(environment any, arg0 int64, arg1 Union_Empty_O_X) (Vector_Union_Empty_O_X, Union_InvalidArrayLength_ResourceLimit_Int_String, bool) {
	if arg0 < 0 {
		return Vector_Union_Empty_O_X{}, Union_InvalidArrayLength_ResourceLimit_Int_String{tag: Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength, v0: arg0}, true
	}
	elementBytes := uint64(unsafe.Sizeof(arg1))
	if elementBytes == 0 {
		elementBytes = 1
	}
	if arg0 > 2147483647 || uint64(arg0) > 2147483647 / elementBytes {
		return Vector_Union_Empty_O_X{}, Union_InvalidArrayLength_ResourceLimit_Int_String{tag: Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit, v1: "array exceeds the supported collection size"}, true
	}
	return vector_array_Vector_Union_Empty_O_X(arg0, arg1), Union_InvalidArrayLength_ResourceLimit_Int_String{}, false
}

func native1(environment any, arg0 string) (string, Union_IoError_Tuple_String_String_String, bool) {
	outputText := arg0
	written, err := io.WriteString(os.Stdout, outputText)
	if err == nil && written != len(outputText) {
		err = io.ErrShortWrite
	}
	if err != nil {
		return "", Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "getInput", item2: "stdout"}}, true
	}
	if checkedStdin == nil {
		checkedStdin = bufio.NewReader(os.Stdin)
	}
	line, err := checkedStdin.ReadString('\n')
	if err != nil && err != io.EOF {
		return "", Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "getInput", item2: "stdin"}}, true
	}
	if len(line) > 0 && line[len(line)-1] == '\n' {
		line = line[:len(line)-1]
	}
	return line, Union_IoError_Tuple_String_String_String{}, false
}

func native2(environment any, arg0 int64, arg1 Lens_Vector_Union_Empty_O_X) (Lens_Union_Empty_O_X, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	if arg0 < 0 || arg0 >= int64(len(*arg1.read)) {
		return Lens_Union_Empty_O_X{}, Union_IndexOutOfBounds_Tuple_Int_Int{tag: Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, v0: Tuple_Int_Int{item0: arg0, item1: int64(len(*arg1.read))}}, true
	}
	at := &(*arg1.read)[arg0]
	return Lens_Union_Empty_O_X{read: at}, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func native3(environment any, arg0 string) (Unit, Union_IoError_Tuple_String_String_String, bool) {
	outputText := arg0 + "\n"
	written, err := io.WriteString(os.Stdout, outputText)
	if err == nil && written != len(outputText) {
		err = io.ErrShortWrite
	}
	if err != nil {
		return Unit{}, Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "print", item2: "stdout"}}, true
	}
	return Unit{}, Union_IoError_Tuple_String_String_String{}, false
}

func convertError0(from Union_IoError_Tuple_String_String_String) Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError1(from Union_IndexOutOfBounds_Tuple_Int_Int) Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, v0: from.v0}
	}
	panic("unmatched case")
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

func convertError2(from Union_InvalidArrayLength_ResourceLimit_Int_String) Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528 {
	if from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength {
		return Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{tag: Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_InvalidArrayLength, v1: from.v0}
	}
	if from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit {
		return Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{tag: Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_ResourceLimit, v3: from.v1}
	}
	panic("unmatched case")
}

func convertError3(from Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String) Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528 {
	if from.tag == Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds {
		return Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{tag: Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IndexOutOfBounds, v0: from.v0}
	}
	if from.tag == Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError {
		return Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{tag: Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IoError, v2: from.v1}
	}
	panic("unmatched case")
}

func convertError4(from Union_IoError_Tuple_String_String_String) Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528 {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528{tag: Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IoError, v2: from.v0}
	}
	panic("unmatched case")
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

func print_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528(value Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528) {
	if value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IndexOutOfBounds {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IndexOutOfBounds\",\"items\":[")
		fmt.Print("[")
		printInt(value.v0.item0)
		fmt.Print(",")
		printInt(value.v0.item1)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_InvalidArrayLength {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"InvalidArrayLength\",\"items\":[")
		printInt(value.v1)
		fmt.Print("]}")
	} else if value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_IoError {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[")
		fmt.Print("[")
		printString(value.v2.item0)
		fmt.Print(",")
		printString(value.v2.item1)
		fmt.Print(",")
		printString(value.v2.item2)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528_ResourceLimit {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"ResourceLimit\",\"items\":[")
		printString(value.v3)
		fmt.Print("]}")
	}
}

func print_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8(value Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8) {
	if value.tag == Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		print_Union_Draw_Won_Union_Empty_O_X(value.v0)
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		print_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__0cef722528(value.v1)
		fmt.Print("]}")
	}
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
	fmt.Print("\x1e")
	print_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_b9127eedf8(result0)
	fmt.Println()
}
