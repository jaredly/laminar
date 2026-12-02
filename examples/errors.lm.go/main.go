package main

import (
	"fmt"
	"io"
	"os"
	"strconv"
)

type Vector_String []string

type Unit struct{}

const Union_Empty_Empty uint32 = 0

type Union_Empty struct {
	tag uint32
	v0 Unit
}

type Tuple_String_String_String struct {
	item0 string
	item1 string
	item2 string
}

const Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero uint32 = 0

const Union_DivisionByZero_IoError_Tuple_String_String_String_IoError uint32 = 1

type Union_DivisionByZero_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Unit
	v1 Tuple_String_String_String
}

type Callable_int64_to_int64_25d0c6e1a4 struct {
	environment any
	dispose Func_to_Unit_90e61a078a
	invoke0 Func_int64_to_int64_483c4ea35d
}

const List_Char_nil uint32 = 0

const List_Char_cons uint32 = 1

type List_Char struct {
	tag uint32
	v0 Unit
	v1 *Tuple_Char_List_Char
}

type Tuple_Char_List_Char struct {
	item0 rune
	item1 List_Char
}

const Union_NotADigit_String_NotADigit uint32 = 0

type Union_NotADigit_String struct {
	tag uint32
	v0 string
}

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

const Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds uint32 = 0

const Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError uint32 = 1

type Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_Int_Int
	v1 Tuple_String_String_String
}

const Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty uint32 = 0

const Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds uint32 = 1

const Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit uint32 = 2

type Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String struct {
	tag uint32
	v0 Unit
	v1 Tuple_Int_Int
	v2 string
}

const Union_Odd_Int_Odd uint32 = 0

type Union_Odd_Int struct {
	tag uint32
	v0 int64
}

const Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero uint32 = 0

const Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError uint32 = 1

const Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd uint32 = 2

type Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int struct {
	tag uint32
	v0 Unit
	v1 Tuple_String_String_String
	v2 int64
}

type Callable_int64_to_int64_a709efbc22 struct {
	environment any
	dispose Func_to_Unit_90e61a078a
	invoke0 Func_int64_to_int64_161eeae450
}

type Lens_Vector_String struct {
	read *Vector_String
	restore Func_Vector_String_to_Unit_29de2954b1
	context any
}

const Union_DivisionByZero_Odd_Int_DivisionByZero uint32 = 0

const Union_DivisionByZero_Odd_Int_Odd uint32 = 1

type Union_DivisionByZero_Odd_Int struct {
	tag uint32
	v0 Unit
	v1 int64
}

const Union_DivisionByZero_DivisionByZero uint32 = 0

type Union_DivisionByZero struct {
	tag uint32
	v0 Unit
}

const Union_Empty_NotADigit_String_Empty uint32 = 0

const Union_Empty_NotADigit_String_NotADigit uint32 = 1

type Union_Empty_NotADigit_String struct {
	tag uint32
	v0 Unit
	v1 string
}

const Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_DivisionByZero uint32 = 0

const Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds uint32 = 1

const Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError uint32 = 2

type Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String struct {
	tag uint32
	v0 Unit
	v1 Tuple_Int_Int
	v2 Tuple_String_String_String
}

const Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464_Completed uint32 = 0

const Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464_Failed uint32 = 1

type Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464 struct {
	tag uint32
	v0 Unit
	v1 Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String
}

const Union_IoError_Tuple_String_String_String_IoError uint32 = 0

type Union_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_String_String_String
}

type Lens_string struct {
	read *string
	restore Func_string_to_Unit_8d288959fd
	context any
}

const Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds uint32 = 0

type Union_IndexOutOfBounds_Tuple_Int_Int struct {
	tag uint32
	v0 Tuple_Int_Int
}

type Func_int64_to_int64_161eeae450 func(environment any, arg0 int64) int64

type Func_Vector_String_to_Unit_29de2954b1 func(environment any, arg0 Vector_String) Unit

type Func_int64_to_int64_483c4ea35d func(environment any, arg0 int64) (int64, Union_DivisionByZero_Odd_Int, bool)

