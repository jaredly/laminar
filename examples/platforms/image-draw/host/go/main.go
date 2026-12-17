// Native image-draw host.
//
// argv[1..] is forwarded to RunArgs as one NUL-separated string; a NUL byte cannot occur inside
// a Go argument, so this loses nothing. Canvases live behind integer handles in a host-owned
// table. PutPixel checks coordinates and returns the checked `OutOfBounds` error; Present writes
// the raw RGBA buffer. Release deletes the entry once, and run verifies allocation/release parity.
//
// Output policy: Present writes a deterministic PNG (8-bit RGBA, filter-0 rows, uncompressed
// "stored" deflate blocks, so no compression library is needed) to LAMINAR_IMAGE_OUTPUT when
// that variable is set; the C host emits byte-identical files, so conformance tests compare one
// hash. Without the variable the image goes to the terminal as base64 (iTerm2 inline protocol).
package main

import (
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"os"
	"strings"

	"imagedraw/laminar_generated/bindings"
)

type rgb = bindings.Lm_e3b365e75d0f0ab84e665918972c8b8c0e59177c507d1427c3ec9a5150914011
type point = bindings.Lm_486ecee6cb8b71c75ba674ab974a6bdb3f94d607d74af8f01e9bde5b8ff94600
type size = bindings.Lm_018aa5ae98cc0fdd10255a2f78505fce3ade4fd54125bc7f2e0069a9713da4d9
type boundsError = bindings.LmE_c342f1a916144445b767507cdc79d9443a3b44feef70451a64ba53d224d646b8

// canvasToPNG encodes the canvas as a deterministic PNG: 8-bit RGBA, filter-0 rows and
// uncompressed "stored" deflate blocks, so no compression library is needed and the C host can
// emit byte-identical files. Conformance tests compare one hash per configuration.
func canvasToPNG(c *image.NRGBA) []byte {
	bounds := c.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	raw := make([]byte, 0, height*(1+width*4))
	for y := 0; y < height; y++ {
		raw = append(raw, 0) // filter: none
		for x := 0; x < width; x++ {
			pixel := c.NRGBAAt(bounds.Min.X+x, bounds.Min.Y+y)
			raw = append(raw, pixel.R, pixel.G, pixel.B, pixel.A)
		}
	}
	blocks := (len(raw) + 65534) / 65535
	if blocks == 0 {
		blocks = 1
	}
	zlib := make([]byte, 0, 2+blocks*5+len(raw)+4)
	zlib = append(zlib, 0x78, 0x01)
	done := 0
	for block := 0; block < blocks; block++ {
		take := len(raw) - done
		if take > 65535 {
			take = 65535
		}
		// One header byte: BFINAL, then BTYPE=00 (stored). LEN and NLEN are little-endian u16.
		final := byte(0)
		if done+take >= len(raw) {
			final = 1
		}
		zlib = append(zlib, final)
		var length [2]byte
		binary.LittleEndian.PutUint16(length[:], uint16(take))
		zlib = append(zlib, length[:]...)
		binary.LittleEndian.PutUint16(length[:], ^uint16(take))
		zlib = append(zlib, length[:]...)
		zlib = append(zlib, raw[done:done+take]...)
		done += take
	}
	var trailer [4]byte
	binary.BigEndian.PutUint32(trailer[:], adler32(raw))
	zlib = append(zlib, trailer[:]...)

	chunk := func(typ string, data []byte) []byte {
		out := make([]byte, 0, 12+len(data))
		var size [4]byte
		binary.BigEndian.PutUint32(size[:], uint32(len(data)))
		out = append(out, size[:]...)
		out = append(out, typ...)
		out = append(out, data...)
		var checksum [4]byte
		binary.BigEndian.PutUint32(checksum[:], crc32.ChecksumIEEE(out[4:]))
		out = append(out, checksum[:]...)
		return out
	}
	header := make([]byte, 13)
	binary.BigEndian.PutUint32(header[0:], uint32(width))
	binary.BigEndian.PutUint32(header[4:], uint32(height))
	header[8], header[9], header[10], header[11], header[12] = 8, 6, 0, 0, 0
	encoded := append([]byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}, chunk("IHDR", header)...)
	encoded = append(encoded, chunk("IDAT", zlib)...)
	encoded = append(encoded, chunk("IEND", nil)...)
	return encoded
}

// adler32 matches the zlib Adler-32 checksum used by the PNG IDAT stream.
func adler32(data []byte) uint32 {
	const base = 65521
	a, b := uint32(1), uint32(0)
	for _, value := range data {
		a = (a + uint32(value)) % base
		b = (b + a) % base
	}
	return b<<16 | a
}

type Host struct {
	next      uint64
	canvases  map[uint64]*image.NRGBA
	allocated int
	released  int
}

func fatal(code, message string) *bindings.Fatal {
	return &bindings.Fatal{Code: code, Message: message}
}

func (h *Host) Bounds(handle uint64) bindings.LmBoundsOutcome {
	c := h.canvases[handle]
	if c == nil {
		return bindings.LmBoundsOutcome{
			Status:  bindings.StatusFatal,
			Failure: fatal("invalid-value", "unknown canvas handle"),
		}
	}
	return bindings.LmBoundsOutcome{
		Status: bindings.StatusOk,
		Value:  size{F_7769647468: int64(c.Bounds().Dx()), F_686569676874: int64(c.Bounds().Dy())},
	}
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
		if _, err := f.Write(canvasToPNG(c)); err != nil {
			f.Close()
			return bindings.LmPresentOutcome{
				Status:  bindings.StatusFatal,
				Failure: fatal("output", "failed to write the image"),
			}
		}
		if err := f.Close(); err != nil {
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
