package main

import (
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"unsafe"
)

type Lens_int64 struct {
	read *int64
	restore Func_int64_to_Unit_3a1e92479c
	context any
}

type Unit struct{}

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

type Tuple_String_String_String struct {
	item0 string
	item1 string
	item2 string
}

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_DivisionByZero uint32 = 0

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IndexOutOfBounds uint32 = 1

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IntConversion uint32 = 2

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_InvalidArrayLength uint32 = 3

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_InvalidByte uint32 = 4

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IoError uint32 = 5

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_ResourceLimit uint32 = 6

type Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed struct {
	tag uint32
	v0 Unit
	v1 Tuple_Int_Int
	v2 float64
	v3 int64
	v4 Tuple_Int_Int
	v5 Tuple_String_String_String
	v6 string
}

const Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c_Completed uint32 = 0

const Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c_Failed uint32 = 1

type Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c struct {
	tag uint32
	v0 Unit
	v1 Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed
}

const Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength uint32 = 0

const Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit uint32 = 1

type Union_InvalidArrayLength_ResourceLimit_Int_String struct {
	tag uint32
	v0 int64
	v1 string
}

type Lens_Vector_Int struct {
	read *Vector_Int
	restore Func_Vector_Int_to_Unit_c88ea87526
	context any
}

type Vector_Int []int64

type Tuple_Int_Int_Int struct {
	item0 int64
	item1 int64
	item2 int64
}

const Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_DivisionByZero uint32 = 0

const Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds uint32 = 1

type Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int struct {
	tag uint32
	v0 Unit
	v1 Tuple_Int_Int
}

const Union_IntConversion_Float_IntConversion uint32 = 0

type Union_IntConversion_Float struct {
	tag uint32
	v0 float64
}

const Union_DivisionByZero_DivisionByZero uint32 = 0

type Union_DivisionByZero struct {
	tag uint32
	v0 Unit
}

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero uint32 = 0

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IndexOutOfBounds uint32 = 1

const Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IntConversion uint32 = 2

type Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float struct {
	tag uint32
	v0 Unit
	v1 Tuple_Int_Int
	v2 float64
}

const Union_IoError_Tuple_String_String_String_IoError uint32 = 0

type Union_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_String_String_String
}

const Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_InvalidByte uint32 = 0

const Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError uint32 = 1

type Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_Int_Int
	v1 Tuple_String_String_String
}

const Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds uint32 = 0

type Union_IndexOutOfBounds_Tuple_Int_Int struct {
	tag uint32
	v0 Tuple_Int_Int
}

const Union_DivisionByZero_IntConversion_Float_DivisionByZero uint32 = 0

const Union_DivisionByZero_IntConversion_Float_IntConversion uint32 = 1

type Union_DivisionByZero_IntConversion_Float struct {
	tag uint32
	v0 Unit
	v1 float64
}

type Func_int64_to_Unit_3a1e92479c func(environment any, arg0 int64) Unit

type Func_Vector_Int_to_Unit_c88ea87526 func(environment any, arg0 Vector_Int) Unit

