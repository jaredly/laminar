#!/bin/bash
for i in examples/*.lm; do
    # Programs that name a platform build into an artifact directory; their outputs are not committed.
    if grep -q '^app ' $i; then continue; fi
    echo $i
    rm -f $i.ts
    bun cli/laminar.ts emit $i --target ts --runtime ../src/backends/ts/ -o $i.ts
    bun cli/laminar.ts emit $i --target native -o $i.c
    rm -rf $i.go
    mkdir $i.go
    bun cli/laminar.ts emit $i --target go -o $i.go/main.go
done
