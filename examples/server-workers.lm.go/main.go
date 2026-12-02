package main

import (
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"sync"
	"time"
)

type Tuple_Int_String struct {
	item0 int64
	item1 string
}

type Tuple_String_String_String struct {
	item0 string
	item1 string
	item2 string
}

const Union_InvalidPort_IoError_Int_Tuple_String_String_String_InvalidPort uint32 = 0

const Union_InvalidPort_IoError_Int_Tuple_String_String_String_IoError uint32 = 1

type Union_InvalidPort_IoError_Int_Tuple_String_String_String struct {
	tag uint32
	v0 int64
	v1 Tuple_String_String_String
}

type Unit struct{}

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

const _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_Conn uint32 = 0

type _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808 struct {
	tag uint32
	v0 int64
}

const Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_InvalidHandle uint32 = 0

const Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_InvalidPort uint32 = 1

const Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_IoError uint32 = 2

type Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_Int_String
	v1 int64
	v2 Tuple_String_String_String
}

const Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469_Completed uint32 = 0

const Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469_Failed uint32 = 1

type Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469 struct {
	tag uint32
	v0 Unit
	v1 Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String
}

type Environment_int64_62011fd630 struct {
	capture0 int64
}

const Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle uint32 = 0

const Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError uint32 = 1

type Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_Int_String
	v1 Tuple_String_String_String
}

type Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571 struct {
	read *_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808
	restore Func__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2_74ec3d829e
	context any
}

type Environment_Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Ft_a19a9a285f struct {
	capture0 Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571
	capture1 int64
}

type Callable__to_Unit_a6bc65a9ae struct {
	environment any
	dispose Func_to_Unit_90e61a078a
	invoke0 Func_to_Unit_90e61a078a
}

type Tuple_String_String struct {
	item0 string
	item1 string
}

const Union_IoError_Tuple_String_String_String_IoError uint32 = 0

type Union_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_String_String_String
}

type Environment_int64_f78d4ec1e1 struct {
	capture0 int64
}

type Func__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2_74ec3d829e func(environment any, arg0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808) Unit

type Func_to_Unit_90e61a078a func(environment any) Unit

var hostMu sync.Mutex

var hostObjects = map[int64]any{}