type Backing_Vector_Int_bbad005dd8 struct {
	read0 Vector_Int
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRow(x int64, y int64, bytes Lens_Vector_Int) (Unit, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float, bool) {
	for {
		v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width()
		if x >= v7 {
		} else {
			raised0_value, raised0_error, raised0_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paint(x, y, bytes)
			_, _ = raised0_value, raised0_error
			if raised0_failed {
				return Unit{}, raised0_error, true
			}
			x = x + int64(1)
			continue
		}
		return Unit{}, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRows(y int64, bytes Lens_Vector_Int) (Unit, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float, bool) {
	for {
		v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height()
		if y >= v7 {
		} else {
			raised2_value, raised2_error, raised2_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRow(int64(0), y, bytes)
			_, _ = raised2_value, raised2_error
			if raised2_failed {
				return Unit{}, raised2_error, true
			}
			y = y + int64(1)
			continue
		}
		return Unit{}, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paint(x int64, y int64, bytes Lens_Vector_Int) (int64, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float, bool) {
	v14 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width()
	cr := (laminarFloat(x)) * (3.0 / (laminarFloat(v14))) - 2.1
	v47 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height()
	ci := 1.2 - (laminarFloat(y)) * (2.4 / (laminarFloat(v47)))
	v81 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_escape(cr, ci, 0.0, 0.0, int64(0))
	raised4_value, raised4_error, raised4_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_shade(v81)
	_, _ = raised4_value, raised4_error
	if raised4_failed {
		return int64(0), convertError0(raised4_error), true
	}
	v88 := raised4_value
	v95 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes()
	v101 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height()
	raised5_value, raised5_error, raised5_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes()
	_, _ = raised5_value, raised5_error
	if raised5_failed {
		return int64(0), convertError1(raised5_error), true
	}
	v116 := raised5_value
	at := v95 + (v101 - int64(1) - y) * v116 + x * int64(3)
	raised6_value, raised6_error, raised6_failed := native7(nil, at, Lens_Vector_Int{read: bytes.read})
	_, _ = raised6_value, raised6_error
	if raised6_failed {
		return int64(0), convertError2(raised6_error), true
	}
	v147 := raised6_value
	blue := v88.item0
	if v147.restore != nil {
		v147.restore(v147.context, blue)
	} else {
		*v147.read = blue
	}
	raised7_value, raised7_error, raised7_failed := native7(nil, at + int64(1), Lens_Vector_Int{read: bytes.read})
	_, _ = raised7_value, raised7_error
	if raised7_failed {
		return int64(0), convertError2(raised7_error), true
	}
	v171 := raised7_value
	green := v88.item1
	if v171.restore != nil {
		v171.restore(v171.context, green)
	} else {
		*v171.read = green
	}
	raised8_value, raised8_error, raised8_failed := native7(nil, at + int64(2), Lens_Vector_Int{read: bytes.read})
	_, _ = raised8_value, raised8_error
	if raised8_failed {
		return int64(0), convertError2(raised8_error), true
	}
	v194 := raised8_value
	red := v88.item2
	v200 := *v194.read
	if v194.restore != nil {
		v194.restore(v194.context, red)
	} else {
		*v194.read = red
	}
	return v200, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_escape(cr float64, ci float64, zr float64, zi float64, n int64) int64 {
	for {
		v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit()
		var v13 bool
		if n >= v7 {
			v13 = true
		} else {
			v13 = zr * zr + zi * zi > 4.0
		}
		var v51 int64
		if v13 {
			v51 = n
		} else {
			zr, zi, n = zr * zr - zi * zi + cr, 2.0 * zr * zi + ci, n + int64(1)
			continue
		}
		return v51
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes() (int64, Union_DivisionByZero, bool) {
	raised9_value, raised9_error, raised9_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes()
	_, _ = raised9_value, raised9_error
	if raised9_failed {
		return int64(0), raised9_error, true
	}
	v3 := raised9_value
	v6 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height()
	return v3 * v6, Union_DivisionByZero{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(at int64, n int64, count int64, bytes Lens_Vector_Int) (Unit, Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int, bool) {
	for {
		if (count == int64(0)) {
		} else {
			raised10_value, raised10_error, raised10_failed := native7(nil, at, Lens_Vector_Int{read: bytes.read})
			_, _ = raised10_value, raised10_error
			if raised10_failed {
				return Unit{}, convertError3(raised10_error), true
			}
			v22 := raised10_value
			raised11_value, raised11_error, raised11_failed := native3(nil, n, int64(256))
			_, _ = raised11_value, raised11_error
			if raised11_failed {
				v32 := *v22.read
				if v22.restore != nil {
					v22.restore(v22.context, v32)
				} else {
				}
				return Unit{}, convertError4(raised11_error), true
			}
			v31 := raised11_value
			if v22.restore != nil {
				v22.restore(v22.context, v31)
			} else {
				*v22.read = v31
			}
			raised12_value, raised12_error, raised12_failed := native3(nil, n, int64(256))
			_, _ = raised12_value, raised12_error
			if raised12_failed {
				return Unit{}, convertError4(raised12_error), true
			}
			v62 := raised12_value
			raised13_value, raised13_error, raised13_failed := native5(nil, n - v62, int64(256))
			_, _ = raised13_value, raised13_error
			if raised13_failed {
				return Unit{}, convertError4(raised13_error), true
			}
			v70 := raised13_value
			at, n, count = at + int64(1), v70, count - int64(1)
			continue
		}
		return Unit{}, Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit() int64 {
	return int64(60)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes() (int64, Union_DivisionByZero, bool) {
	v4 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width()
	v17 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width()
	raised15_value, raised15_error, raised15_failed := native3(nil, v17 * int64(3), int64(4))
	_, _ = raised15_value, raised15_error
	if raised15_failed {
		return int64(0), raised15_error, true
	}
	v27 := raised15_value
	raised16_value, raised16_error, raised16_failed := native3(nil, int64(4) - v27, int64(4))
	_, _ = raised16_value, raised16_error
	if raised16_failed {
		return int64(0), raised16_error, true
	}
	v37 := raised16_value
	return v4 * int64(3) + v37, Union_DivisionByZero{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_shade(n int64) (Tuple_Int_Int_Int, Union_DivisionByZero_IntConversion_Float, bool) {
	v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit()
	var v13 int64
	var v14 int64
	var v15 int64
	if n >= v7 {
		v13 = int64(0)
		v14 = int64(0)
		v15 = int64(0)
	} else {
		v34 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit()
		t := (laminarFloat(n)) / (laminarFloat(v34))
		u := 1.0 - t
		raised17_value, raised17_error, raised17_failed := native4(nil, 8.5 * u * u * u * t * 255.0)
		_, _ = raised17_value, raised17_error
		if raised17_failed {
			return Tuple_Int_Int_Int{}, convertError5(raised17_error), true
		}
		v95 := raised17_value
		raised18_value, raised18_error, raised18_failed := native4(nil, 15.0 * u * u * t * t * 255.0)
		_, _ = raised18_value, raised18_error
		if raised18_failed {
			return Tuple_Int_Int_Int{}, convertError5(raised18_error), true
		}
		v141 := raised18_value
		raised19_value, raised19_error, raised19_failed := native4(nil, 9.0 * u * t * t * t * 255.0)
		_, _ = raised19_value, raised19_error
		if raised19_failed {
			return Tuple_Int_Int_Int{}, convertError5(raised19_error), true
		}
		v186 := raised19_value
		v13 = v95
		v14 = v141
		v15 = v186
	}
	return Tuple_Int_Int_Int{item0: v13, item1: v14, item2: v15}, Union_DivisionByZero_IntConversion_Float{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_header(bytes Lens_Vector_Int) (Unit, Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int, bool) {
	raised20_value, raised20_error, raised20_failed := native7(nil, int64(0), Lens_Vector_Int{read: bytes.read})
	_, _ = raised20_value, raised20_error
	if raised20_failed {
		return Unit{}, convertError3(raised20_error), true
	}
	v6 := raised20_value
	if v6.restore != nil {
		v6.restore(v6.context, int64(66))
	} else {
		*v6.read = int64(66)
	}
	raised21_value, raised21_error, raised21_failed := native7(nil, int64(1), Lens_Vector_Int{read: bytes.read})
	_, _ = raised21_value, raised21_error
	if raised21_failed {
		return Unit{}, convertError3(raised21_error), true
	}
	v18 := raised21_value
	if v18.restore != nil {
		v18.restore(v18.context, int64(77))
	} else {
		*v18.read = int64(77)
	}
	v30 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes()
	raised22_value, raised22_error, raised22_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes()
	_, _ = raised22_value, raised22_error
	if raised22_failed {
		return Unit{}, convertError4(raised22_error), true
	}
	v33 := raised22_value
	raised23_value, raised23_error, raised23_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(2), v30 + v33, int64(4), bytes)
	_, _ = raised23_value, raised23_error
	if raised23_failed {
		return Unit{}, raised23_error, true
	}
	v52 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes()
	raised24_value, raised24_error, raised24_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(10), v52, int64(4), bytes)
	_, _ = raised24_value, raised24_error
	if raised24_failed {
		return Unit{}, raised24_error, true
	}
	raised25_value, raised25_error, raised25_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(14), int64(40), int64(4), bytes)
	_, _ = raised25_value, raised25_error
	if raised25_failed {
		return Unit{}, raised25_error, true
	}
	v80 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width()
	raised26_value, raised26_error, raised26_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(18), v80, int64(4), bytes)
	_, _ = raised26_value, raised26_error
	if raised26_failed {
		return Unit{}, raised26_error, true
	}
	v95 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height()
	raised27_value, raised27_error, raised27_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(22), v95, int64(4), bytes)
	_, _ = raised27_value, raised27_error
	if raised27_failed {
		return Unit{}, raised27_error, true
	}
	raised28_value, raised28_error, raised28_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(26), int64(1), int64(2), bytes)
	_, _ = raised28_value, raised28_error
	if raised28_failed {
		return Unit{}, raised28_error, true
	}
	raised29_value, raised29_error, raised29_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(28), int64(24), int64(2), bytes)
	_, _ = raised29_value, raised29_error
	if raised29_failed {
		return Unit{}, raised29_error, true
	}
	raised30_value, raised30_error, raised30_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes()
	_, _ = raised30_value, raised30_error
	if raised30_failed {
		return Unit{}, convertError4(raised30_error), true
	}
	v136 := raised30_value
	raised31_value, raised31_error, raised31_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(34), v136, int64(4), bytes)
	_, _ = raised31_value, raised31_error
	if raised31_failed {
		return Unit{}, raised31_error, true
	}
	raised32_value, raised32_error, raised32_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(38), int64(2835), int64(4), bytes)
	_, _ = raised32_value, raised32_error
	if raised32_failed {
		return Unit{}, raised32_error, true
	}
	raised33_value, raised33_error, raised33_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(int64(42), int64(2835), int64(4), bytes)
	_, _ = raised33_value, raised33_error
	if raised33_failed {
		return Unit{}, raised33_error, true
	}
	return Unit{}, Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width() int64 {
	return int64(2050)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes() int64 {
	return int64(54)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height() int64 {
	return int64(2020)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_render() (Unit, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed, bool) {
	v4 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes()
	raised34_value, raised34_error, raised34_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes()
	_, _ = raised34_value, raised34_error
	if raised34_failed {
		return Unit{}, convertError6(raised34_error), true
	}
	v7 := raised34_value
	raised35_value, raised35_error, raised35_failed := native0(nil, v4 + v7, int64(0))
	_, _ = raised35_value, raised35_error
	if raised35_failed {
		return Unit{}, convertError7(raised35_error), true
	}
	bytes := raised35_value
	var back6 Backing_Vector_Int_bbad005dd8
	back6.read0 = bytes
	raised36_value, raised36_error, raised36_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_header(Lens_Vector_Int{read: &back6.read0})
	_, _ = raised36_value, raised36_error
	if raised36_failed {
		return Unit{}, convertError8(raised36_error), true
	}
	raised37_value, raised37_error, raised37_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRows(int64(0), Lens_Vector_Int{read: &back6.read0})
	_, _ = raised37_value, raised37_error
	if raised37_failed {
		return Unit{}, convertError9(raised37_error), true
	}
	bytes_2 := back6.read0
	raised38_value, raised38_error, raised38_failed := native2(nil, "mandelbrot.bmp", bytes_2)
	_, _ = raised38_value, raised38_error
	if raised38_failed {
		return Unit{}, convertError10(raised38_error), true
	}
	v44 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width()
	v47 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height()
	raised39_value, raised39_error, raised39_failed := native6(nil, "wrote mandelbrot.bmp, " + strconv.FormatInt(v44, 10) + " x " + strconv.FormatInt(v47, 10))
	_, _ = raised39_value, raised39_error
	if raised39_failed {
		return Unit{}, convertError11(raised39_error), true
	}
	return Unit{}, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{}, false
}

func entry() Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c {
	v1 := Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{}
	v2 := false
	_ = v1
	var v16 Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c
	caught40: for {
		raised41_value, raised41_error, raised41_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_render()
		_, _ = raised41_value, raised41_error
		if raised41_failed {
			v1 = raised41_error
			v2 = true
			break caught40
		}
		v16 = Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c{tag: Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c_Completed, v0: Unit{}}
		break caught40
	}
	if v2 {
		var v10 Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c
		error := v1
		v10 = Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c{tag: Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c_Failed, v1: error}
		v16 = v10
	}
	return v16
}

func printInt(x int64) {
	fmt.Print(x)
}

func vector_array_Vector_Int(length int64, init int64) Vector_Int {
	if length < 0 || length > math.MaxInt32 {
		panic("array length must be a non-negative integer")
	}
	out := make(Vector_Int, int(length))
	for i := range out {
		if i+1 == len(out) {
			out[i] = init
		} else {
			out[i] = init
		}
	}
	return out
}

func native0(environment any, arg0 int64, arg1 int64) (Vector_Int, Union_InvalidArrayLength_ResourceLimit_Int_String, bool) {
	if arg0 < 0 {
		return Vector_Int{}, Union_InvalidArrayLength_ResourceLimit_Int_String{tag: Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength, v0: arg0}, true
	}
	elementBytes := uint64(unsafe.Sizeof(arg1))
	if elementBytes == 0 {
		elementBytes = 1
	}
	if arg0 > 2147483647 || uint64(arg0) > 2147483647 / elementBytes {
		return Vector_Int{}, Union_InvalidArrayLength_ResourceLimit_Int_String{tag: Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit, v1: "array exceeds the supported collection size"}, true
	}
	return vector_array_Vector_Int(arg0, arg1), Union_InvalidArrayLength_ResourceLimit_Int_String{}, false
}

func native2(environment any, arg0 string, arg1 Vector_Int) (Unit, Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String, bool) {
	contents := make([]byte, len(arg1))
	for index, value := range arg1 {
		if value < 0 || value > 255 {
			return Unit{}, Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_InvalidByte, v0: Tuple_Int_Int{item0: int64(index), item1: value}}, true
		}
		contents[index] = byte(value)
	}
	err := os.WriteFile(arg0, contents, 0o644)
	if err != nil {
		return Unit{}, Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String{tag: Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: err.Error(), item1: "writeFile", item2: arg0}}, true
	}
	return Unit{}, Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String{}, false
}

func laminarRem(a int64, b int64) int64 {
	return a % b
}

func native3(environment any, arg0 int64, arg1 int64) (int64, Union_DivisionByZero, bool) {
	if arg1 == 0 {
		return int64(0), Union_DivisionByZero{tag: Union_DivisionByZero_DivisionByZero, v0: Unit{}}, true
	}
	return laminarRem(arg0, arg1), Union_DivisionByZero{}, false
}

func laminarInt(x float64) int64 {
	if !(x >= -9223372036854775808.0 && x < 9223372036854775808.0) {
		panic("no Int for this Float")
	}
	return int64(x)
}

func laminarRound(x float64) float64 {
	rounded := math.Floor(x)
	if x-rounded >= 0.5 {
		rounded++
	}
	return rounded
}

func native4(environment any, arg0 float64) (int64, Union_IntConversion_Float, bool) {
	if !(arg0 >= -9223372036854775808.0 && arg0 < 9223372036854775808.0) {
		return int64(0), Union_IntConversion_Float{tag: Union_IntConversion_Float_IntConversion, v0: arg0}, true
	}
	return laminarInt(laminarRound(arg0)), Union_IntConversion_Float{}, false
}

func laminarDiv(a int64, b int64) int64 {
	return a / b
}

func native5(environment any, arg0 int64, arg1 int64) (int64, Union_DivisionByZero, bool) {
	if arg1 == 0 {
		return int64(0), Union_DivisionByZero{tag: Union_DivisionByZero_DivisionByZero, v0: Unit{}}, true
	}
	return laminarDiv(arg0, arg1), Union_DivisionByZero{}, false
}

func native6(environment any, arg0 string) (Unit, Union_IoError_Tuple_String_String_String, bool) {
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

func native7(environment any, arg0 int64, arg1 Lens_Vector_Int) (Lens_int64, Union_IndexOutOfBounds_Tuple_Int_Int, bool) {
	if arg0 < 0 || arg0 >= int64(len(*arg1.read)) {
		return Lens_int64{}, Union_IndexOutOfBounds_Tuple_Int_Int{tag: Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, v0: Tuple_Int_Int{item0: arg0, item1: int64(len(*arg1.read))}}, true
	}
	at := &(*arg1.read)[arg0]
	return Lens_int64{read: at}, Union_IndexOutOfBounds_Tuple_Int_Int{}, false
}

func laminarFloat(x int64) float64 {
	return float64(x)
}

func convertError0(from Union_DivisionByZero_IntConversion_Float) Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float {
	if from.tag == Union_DivisionByZero_IntConversion_Float_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero, v0: from.v0}
	}
	if from.tag == Union_DivisionByZero_IntConversion_Float_IntConversion {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IntConversion, v2: from.v1}
	}
	panic("unmatched case")
}

func convertError1(from Union_DivisionByZero) Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float {
	if from.tag == Union_DivisionByZero_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero, v0: from.v0}
	}
	panic("unmatched case")
}

func convertError2(from Union_IndexOutOfBounds_Tuple_Int_Int) Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float {
	if from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IndexOutOfBounds, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError3(from Union_IndexOutOfBounds_Tuple_Int_Int) Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int {
	if from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int{tag: Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError4(from Union_DivisionByZero) Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int {
	if from.tag == Union_DivisionByZero_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int{tag: Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_DivisionByZero, v0: from.v0}
	}
	panic("unmatched case")
}

func convertError5(from Union_IntConversion_Float) Union_DivisionByZero_IntConversion_Float {
	if from.tag == Union_IntConversion_Float_IntConversion {
		return Union_DivisionByZero_IntConversion_Float{tag: Union_DivisionByZero_IntConversion_Float_IntConversion, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError6(from Union_DivisionByZero) Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed {
	if from.tag == Union_DivisionByZero_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_DivisionByZero, v0: from.v0}
	}
	panic("unmatched case")
}

func convertError7(from Union_InvalidArrayLength_ResourceLimit_Int_String) Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed {
	if from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_InvalidArrayLength, v3: from.v0}
	}
	if from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_ResourceLimit, v6: from.v1}
	}
	panic("unmatched case")
}

func convertError8(from Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int) Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed {
	if from.tag == Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_DivisionByZero, v0: from.v0}
	}
	if from.tag == Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IndexOutOfBounds, v1: from.v1}
	}
	panic("unmatched case")
}

func convertError9(from Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float) Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed {
	if from.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_DivisionByZero, v0: from.v0}
	}
	if from.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IndexOutOfBounds {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IndexOutOfBounds, v1: from.v1}
	}
	if from.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IntConversion {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IntConversion, v2: from.v2}
	}
	panic("unmatched case")
}

