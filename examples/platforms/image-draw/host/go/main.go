// Native image-draw host.
//
// argv[1..] is forwarded to RunArgs as one NUL-separated string; a NUL byte cannot occur inside
// a Go argument, so this loses nothing. Canvases live behind integer handles in a host-owned
// table. PutPixel checks coordinates and returns the checked `OutOfBounds` error; Present writes
// the raw RGBA buffer. Release deletes the entry once, and run verifies allocation/release parity.
//
// Output policy: Present writes the raw `width * height * 4` RGBA buffer to LAMINAR_IMAGE_OUTPUT
// when set, otherwise to stdout. The platform fixes the canvas at 32 x 24 (3072 bytes).
package main

import (
	"fmt"
	"os"
	"strings"
	"image"
	"image/color"
	"image/png"
	"encoding/base64"

	"imagedraw/laminar_generated/bindings"
)

type rgb = bindings.Lm_e3b365e75d0f0ab84e665918972c8b8c0e59177c507d1427c3ec9a5150914011
type point = bindings.Lm_486ecee6cb8b71c75ba674ab974a6bdb3f94d607d74af8f01e9bde5b8ff94600
type boundsError = bindings.LmE_c342f1a916144445b767507cdc79d9443a3b44feef70451a64ba53d224d646b8

type Host struct {
	next      uint64
	canvases  map[uint64]*image.NRGBA
	allocated int
	released  int
}

func fatal(code, message string) *bindings.Fatal {
	return &bindings.Fatal{Code: code, Message: message}
}

func (h *Host) Create(width, height int64) bindings.LmCreateOutcome {
	if width <= 0 || height <= 0 || width > 4096 || height > 4096 {
		return bindings.LmCreateOutcome{
			Status:  bindings.StatusFatal,
			Failure: fatal("invalid-value", "canvas dimensions must be positive"),
		}
	}
	h.next++
	h.canvases[h.next] = image.NewNRGBA(image.Rect(0, 0, int(width), int(height)))
	// {
	// 	width:  int(width),
	// 	height: int(height),
	// 	pixels: make([]byte, int(width)*int(height)*4),
	// }
	h.allocated++
	return bindings.LmCreateOutcome{Status: bindings.StatusOk, Value: h.next}
}

func (h *Host) PutPixel(handle uint64, x, y int64, rgb rgb) bindings.LmPutPixelOutcome {
	c := h.canvases[handle]
	if c == nil {
		return bindings.LmPutPixelOutcome{
			Status:  bindings.StatusFatal,
			Failure: fatal("invalid-value", "unknown canvas handle"),
		}
	}
	if x < 0 || y < 0 || x >= int64(c.Bounds().Dx()) || y >= int64(c.Bounds().Dy()) {
		return bindings.LmPutPixelOutcome{
			Status: bindings.StatusDeclaredError,
			Error: boundsError{
				Case: 1, // OutOfBounds
				C1V0: point{F_78: x, F_79: y},
			},
		}
	}
	c.Set(int(x), int(y), color.NRGBA{
		R: rgb.F_72,
		G: rgb.F_67,
		B: rgb.F_62,
		A: rgb.F_61,
	})
	return bindings.LmPutPixelOutcome{Status: bindings.StatusOk}
}

func (h *Host) Present(handle uint64) bindings.LmPresentOutcome {
	c := h.canvases[handle]
	if c == nil {
		return bindings.LmPresentOutcome{
			Status:  bindings.StatusFatal,
			Failure: fatal("invalid-value", "unknown canvas handle"),
		}
	}
	if path := os.Getenv("LAMINAR_IMAGE_OUTPUT"); path != "" {
		f, err := os.Create(path)
		if err != nil {
			return bindings.LmPresentOutcome{
				Status:  bindings.StatusFatal,
				Failure: fatal("output", "failed to create the file"),
			}
		}
		if err := png.Encode(f, c); err != nil {
			return bindings.LmPresentOutcome{
				Status:  bindings.StatusFatal,
				Failure: fatal("output", "failed to write the image"),
			}
		}
		return bindings.LmPresentOutcome{Status: bindings.StatusOk}
	}
	// iTerm2 image encoding
	fmt.Print("\033]1337;File=inline=1:")
	encoder := base64.NewEncoder(base64.StdEncoding, os.Stdout)
	png.Encode(encoder, c)
	encoder.Close()
	fmt.Print("\007\n")
	return bindings.LmPresentOutcome{Status: bindings.StatusOk}
}

func (h *Host) Release(handle uint64) bindings.LmReleaseOutcome {
	if h.canvases[handle] == nil {
		return bindings.LmReleaseOutcome{
			Status:  bindings.StatusFatal,
			Failure: fatal("invalid-value", "unknown canvas handle"),
		}
	}
	delete(h.canvases, handle)
	h.released++
	return bindings.LmReleaseOutcome{Status: bindings.StatusOk}
}

func (h *Host) Report(message string) bindings.LmReportOutcome {
	fmt.Fprintln(os.Stderr, message)
	return bindings.LmReportOutcome{Status: bindings.StatusOk}
}

func run() int {
	host := &Host{canvases: map[uint64]*image.NRGBA{}}
	instance, failure := bindings.New(host)
	if failure != nil {
		return 70
	}
	joined := strings.Join(os.Args[1:], "\x00")
	out := instance.RunArgs(bindings.LmRunArgsArgs{A0: joined})
	destroyed := instance.Destroy()
	if out.Status != bindings.StatusOk || destroyed != nil {
		return 70
	}
	if host.allocated != host.released {
		return 71
	}
	return int(out.Value)
}

func main() { os.Exit(run()) }
