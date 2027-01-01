#!/bin/bash
# These are the checked-in standalone compiler demonstrations, not application builds.
set -e
for output in examples/emitted/*.lm.ts; do
    name=$(basename "${output%.ts}")
    source=$(ls examples/language/"$name" examples/pure/"$name" 2>/dev/null || true)
    printf '%s\n' "$source"
    bun cli/laminar.ts emit "$source" --platform examples/platforms/test-platform --target ts --runtime ../../src/backends/ts/ -o "$output"
    bun cli/laminar.ts emit "$source" --platform examples/platforms/test-platform --target native -o "${output%.ts}.c"
    mkdir -p "${output%.ts}.go"
    bun cli/laminar.ts emit "$source" --platform examples/platforms/test-platform --target go -o "${output%.ts}.go/main.go"
done