func convertError10(from Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String) Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed {
	if from.tag == Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_InvalidByte {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_InvalidByte, v4: from.v0}
	}
	if from.tag == Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IoError, v5: from.v1}
	}
	panic("unmatched case")
}

func convertError11(from Union_IoError_Tuple_String_String_String) Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed{tag: Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IoError, v5: from.v0}
	}
	panic("unmatched case")
}

func printNumber(x float64) {
	if math.IsNaN(x) {
		fmt.Print("{\"number\":\"NaN\"}")
	} else if math.IsInf(x, 1) {
		fmt.Print("{\"number\":\"Infinity\"}")
	} else if math.IsInf(x, -1) {
		fmt.Print("{\"number\":\"-Infinity\"}")
	} else if x == 0 && math.Signbit(x) {
		fmt.Print("{\"number\":\"-0\"}")
	} else {
		fmt.Print(strconv.FormatFloat(x, 'g', -1, 64))
	}
}

func print_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed(value Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed) {
	if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_DivisionByZero {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"DivisionByZero\",\"items\":[")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IndexOutOfBounds {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IndexOutOfBounds\",\"items\":[")
		fmt.Print("[")
		printInt(value.v1.item0)
		fmt.Print(",")
		printInt(value.v1.item1)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IntConversion {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IntConversion\",\"items\":[")
		printNumber(value.v2)
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_InvalidArrayLength {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"InvalidArrayLength\",\"items\":[")
		printInt(value.v3)
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_InvalidByte {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"InvalidByte\",\"items\":[")
		fmt.Print("[")
		printInt(value.v4.item0)
		fmt.Print(",")
		printInt(value.v4.item1)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_IoError {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[")
		fmt.Print("[")
		printString(value.v5.item0)
		fmt.Print(",")
		printString(value.v5.item1)
		fmt.Print(",")
		printString(value.v5.item2)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed_ResourceLimit {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"ResourceLimit\",\"items\":[")
		printString(value.v6)
		fmt.Print("]}")
	}
}

func print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c(value Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c) {
	if value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		fmt.Print("null")
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		print_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_f86f56aaed(value.v1)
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
	print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_42456c504c(result0)
	fmt.Println()
}
