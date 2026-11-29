package main

import (
	"fmt"
	"math"
	"os"
	"strconv"
)

type Unit struct{}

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

type Func_Vector_Int_to_Unit_c88ea87526 func(environment any, arg0 Vector_Int) Unit

type Backing_Vector_Int_bbad005dd8 struct {
	read0 Vector_Int
}

func height() int64 {
	return int64(120)
}

func rowBytes() int64 {
	v4 := width()
	v17 := width()
	v27 := laminarRem(v17 * int64(3), int64(4))
	v37 := laminarRem(int64(4) - v27, int64(4))
	return v4 * int64(3) + v37
}

func width() int64 {
	return int64(150)
}

func limit() int64 {
	return int64(60)
}

func paint(x int64, y int64, bytes Lens_Vector_Int) int64 {
	v14 := width()
	cr := (laminarFloat(x)) * (3.0 / (laminarFloat(v14))) - 2.1
	v47 := height()
	ci := 1.2 - (laminarFloat(y)) * (2.4 / (laminarFloat(v47)))
	v81 := escape(cr, ci, 0.0, 0.0, int64(0))
	v88 := shade(v81)
	v95 := headerBytes()
	v101 := height()
	v116 := rowBytes()
	at := v95 + (v101 - int64(1) - y) * v116 + x * int64(3)
	v148 := vector_at_Vector_Int(*bytes.read, at)
	blue := v88.item0
	*v148 = blue
	v172 := vector_at_Vector_Int(*bytes.read, at + int64(1))
	green := v88.item1
	*v172 = green
	v195 := vector_at_Vector_Int(*bytes.read, at + int64(2))
	red := v88.item2
	v201 := *v195
	*v195 = red
	return v201
}

func pixelBytes() int64 {
	v3 := rowBytes()
	v6 := height()
	return v3 * v6
}

func paintRows(y int64, bytes Lens_Vector_Int) Unit {
	for {
		v7 := height()
		if y >= v7 {
		} else {
			paintRow(int64(0), y, bytes)
			y = y + int64(1)
			continue
		}
		return Unit{}
	}
}

func headerBytes() int64 {
	return int64(54)
}

func shade(n int64) Tuple_Int_Int_Int {
	v7 := limit()
	var v13 int64
	var v14 int64
	var v15 int64
	if n >= v7 {
		v13 = int64(0)
		v14 = int64(0)
		v15 = int64(0)
	} else {
		v34 := limit()
		t := (laminarFloat(n)) / (laminarFloat(v34))
		u := 1.0 - t
		v95 := laminarInt(laminarRound(8.5 * u * u * u * t * 255.0))
		v141 := laminarInt(laminarRound(15.0 * u * u * t * t * 255.0))
		v186 := laminarInt(laminarRound(9.0 * u * t * t * t * 255.0))
		v13 = v95
		v14 = v141
		v15 = v186
	}
	return Tuple_Int_Int_Int{item0: v13, item1: v14, item2: v15}
}

func paintRow(x int64, y int64, bytes Lens_Vector_Int) Unit {
	for {
		v7 := width()
		if x >= v7 {
		} else {
			paint(x, y, bytes)
			x = x + int64(1)
			continue
		}
		return Unit{}
	}
}

func escape(cr float64, ci float64, zr float64, zi float64, n int64) int64 {
	for {
		v7 := limit()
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

func header(bytes Lens_Vector_Int) Unit {
	v7 := vector_at_Vector_Int(*bytes.read, int64(0))
	*v7 = int64(66)
	v19 := vector_at_Vector_Int(*bytes.read, int64(1))
	*v19 = int64(77)
	v30 := headerBytes()
	v33 := pixelBytes()
	putLE(int64(2), v30 + v33, int64(4), bytes)
	v52 := headerBytes()
	putLE(int64(10), v52, int64(4), bytes)
	putLE(int64(14), int64(40), int64(4), bytes)
	v80 := width()
	putLE(int64(18), v80, int64(4), bytes)
	v95 := height()
	putLE(int64(22), v95, int64(4), bytes)
	putLE(int64(26), int64(1), int64(2), bytes)
	putLE(int64(28), int64(24), int64(2), bytes)
	v136 := pixelBytes()
	putLE(int64(34), v136, int64(4), bytes)
	putLE(int64(38), int64(2835), int64(4), bytes)
	putLE(int64(42), int64(2835), int64(4), bytes)
	return Unit{}
}

func render() Unit {
	v4 := headerBytes()
	v7 := pixelBytes()
	bytes := vector_array_Vector_Int(v4 + v7, int64(0))
	var back0 Backing_Vector_Int_bbad005dd8
	back0.read0 = bytes
	header(Lens_Vector_Int{read: &back0.read0})
	paintRows(int64(0), Lens_Vector_Int{read: &back0.read0})
	bytes_2 := back0.read0
	hostWriteFile("mandelbrot.bmp", bytes_2)
	v44 := width()
	v47 := height()
	hostPrint_Unit("wrote mandelbrot.bmp, " + strconv.FormatInt(v44, 10) + " x " + strconv.FormatInt(v47, 10))
	return Unit{}
}

func putLE(at int64, n int64, count int64, bytes Lens_Vector_Int) Unit {
	for {
		if (count == int64(0)) {
		} else {
			v23 := vector_at_Vector_Int(*bytes.read, at)
			v32 := laminarRem(n, int64(256))
			*v23 = v32
			v61 := laminarRem(n, int64(256))
			v69 := laminarDiv(n - v61, int64(256))
			at, n, count = at + int64(1), v69, count - int64(1)
			continue
		}
		return Unit{}
	}
}

func entry() Unit {
	render()
	return Unit{}
}

func laminarRem(a int64, b int64) int64 {
	return a % b
}

func laminarFloat(x int64) float64 {
	return float64(x)
}

func vector_at_Vector_Int(value Vector_Int, index int64) *int64 {
	if index < 0 || index >= int64(len(value)) {
		panic("vector index out of bounds")
	}
	return &value[int(index)]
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

func hostWriteFile(path string, bytes Vector_Int) Unit {
	out := make([]byte, len(bytes))
	for i, b := range bytes {
		if b < 0 || b >= 256 {
			panic("writeFile bytes must be integers in [0, 255]")
		}
		out[i] = byte(b)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		panic(err)
	}
	return Unit{}
}

func hostPrint_Unit(value string) Unit {
	fmt.Print(value + "\n")
	return Unit{}
}

func laminarDiv(a int64, b int64) int64 {
	return a / b
}

func main() {
	entry()
	fmt.Print("\x1e")
	fmt.Print("null")
	fmt.Println()
}
