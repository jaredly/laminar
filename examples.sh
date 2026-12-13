#!/bin/bash
# These are the checked-in standalone compiler demonstrations, not application builds.
set -e
for output in examples/*.lm.ts; do
    source=${output%.ts}
    printf '%s\n' "$source"
    bun cli/laminar.ts emit "$source" --no-default-platform --target ts --runtime ../src/backends/ts/ -o "$output"
    bun cli/laminar.ts emit "$source" --no-default-platform --target native -o "$source.c"
    mkdir -p "$source.go"
    bun cli/laminar.ts emit "$source" --no-default-platform --target go -o "$source.go/main.go"
done