var hostNext int64

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_handle(requests int64, conn Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571) (Unit, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	raised0_value, raised0_error, raised0_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_recvFrom(Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571{read: conn.read})
	_, _ = raised0_value, raised0_error
	if raised0_failed {
		v7 := *conn.read
		if conn.restore != nil {
			conn.restore(conn.context, v7)
		} else {
		}
		return Unit{}, raised0_error, true
	}
	v6 := raised0_value
	v10 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_pathOf(v6)
	v17 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_page(v10, requests)
	status := v17.item0
	body := v17.item1
	raised1_value, raised1_error, raised1_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_sendTo("HTTP/1.1 " + status + "\x0d\x0aContent-Type: text/plain\x0d\x0aConnection: close\x0d\x0a\x0d\x0a" + body, Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571{read: conn.read})
	_, _ = raised1_value, raised1_error
	if raised1_failed {
		v35 := *conn.read
		if conn.restore != nil {
			conn.restore(conn.context, v35)
		} else {
		}
		return Unit{}, raised1_error, true
	}
	v36 := *conn.read
	if conn.restore != nil {
		conn.restore(conn.context, v36)
	} else {
	}
	return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_afterMethod(chars List_Char) List_Char {
	for {
		var v5 List_Char
		if chars.tag == List_Char_nil {
			v5 = List_Char{tag: List_Char_nil, v0: Unit{}}
		} else if chars.tag == List_Char_cons && (*chars.v1).item0 == ' ' {
			v8 := *chars.v1
			v5 = v8.item1
		} else if chars.tag == List_Char_cons {
			v13 := *chars.v1
			rest_2 := v13.item1
			chars = rest_2
			continue
		} else {
			panic("unmatched case")
		}
		return v5
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_serve_closure(environment any) Unit {
	v0 := environment.(*Environment_Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Ft_a19a9a285f).capture0
	v1 := environment.(*Environment_Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Ft_a19a9a285f).capture1
	v4 := Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}
	v5 := false
	_ = v4
	caught2: for {
		v14 := *v0.read
		v15 := Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571{read: &v14}
		v15.restore = func(_ any, replacement _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808) Unit {
			v16 := replacement
			if v0.restore != nil {
				v0.restore(v0.context, v16)
			} else {
				*v0.read = replacement
			}
			return Unit{}
		}
		raised3_value, raised3_error, raised3_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_handle(v1, v15)
		_, _ = raised3_value, raised3_error
		if raised3_failed {
			v4 = raised3_error
			v5 = true
			break caught2
		}
		break caught2
	}
	if v5 {
		error := v4
		_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_report(error)
	}
	return Unit{}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_worker(jobs int64) Unit {
	for {
		job := hostChanRecv[Callable__to_Unit_a6bc65a9ae](jobs)
		job.invoke0(job.environment)
		continue
		return Unit{}
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_art(y int64) string {
	var v11 string
	if y >= int64(24) {
		v11 = ""
	} else {
		v22 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_artRow(int64(0), y)
		v35 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_art(y + int64(1))
		v11 = v22 + "\x0a" + v35
	}
	return v11
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_startWorkers_closure(environment any) Unit {
	v0 := environment.(*Environment_int64_62011fd630).capture0
	_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_worker(v0)
	return Unit{}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_glyph(steps int64) string {
	var v11 string
	if steps >= int64(30) {
		v11 = "#"
	} else {
		var v25 string
		if steps >= int64(12) {
			v25 = "+"
		} else {
			var v39 string
			if steps >= int64(5) {
				v39 = "."
			} else {
				v39 = " "
			}
			v25 = v39
		}
		v11 = v25
	}
	return v11
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_page(path string, requests int64) Tuple_String_String {
	var v5 string
	var v6 string
	switch path {
	case "/":
		v5 = "200 OK"
		v6 = "hello from laminar\x0a"
	case "/count":
		v19 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_nextRequest(requests)
		v5 = "200 OK"
		v6 = "request number " + strconv.FormatInt(v19, 10) + "\x0a"
	case "/mandelbrot":
		v30 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_art(int64(0))
		v5 = "200 OK"
		v6 = v30
	case "/slow":
		hostSleep(int64(1000))
		v5 = "200 OK"
		v6 = "that took a second, and nobody waited for it\x0a"
	default:
		v5 = "404 Not Found"
		v6 = "no page at " + path + "\x0a"
	}
	return Tuple_String_String{item0: v5, item1: v6}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_nextRequest(requests int64) int64 {
	reply := hostChanNew()
	hostChanSend(requests, reply)
	return hostChanRecv[int64](reply)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_pathOf(request string) string {
	v11 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_afterMethod(char_list_List_Char(request))
	return _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_untilSpace(v11)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_escape(cr float64, ci float64, zr float64, zi float64, n int64) int64 {
	for {
		var v11 bool
		if n >= int64(40) {
			v11 = true
		} else {
			v11 = zr * zr + zi * zi > 4.0
		}
		var v50 int64
		if v11 {
			v50 = n
		} else {
			zr, zi, n = zr * zr - zi * zi + cr, 2.0 * zr * zi + ci, n + int64(1)
			continue
		}
		return v50
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_sendTo(text string, conn Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571) (Unit, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	v4 := *conn.read
	switch v4.tag {
	case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_Conn:
		fd := (*conn.read).v0
		raised4_value, raised4_error, raised4_failed := native4(nil, fd, text)
		_, _ = raised4_value, raised4_error
		if raised4_failed {
			return Unit{}, raised4_error, true
		}
	}
	return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_connection(listener int64) (Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	raised5_value, raised5_error, raised5_failed := native5(nil, listener)
	_, _ = raised5_value, raised5_error
	if raised5_failed {
		return Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571{}, raised5_error, true
	}
	v6 := raised5_value
	v10 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808{tag: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_Conn, v0: v6}
	v11 := Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571{read: &v10}
	v11.restore = func(_ any, replacement _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808) Unit {
		conn := replacement
		switch conn.tag {
		case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_Conn:
			v14 := conn.v0
			v16 := Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}
			v17 := false
			_ = v16
			caught6: for {
				raised7_value, raised7_error, raised7_failed := native1(nil, v14)
				_, _ = raised7_value, raised7_error
				if raised7_failed {
					v16 = raised7_error
					v17 = true
					break caught6
				}
				break caught6
			}
			if v17 {
				error := v16
				_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_report(error)
			}
		}
		return Unit{}
	}
	return v11, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func closure(environment any) Unit {
	v0 := environment.(*Environment_int64_f78d4ec1e1).capture0
	_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_counter(v0, int64(0))
	return Unit{}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_artRow(x int64, y int64) string {
	var v11 string
	if x >= int64(64) {
		v11 = ""
	} else {
		steps := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_escape((laminarFloat(x)) * 0.046875 - 2.2, 1.2 - (laminarFloat(y)) * 0.1, 0.0, 0.0, int64(0))
		v74 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_glyph(steps)
		v91 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_artRow(x + int64(1), y)
		v11 = v74 + v91
	}
	return v11
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_report(error Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String) Unit {
	v1 := Union_IoError_Tuple_String_String_String{}
	v2 := false
	_ = v1
	caught8: for {
		switch error.tag {
		case Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError:
			v9 := error.v1
			operation := v9.item1
			resource := v9.item2
			message := v9.item0
			raised9_value, raised9_error, raised9_failed := native2(nil, operation + " " + resource + ": " + message)
			_, _ = raised9_value, raised9_error
			if raised9_failed {
				v1 = raised9_error
				v2 = true
				break caught8
			}
		case Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle:
			v28 := error.v0
			operation_2 := v28.item1
			handle := v28.item0
			raised10_value, raised10_error, raised10_failed := native2(nil, operation_2 + ": invalid handle " + strconv.FormatInt(handle, 10))
			_, _ = raised10_value, raised10_error
			if raised10_failed {
				v1 = raised10_error
				v2 = true
				break caught8
			}
		}
		break caught8
	}
	if v2 {
		switch v1.tag {
		case Union_IoError_Tuple_String_String_String_IoError:
		}
	}
	return Unit{}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_untilSpace(chars List_Char) string {
	var v5 string
	if chars.tag == List_Char_nil {
		v5 = ""
	} else if chars.tag == List_Char_cons && (*chars.v1).item0 == ' ' {
		v5 = ""
	} else if chars.tag == List_Char_cons && (*chars.v1).item0 == rune(0xD) {
		v5 = ""
	} else if chars.tag == List_Char_cons && (*chars.v1).item0 == rune(0xA) {
		v5 = ""
	} else if chars.tag == List_Char_cons {
		v18 := *chars.v1
		c := v18.item0
		rest := v18.item1
		v29 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_untilSpace(rest)
		v5 = string(c) + v29
	} else {
		panic("unmatched case")
	}
	return v5
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_recvFrom(conn Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571) (string, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	v4 := *conn.read
	var v5 string
	switch v4.tag {
	case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_Conn:
		fd := (*conn.read).v0
		raised11_value, raised11_error, raised11_failed := native0(nil, fd)
		_, _ = raised11_value, raised11_error
		if raised11_failed {
			return "", raised11_error, true
		}
		v5 = raised11_value
	}
	return v5, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_counter(requests int64, count int64) Unit {
	for {
		reply := hostChanRecv[int64](requests)
		hostChanSend(reply, count + int64(1))
		count = count + int64(1)
		continue
		return Unit{}
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_startWorkers(count int64, jobs int64) Unit {
	for {
		if (count == int64(0)) {
		} else {
			v20 := Callable__to_Unit_a6bc65a9ae{environment: &Environment_int64_62011fd630{capture0: jobs }, invoke0: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_startWorkers_closure}
			go func() { _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_startWorkers_closure(v20.environment) }()
			count = count - int64(1)
			continue
		}
		return Unit{}
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_serve(listener int64, requests int64, jobs int64) (Unit, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	for {
		raised12_value, raised12_error, raised12_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_connection(listener)
		_, _ = raised12_value, raised12_error
		if raised12_failed {
			return Unit{}, raised12_error, true
		}
		v6 := raised12_value
		v21 := *v6.read
		v22 := Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_fff3a7a571{read: &v21}
		v22.restore = func(_ any, replacement _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fse_45973aa808) Unit {
			v23 := replacement
			if v6.restore != nil {
				v6.restore(v6.context, v23)
			} else {
				*v6.read = replacement
			}
			return Unit{}
		}
		v20 := Callable__to_Unit_a6bc65a9ae{environment: &Environment_Lens__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Ft_a19a9a285f{capture0: v22, capture1: requests }, invoke0: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_serve_closure}
		hostChanSend(jobs, v20)
		continue
		return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
	}
}

func entry() Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469 {
	v1 := Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String{}
	v2 := false
	_ = v1
	var v75 Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469
	caught14: for {
		raised15_value, raised15_error, raised15_failed := native3(nil, int64(8080))
		_, _ = raised15_value, raised15_error
		if raised15_failed {
			v1 = convertError0(raised15_error)
			v2 = true
			break caught14
		}
		listener := raised15_value
		requests := hostChanNew()
		jobs := hostChanNew()
		raised16_value, raised16_error, raised16_failed := native2(nil, "listening on http://localhost:8080 with 8 workers")
		_, _ = raised16_value, raised16_error
		if raised16_failed {
			v1 = convertError1(raised16_error)
			v2 = true
			break caught14
		}
		v30 := Callable__to_Unit_a6bc65a9ae{environment: &Environment_int64_f78d4ec1e1{capture0: requests }, invoke0: closure}
		go func() { closure(v30.environment) }()
		_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_startWorkers(int64(8), jobs)
		raised17_value, raised17_error, raised17_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fserver_u2d_workers_u25_2Elm_u40_serve(listener, requests, jobs)
		_, _ = raised17_value, raised17_error
		if raised17_failed {
			v1 = convertError2(raised17_error)
			v2 = true
			break caught14
		}
		v75 = Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469{tag: Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469_Completed, v0: Unit{}}
		break caught14
	}
	if v2 {
		var v69 Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469
		error := v1
		v69 = Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469{tag: Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469_Failed, v1: error}
		v75 = v69
	}
	return v75
}

func printInt(x int64) {
	fmt.Print(x)
}

func hostRegister(object any) int64 {
	hostMu.Lock()
	defer hostMu.Unlock()
	hostNext++
	hostObjects[hostNext] = object
	return hostNext
}

func hostLookup(handle int64) any {
	hostMu.Lock()
	defer hostMu.Unlock()
	return hostObjects[handle]
}

func native0(environment any, arg0 int64) (string, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	connection, valid := hostLookup(arg0).(net.Conn)
	if !valid {
		return "", Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle, v0: Tuple_Int_String{item0: arg0, item1: "recv"}}, true
	}
	buffer := make([]byte, 8192)
	n, err := connection.Read(buffer)
	if n == 0 && err != nil && err != io.EOF {
		return "", Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: err.Error(), item1: "recv", item2: strconv.FormatInt(arg0, 10)}}, true
	}
	return string(buffer[:n]), Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func native1(environment any, arg0 int64) (Unit, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	hostMu.Lock()
	object := hostObjects[arg0]
	if object == nil {
		hostMu.Unlock()
		return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
	}
	closer, valid := object.(interface { Close() error })
	if !valid {
		hostMu.Unlock()
		return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle, v0: Tuple_Int_String{item0: arg0, item1: "closeHandle"}}, true
	}
	delete(hostObjects, arg0)
	hostMu.Unlock()
	err := closer.Close()
	if err != nil {
		return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: err.Error(), item1: "closeHandle", item2: strconv.FormatInt(arg0, 10)}}, true
	}
	return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func native2(environment any, arg0 string) (Unit, Union_IoError_Tuple_String_String_String, bool) {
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

func native3(environment any, arg0 int64) (int64, Union_InvalidPort_IoError_Int_Tuple_String_String_String, bool) {
	if arg0 < 0 || arg0 >= 65536 {
		return int64(0), Union_InvalidPort_IoError_Int_Tuple_String_String_String{tag: Union_InvalidPort_IoError_Int_Tuple_String_String_String_InvalidPort, v0: arg0}, true
	}
	listener, err := net.Listen("tcp", ":"+strconv.FormatInt(arg0, 10))
	if err != nil {
		return int64(0), Union_InvalidPort_IoError_Int_Tuple_String_String_String{tag: Union_InvalidPort_IoError_Int_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: err.Error(), item1: "listen", item2: strconv.FormatInt(arg0, 10)}}, true
	}
	return hostRegister(listener), Union_InvalidPort_IoError_Int_Tuple_String_String_String{}, false
}

func native4(environment any, arg0 int64, arg1 string) (Unit, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	connection, valid := hostLookup(arg0).(net.Conn)
	if !valid {
		return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle, v0: Tuple_Int_String{item0: arg0, item1: "send"}}, true
	}
	remaining := []byte(arg1)
	for len(remaining) > 0 {
		n, err := connection.Write(remaining)
		if err != nil {
			return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: err.Error(), item1: "send", item2: strconv.FormatInt(arg0, 10)}}, true
		}
		if n == 0 {
			return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: io.ErrNoProgress.Error(), item1: "send", item2: strconv.FormatInt(arg0, 10)}}, true
		}
		remaining = remaining[n:]
	}
	return Unit{}, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func native5(environment any, arg0 int64) (int64, Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String, bool) {
	listener, valid := hostLookup(arg0).(net.Listener)
	if !valid {
		return int64(0), Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle, v0: Tuple_Int_String{item0: arg0, item1: "accept"}}, true
	}
	connection, err := listener.Accept()
	if err != nil {
		return int64(0), Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{tag: Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError, v1: Tuple_String_String_String{item0: err.Error(), item1: "accept", item2: strconv.FormatInt(arg0, 10)}}, true
	}
	return hostRegister(connection), Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String{}, false
}

func hostChanRecv[T any](handle int64) T {
	channel, ok := hostLookup(handle).(chan any)
	if !ok {
		panic("not a channel handle")
	}
	return (<-channel).(T)
}

func hostSleep(milliseconds int64) Unit {
	time.Sleep(time.Duration(milliseconds) * time.Millisecond)
	return Unit{}
}

func hostChanNew() int64 {
	return hostRegister(make(chan any))
}

func hostChanSend(handle int64, value any) Unit {
	channel, ok := hostLookup(handle).(chan any)
	if !ok {
		panic("not a channel handle")
	}
	channel <- value
	return Unit{}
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

func laminarFloat(x int64) float64 {
	return float64(x)
}

func convertError0(from Union_InvalidPort_IoError_Int_Tuple_String_String_String) Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String {
	if from.tag == Union_InvalidPort_IoError_Int_Tuple_String_String_String_InvalidPort {
		return Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String{tag: Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_InvalidPort, v1: from.v0}
	}
	if from.tag == Union_InvalidPort_IoError_Int_Tuple_String_String_String_IoError {
		return Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String{tag: Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_IoError, v2: from.v1}
	}
	panic("unmatched case")
}

func convertError1(from Union_IoError_Tuple_String_String_String) Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String{tag: Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_IoError, v2: from.v0}
	}
	panic("unmatched case")
}

func convertError2(from Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String) Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String {
	if from.tag == Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_InvalidHandle {
		return Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String{tag: Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_InvalidHandle, v0: from.v0}
	}
	if from.tag == Union_InvalidHandle_IoError_Tuple_Int_String_Tuple_String_String_String_IoError {
		return Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String{tag: Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_IoError, v2: from.v1}
	}
	panic("unmatched case")
}

func print_Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String(value Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String) {
	if value.tag == Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_InvalidHandle {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"InvalidHandle\",\"items\":[")
		fmt.Print("[")
		printInt(value.v0.item0)
		fmt.Print(",")
		printString(value.v0.item1)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_InvalidPort {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"InvalidPort\",\"items\":[")
		printInt(value.v1)
		fmt.Print("]}")
	} else if value.tag == Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String_IoError {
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

func print_Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469(value Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469) {
	if value.tag == Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		fmt.Print("null")
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		print_Union_InvalidHandle_InvalidPort_IoError_Tuple_Int_String_Int_Tuple_String_String_String(value.v1)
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
	print_Union_Completed_Failed_Unit_Union_InvalidHandle_InvalidPort_IoError_Tu_5d15e73469(result0)
	fmt.Println()
}
