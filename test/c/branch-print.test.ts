import { it, expect } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/concrete-ir/lower-concrete.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { emitC } from '../../src/backends/c/emit.ts';
import { printConcreteProgram } from '../../src/concrete-ir/print-concrete.ts';
function program() {
    const p = typedProgram(
        '{let x = 1\n let spare = 2\n {let f = ~{match false {true -> {spare\n x}; false -> x}}\n f := true}\n spare := 3\n (x, spare)}',
    );
    return compileConcreteProgram(p, wasm32Emscripten('test'), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]);
}

it('prints complete selected-branch C', () => {
    expect(emitC(program())).toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Tuple_Bool_Int Tuple_Bool_Int;
typedef struct Unit Unit;
struct Tuple_Bool_Int { bool item0; int64_t item1; };
struct Unit { unsigned char inhabitant; };
static size_t live_contexts = 0;
Tuple_Bool_Int entry(void *environment);
void print_int(int64_t value);
Tuple_Bool_Int entry(void *environment) {
    (void)environment;
    int64_t v0 = 1;
    int v6 = 0;
    int64_t v7 = 0;
    (void)v7;
    if (false) {
        v6 = 0;
        v7 = v0;
    }
    else {
        v6 = 1;
        v7 = v0;
    }
    if (v6 == 0) {
    }
    else if (v6 == 1) {
    }
    else {
        abort();
    }
    return (Tuple_Bool_Int){true, 3};
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Tuple_Bool_Int result0 = entry(NULL);
    (void)result0;
    putchar('[');
    fputs(result0.item0 ? "true" : "false", stdout);
    putchar(',');
    print_int(result0.item1);
    putchar(']');
    putchar('\\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
`);
});

it('prints complete selected-branch concrete IR', () => {
    expect(printConcreteProgram(program())).toBe(`concrete-ir 1
target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
toolchain emscripten "test" features ()
entries (entry0)
forward {
    layouts (L0, L3, L4, L1, L5, L2)
    abis (abi0, abi1, abi2)
    code (entry0)
}
layouts {
    L0 = record thin {
        read: ptr<L2>
        replacement: ptr<L1>
        restore: code<abi2>
        context: ptr<void>
    }
    L1 = bool
    L2 = i64
    L3 = record {
        item0: L1
        item1: L2
    }
    L4 = unit
    L5 = record thin {
        read: ptr<L4>
        replacement: ptr<L2>
        restore: code<abi1>
        context: ptr<void>
    }
}
abis {
    abi0 = (env: ptr<void>) -> L3
    abi1 = (env: ptr<void>, L2) -> L4
    abi2 = (env: ptr<void>, L1) -> L4
}
wrappers {}
callables {}
fn entry0() : abi0 env L4 {
    %0: L2 = 1
    %1: L3 = scope {
        bind $x = %0
        %2: L2 = 2
        %3: L3 = scope {
            bind $spare = %2
            %4: L1 = false
            %5: L0 = match %4 selected-focus(thin, thin) -> thin {
                true -> {
                    %6: L2 = move $spare
                    %7: L0 = scope {
                        bind _ = %6
                        %8: L0 = acquire $x
                        return %8 : L0
                    }
                    return %7 : L0
                }
                false -> setup {drop $spare} {
                    %9: L0 = acquire $x
                    return %9 : L0
                }
            }
            %10: L2 = scope {
                borrow loan0 = %5
                %11: L0 = acquire $p0@loan0
                %12: L1 = true
                %13: L2 = swap(%11, %12)
                return %13 : L2
                cleanup {release loan0}
            }
            %14: L3 = scope {
                bind _ = %10
                %15: L5 = acquire $spare
                %16: L2 = 3
                %17: L4 = swap(%15, %16)
                %18: L3 = scope {
                    bind _ = %17
                    %19: L1 = move $x
                    %20: L2 = move $spare
                    %21: L3 = (%19, %20)
                    return %21 : L3
                }
                return %18 : L3
            }
            return %14 : L3
            cleanup {drop $spare}
        }
        return %3 : L3
        cleanup {drop $x}
    }
    return %1 : L3
}`);
});
