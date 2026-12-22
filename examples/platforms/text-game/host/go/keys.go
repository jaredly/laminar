package main

// The key decoder mirrors src/hot/timed-input.ts exactly: the same CSI tables, pending-buffer
// rule, unknown-sequence drops and control-byte drops. It is kept in agreement by conformance
// tests against the shared decode vectors; the assembly stages only this adapter directory, so
// the Go host cannot import the TypeScript reader.

var csiLetterKeys = map[byte]string{
	0x41: "ArrowUp",
	0x42: "ArrowDown",
	0x43: "ArrowRight",
	0x44: "ArrowLeft",
	0x48: "Home",
	0x46: "End",
}

var csiTildeKeys = map[string]string{
	"1": "Home",
	"3": "Delete",
	"4": "End",
	"5": "PageUp",
	"6": "PageDown",
}

// decodeKeys decodes complete key events from the front of bytes, leaving an incomplete escape
// sequence pending. Printable ASCII is itself, CR is Enter, tab is Tab, DEL and BS are Backspace,
// a lone ESC is Escape, and the common CSI sequences are named. Any other escape sequence is
// unknown and dropped; control bytes other than the table above are dropped too.
func decodeKeys(bytes []byte) ([]string, []byte) {
	keys := []string{}
	index := 0
	for index < len(bytes) {
		b := bytes[index]
		if b == 0x1b {
			if index+1 >= len(bytes) {
				break // a lone ESC, or the start of a sequence
			}
			if bytes[index+1] != 0x5b {
				// Not a CSI sequence: the ESC is Escape and the next byte stands on its own.
				keys = append(keys, "Escape")
				index++
				continue
			}
			// CSI: the first final byte in 0x40..0x7e ends it, after any parameter bytes.
			final := index + 2
			for final < len(bytes) {
				candidate := bytes[final]
				if candidate >= 0x40 && candidate <= 0x7e {
					break
				}
				final++
			}
			if final >= len(bytes) {
				break // incomplete; keep it pending
			}
			terminator := bytes[final]
			parameters := bytes[index+2 : final]
			if len(parameters) == 0 {
				if named, ok := csiLetterKeys[terminator]; ok {
					keys = append(keys, named)
				}
			} else if terminator == 0x7e && len(parameters) <= 4 {
				if named, ok := csiTildeKeys[string(parameters)]; ok {
					keys = append(keys, named)
				}
			}
			// Any other sequence is unknown and dropped whole.
			index = final + 1
			continue
		}
		switch {
		case b == 0x0d:
			keys = append(keys, "Enter")
		case b == 0x09:
			keys = append(keys, "Tab")
		case b == 0x7f || b == 0x08:
			keys = append(keys, "Backspace")
		case b >= 0x20 && b <= 0x7e:
			keys = append(keys, string([]byte{b}))
		}
		index++
	}
	pending := append([]byte(nil), bytes[index:]...)
	return keys, pending
}