type Func_string_to_Unit_8d288959fd func(environment any, arg0 string) Unit

type Func_to_Unit_90e61a078a func(environment any) Unit

type Backing_Vector_String_4f3c2fd8c1 struct {
	read0 Vector_String
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(text string) (string, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	v1 := Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String{}
	v2 := false
	_ = v1
	var v33 string
	caught0: for {
		raised1_value, raised1_error, raised1_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(text)
		_, _ = raised1_value, raised1_error
		if raised1_failed {
			v1 = raised1_error
			v2 = true
			break caught0
		}
		v33 = raised1_value
		break caught0
	}
	if v2 {
		var v13 string
		switch v1.tag {
		case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty:
			v13 = "nothing to read"
		case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit:
			v17 := v1.v2
			v13 = "stopped at '" + v17 + "'"
		default:
			v24 := v1
			var v26 Union_IndexOutOfBounds_Tuple_Int_Int
			switch v24.tag {
			case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds:
				v27 := v24.v1
				v26 = Union_IndexOutOfBounds_Tuple_Int_Int{tag: Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, v0: v27}
			default:
				panic("unmatched case")
			}
			v30 := v26
			v32 := v30
			return "", v32, true
		}
		v33 = v13
	}
	return v33, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(chars List_Char, total int64) (int64, Union_NotADigit_String, bool) {
	for {
		var v5 int64
		switch chars.tag {
		case List_Char_nil:
			v5 = total * int64(1)
		case List_Char_cons:
			v17 := *chars.v1
			rest := v17.item1
			c := v17.item0
			raised2_value, raised2_error, raised2_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(c)
			_, _ = raised2_value, raised2_error
			if raised2_failed {
				return int64(0), raised2_error, true
			}
			v39 := raised2_value
			chars, total = rest, total * int64(10) + v39
			continue
		}
		return v5, Union_NotADigit_String{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve(n int64) (int64, Union_DivisionByZero_Odd_Int, bool) {
	raised4_value, raised4_error, raised4_failed := native2(nil, n, int64(2))
	_, _ = raised4_value, raised4_error
	if raised4_failed {
		return int64(0), convertError0(raised4_error), true
	}
	v9 := raised4_value
	var v17 int64
	if (!(v9 == int64(0))) {
		v30 := Union_Odd_Int{tag: Union_Odd_Int_Odd, v0: n * int64(1)}
		return int64(0), convertError1(v30), true
	} else {
		raised5_value, raised5_error, raised5_failed := native0(nil, n, int64(2))
		_, _ = raised5_value, raised5_error
		if raised5_failed {
			return int64(0), convertError0(raised5_error), true
		}
		v17 = raised5_value
	}
	return v17, Union_DivisionByZero_Odd_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(text string, out Lens_Vector_String) (Unit, Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String, bool) {
	raised6_value, raised6_error, raised6_failed := native1(nil, int64(0), Lens_Vector_String{read: out.read})
	_, _ = raised6_value, raised6_error
	if raised6_failed {
		return Unit{}, convertError2(raised6_error), true
	}
	v6 := raised6_value
	v11 := "reading '" + text + "'"
	if v6.restore != nil {
		v6.restore(v6.context, v11)
	} else {
		*v6.read = v11
	}
	raised7_value, raised7_error, raised7_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(text)
	_, _ = raised7_value, raised7_error
	if raised7_failed {
		return Unit{}, convertError3(raised7_error), true
	}
	n := raised7_value
	raised8_value, raised8_error, raised8_failed := native1(nil, int64(0), Lens_Vector_String{read: out.read})
	_, _ = raised8_value, raised8_error
	if raised8_failed {
		return Unit{}, convertError2(raised8_error), true
	}
	v30 := raised8_value
	v35 := "read " + strconv.FormatInt(n, 10)
	if v30.restore != nil {
		v30.restore(v30.context, v35)
	} else {
		*v30.read = v35
	}
	return Unit{}, Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(text string) (int64, Union_Empty_NotADigit_String, bool) {
	var v11 int64
	if (text == "") {
		v14 := Union_Empty{tag: Union_Empty_Empty, v0: Unit{}}
		return int64(0), convertError4(v14), true
	} else {
		raised9_value, raised9_error, raised9_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(char_list_List_Char(text), int64(0))
		_, _ = raised9_value, raised9_error
		if raised9_failed {
			return int64(0), convertError5(raised9_error), true
		}
		v11 = raised9_value
	}
	return v11, Union_Empty_NotADigit_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(text string) (string, Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String, bool) {
	v12 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(append(Vector_String{}, "nothing yet"))
	raised10_value, raised10_error, raised10_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(text, Lens_Vector_String{read: v12.read})
	_, _ = raised10_value, raised10_error
	if raised10_failed {
		v23 := *v12.read
		if v12.restore != nil {
			v12.restore(v12.context, v23)
		} else {
		}
		return "", raised10_error, true
	}
	v27 := *v12.read
	if v12.restore != nil {
		v12.restore(v12.context, v27)
	} else {
	}
	return "done", Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(lines Vector_String) Lens_Vector_String {
	v1 := lines
	v2 := Lens_Vector_String{read: &v1}
	v2.restore = func(_ any, replacement Vector_String) Unit {
		open := replacement
		v4 := Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{}
		v5 := false
		_ = v4
		caught11: for {
			back3 := new(Backing_Vector_String_4f3c2fd8c1)
			back3.read0 = open
			v14 := Lens_Vector_String{read: &back3.read0}
			raised12_value, raised12_error, raised12_failed := native1(nil, int64(0), v14)
			_, _ = raised12_value, raised12_error
			if raised12_failed {
				v4 = convertError6(raised12_error)
				v5 = true
				break caught11
			}
			v13 := raised12_value
			v19 := *v13.read
			v20 := *v13.read
			if v13.restore != nil {
				v13.restore(v13.context, v20)
			} else {
			}
			raised13_value, raised13_error, raised13_failed := native3(nil, "closing the log, " + v19)
			_, _ = raised13_value, raised13_error
			if raised13_failed {
				v4 = convertError7(raised13_error)
				v5 = true
				break caught11
			}
			break caught11
		}
		if v5 {
			switch v4.tag {
			case Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError:
			case Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds:
			}
		}
		return Unit{}
	}
	return v2
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(f Callable_int64_to_int64_25d0c6e1a4, x int64) (int64, Union_DivisionByZero_Odd_Int, bool) {
	raised14_value, raised14_error, raised14_failed := f.invoke0(f.environment, x)
	_, _ = raised14_value, raised14_error
	if raised14_failed {
		return int64(0), raised14_error, true
	}
	first := raised14_value
	raised15_value, raised15_error, raised15_failed := f.invoke0(f.environment, first)
	_, _ = raised15_value, raised15_error
	if raised15_failed {
		return int64(0), raised15_error, true
	}
	v18 := raised15_value
	return v18, Union_DivisionByZero_Odd_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(f Callable_int64_to_int64_a709efbc22, x int64) int64 {
	first := f.invoke0(f.environment, x)
	return f.invoke0(f.environment, first)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(text string) (int64, Union_NotADigit_String, bool) {
	v1 := Union_Empty_NotADigit_String{}
	v2 := false
	_ = v1
	var v26 int64
	caught16: for {
		raised17_value, raised17_error, raised17_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(text)
		_, _ = raised17_value, raised17_error
		if raised17_failed {
			v1 = raised17_error
			v2 = true
			break caught16
		}
		v26 = raised17_value
		break caught16
	}
	if v2 {
		var v13 int64
		switch v1.tag {
		case Union_Empty_NotADigit_String_Empty:
			v13 = int64(0)
		default:
			v17 := v1
			var v19 Union_NotADigit_String
			switch v17.tag {
			case Union_Empty_NotADigit_String_NotADigit:
				v20 := v17.v1
				v19 = Union_NotADigit_String{tag: Union_NotADigit_String_NotADigit, v0: v20}
			default:
				panic("unmatched case")
			}
			v23 := v19
			v25 := v23
			return int64(0), v25, true
		}
		v26 = v13
	}
	return v26, Union_NotADigit_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(c rune) (int64, Union_NotADigit_String, bool) {
	var v5 int64
	if c == '0' {
		v5 = int64(0)
	} else if c == '1' {
		v5 = int64(1)
	} else if c == '2' {
		v5 = int64(2)
	} else if c == '3' {
		v5 = int64(3)
	} else if c == '4' {
		v5 = int64(4)
	} else if c == '5' {
		v5 = int64(5)
	} else if c == '6' {
		v5 = int64(6)
	} else if c == '7' {
		v5 = int64(7)
	} else if c == '8' {
		v5 = int64(8)
	} else if c == '9' {
		v5 = int64(9)
	} else {
		v34 := Union_NotADigit_String{tag: Union_NotADigit_String_NotADigit, v0: string(c)}
		return int64(0), v34, true
	}
	return v5, Union_NotADigit_String{}, false
}

func closure(n int64) int64 {
	return n * int64(3)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(text string) string {
	v1 := Union_NotADigit_String{}
	v2 := false
	_ = v1
	var v23 string
	caught18: for {
		raised19_value, raised19_error, raised19_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(text)
		_, _ = raised19_value, raised19_error
		if raised19_failed {
			v1 = raised19_error
			v2 = true
			break caught18
		}
		v9 := raised19_value
		v23 = strconv.FormatInt(v9, 10)
		break caught18
	}
	if v2 {
		var v15 string
		switch v1.tag {
		case Union_NotADigit_String_NotADigit:
			v16 := v1.v0
			v15 = "not a number: " + v16
		}
		v23 = v15
	}
	return v23
}

func entry() Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464 {
	v1 := Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{}
	v2 := false
	_ = v1
	var v140 Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464
	caught20: for {
		v8 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe("42")
		raised21_value, raised21_error, raised21_failed := native3(nil, v8)
		_, _ = raised21_value, raised21_error
		if raised21_failed {
			v1 = convertError8(raised21_error)
			v2 = true
			break caught20
		}
		v19 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe("")
		raised22_value, raised22_error, raised22_failed := native3(nil, v19)
		_, _ = raised22_value, raised22_error
		if raised22_failed {
			v1 = convertError8(raised22_error)
			v2 = true
			break caught20
		}
		v30 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe("4x2")
		raised23_value, raised23_error, raised23_failed := native3(nil, v30)
		_, _ = raised23_value, raised23_error
		if raised23_failed {
			v1 = convertError8(raised23_error)
			v2 = true
			break caught20
		}
		raised24_value, raised24_error, raised24_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt("7")
		_, _ = raised24_value, raised24_error
		if raised24_failed {
			v1 = convertError9(raised24_error)
			v2 = true
			break caught20
		}
		v41 := raised24_value
		raised25_value, raised25_error, raised25_failed := native3(nil, v41)
		_, _ = raised25_value, raised25_error
		if raised25_failed {
			v1 = convertError8(raised25_error)
			v2 = true
			break caught20
		}
		raised26_value, raised26_error, raised26_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt("seven")
		_, _ = raised26_value, raised26_error
		if raised26_failed {
			v1 = convertError9(raised26_error)
			v2 = true
			break caught20
		}
		v52 := raised26_value
		raised27_value, raised27_error, raised27_failed := native3(nil, v52)
		_, _ = raised27_value, raised27_error
		if raised27_failed {
			v1 = convertError8(raised27_error)
			v2 = true
			break caught20
		}
		v65 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(Callable_int64_to_int64_a709efbc22{environment: nil, invoke0: closure_callable}, int64(2))
		raised28_value, raised28_error, raised28_failed := native3(nil, strconv.FormatInt(v65, 10))
		_, _ = raised28_value, raised28_error
		if raised28_failed {
			v1 = convertError8(raised28_error)
			v2 = true
			break caught20
		}
		v74 := Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int{}
		v75 := false
		_ = v74
		caught29: for {
			raised30_value, raised30_error, raised30_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(Callable_int64_to_int64_25d0c6e1a4{environment: nil, invoke0: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve_callable}, int64(12))
			_, _ = raised30_value, raised30_error
			if raised30_failed {
				v74 = convertError10(raised30_error)
				v75 = true
				break caught29
			}
			v83 := raised30_value
			raised31_value, raised31_error, raised31_failed := native3(nil, strconv.FormatInt(v83, 10))
			_, _ = raised31_value, raised31_error
			if raised31_failed {
				v74 = convertError11(raised31_error)
				v75 = true
				break caught29
			}
			raised32_value, raised32_error, raised32_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(Callable_int64_to_int64_25d0c6e1a4{environment: nil, invoke0: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve_callable}, int64(6))
			_, _ = raised32_value, raised32_error
			if raised32_failed {
				v74 = convertError10(raised32_error)
				v75 = true
				break caught29
			}
			v98 := raised32_value
			raised33_value, raised33_error, raised33_failed := native3(nil, strconv.FormatInt(v98, 10))
			_, _ = raised33_value, raised33_error
			if raised33_failed {
				v74 = convertError11(raised33_error)
				v75 = true
				break caught29
			}
			break caught29
		}
		if v75 {
			switch v74.tag {
			case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd:
				v108 := v74.v2
				raised34_value, raised34_error, raised34_failed := native3(nil, strconv.FormatInt(v108, 10) + " is odd")
				_, _ = raised34_value, raised34_error
				if raised34_failed {
					v1 = convertError8(raised34_error)
					v2 = true
					break caught20
				}
			default:
				v119 := v74
				var v121 Union_DivisionByZero_IoError_Tuple_String_String_String
				switch v119.tag {
				case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero:
					v121 = Union_DivisionByZero_IoError_Tuple_String_String_String{tag: Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero, v0: Unit{}}
				case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError:
					v124 := v119.v1
					v121 = Union_DivisionByZero_IoError_Tuple_String_String_String{tag: Union_DivisionByZero_IoError_Tuple_String_String_String_IoError, v1: v124}
				default:
					panic("unmatched case")
				}
				v127 := v121
				v129 := v127
				v1 = convertError12(v129)
				v2 = true
				break caught20
			}
		}
		v140 = Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464{tag: Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464_Completed, v0: Unit{}}
		break caught20
	}
	if v2 {
		var v134 Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464
		error := v1
		v134 = Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464{tag: Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464_Failed, v1: error}
		v140 = v134
	}
	return v140
}

func printInt(x int64) {
	fmt.Print(x)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve_callable(_ any, arg0 int64) (int64, Union_DivisionByZero_Odd_Int, bool) {
	return _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve(arg0)
}

func closure_callable(_ any, arg0 int64) int64 {
	return closure(arg0)
}

func laminarDiv(a int64, b int64) int64 {
	return a / b
}

func native0(environment any, arg0 int64, arg1 int64) (int64, Union_DivisionByZero, bool) {
	if arg1 == 0 {
		return int64(0), Union_DivisionByZero{tag: Union_DivisionByZero_DivisionByZero, v0: Unit{}}, true
	}
	return laminarDiv(arg0, arg1), Union_DivisionByZero{}, false
}

func native1(environment any, arg0 int64, arg1 Lens_Vector_String) (Lens_string, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	if arg0 < 0 || arg0 >= int64(len(*arg1.read)) {
		return Lens_string{}, Union_IndexOutOfBounds_Tuple_Int_Int{tag: Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, v0: Tuple_Int_Int{item0: arg0, item1: int64(len(*arg1.read))}}, true
	}
	at := &(*arg1.read)[arg0]
	return Lens_string{read: at}, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func laminarRem(a int64, b int64) int64 {
	return a % b
}

func native2(environment any, arg0 int64, arg1 int64) (int64, Union_DivisionByZero, bool) {
	if arg1 == 0 {
		return int64(0), Union_DivisionByZero{tag: Union_DivisionByZero_DivisionByZero, v0: Unit{}}, true
	}
	return laminarRem(arg0, arg1), Union_DivisionByZero{}, false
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

func convertError0(from Union_DivisionByZero) Union_DivisionByZero_Odd_Int {
	if from.tag == Union_DivisionByZero_DivisionByZero {
		return Union_DivisionByZero_Odd_Int{tag: Union_DivisionByZero_Odd_Int_DivisionByZero, v0: from.v0}
	}
	panic("unmatched case")
}

func convertError1(from Union_Odd_Int) Union_DivisionByZero_Odd_Int {
	if from.tag == Union_Odd_Int_Odd {
		return Union_DivisionByZero_Odd_Int{tag: Union_DivisionByZero_Odd_Int_Odd, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError2(from Union_IndexOutOfBounds_Tuple_Int_Int) Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String {
	if from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String{tag: Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError3(from Union_Empty_NotADigit_String) Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String {
	if from.tag == Union_Empty_NotADigit_String_Empty {
		return Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String{tag: Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty, v0: from.v0}
	}
	if from.tag == Union_Empty_NotADigit_String_NotADigit {
		return Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String{tag: Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit, v2: from.v1}
	}
	panic("unmatched case")
}

func convertError4(from Union_Empty) Union_Empty_NotADigit_String {
	if from.tag == Union_Empty_Empty {
		return Union_Empty_NotADigit_String{tag: Union_Empty_NotADigit_String_Empty, v0: from.v0}
	}
	panic("unmatched case")
}

func char_list_List_Char(value string) List_Char {
	points := []rune(value)
	out := List_Char{tag: List_Char_nil}
	for n := len(points) - 1; n >= 0; n-- {
		cell := new(Tuple_Char_List_Char)
		*cell = Tuple_Char_List_Char{item0: points[n], item1: out}
		out = List_Char{tag: List_Char_cons, v1: cell}
	}
	return out
}

func convertError5(from Union_NotADigit_String) Union_Empty_NotADigit_String {
	if from.tag == Union_NotADigit_String_NotADigit {
		return Union_Empty_NotADigit_String{tag: Union_Empty_NotADigit_String_NotADigit, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError6(from Union_IndexOutOfBounds_Tuple_Int_Int) Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, v0: from.v0}
	}
	panic("unmatched case")
}

func convertError7(from Union_IoError_Tuple_String_String_String) Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError8(from Union_IoError_Tuple_String_String_String) Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, v2: from.v0}
	}
	panic("unmatched case")
}

func convertError9(from Union_IndexOutOfBounds_Tuple_Int_Int) Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError10(from Union_DivisionByZero_Odd_Int) Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int {
	if from.tag == Union_DivisionByZero_Odd_Int_DivisionByZero {
		return Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int{tag: Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero, v0: from.v0}
	}
	if from.tag == Union_DivisionByZero_Odd_Int_Odd {
		return Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int{tag: Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd, v2: from.v1}
	}
	panic("unmatched case")
}

func convertError11(from Union_IoError_Tuple_String_String_String) Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int{tag: Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError12(from Union_DivisionByZero_IoError_Tuple_String_String_String) Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String {
	if from.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_DivisionByZero, v0: from.v0}
	}
	if from.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_IoError {
		return Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, v2: from.v1}
	}
	panic("unmatched case")
}

func print_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(value Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String) {
	if value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_DivisionByZero {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"DivisionByZero\",\"items\":[")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IndexOutOfBounds\",\"items\":[")
		fmt.Print("[")
		printInt(value.v1.item0)
		fmt.Print(",")
		printInt(value.v1.item1)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[")
		fmt.Print("[")
		printString(value.v2.item0)
		fmt.Print(",")
		printString(value.v2.item1)
		fmt.Print(",")
		printString(value.v2.item2)
		fmt.Print("]")
		fmt.Print("]}")
	}
}

func print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464(value Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464) {
	if value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		fmt.Print("null")
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		print_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(value.v1)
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
	print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_cd4f31e464(result0)
	fmt.Println()
}
