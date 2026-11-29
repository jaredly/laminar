import { it, expect } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/lower-concrete.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { emitC } from '../../src/c/emit.ts';
import { printConcreteProgram } from '../../src/print-concrete.ts';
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
typedef struct Unit Unit;
typedef struct Tuple_Bool_Float Tuple_Bool_Float;
struct Unit { unsigned char inhabitant; };
struct Tuple_Bool_Float { bool item0; double item1; };
static size_t live_contexts = 0;
Tuple_Bool_Float entry(void *environment);
void print_number(double x);
Tuple_Bool_Float entry(void *environment) {
    (void)environment;
    double v0 = 1;
    int v6 = 0;
    double v7 = 0;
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
    return (Tuple_Bool_Float){true, 3};
}
void print_number(double x) {
    if (isnan(x)) {
        fputs("{\\"number\\":\\"NaN\\"}", stdout);
    }
    else if (isinf(x)) {
        fputs(x < 0 ? "{\\"number\\":\\"-Infinity\\"}" : "{\\"number\\":\\"Infinity\\"}", stdout);
    }
    else if (x == 0 && signbit(x)) {
        fputs("{\\"number\\":\\"-0\\"}", stdout);
    }
    else {
        printf("%.17g", x);
    }
}
int main(void) {
    Tuple_Bool_Float result0 = entry(NULL);
    (void)result0;
    putchar('[');
    fputs(result0.item0 ? "true" : "false", stdout);
    putchar(',');
    print_number(result0.item1);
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
    layouts (L0, L1, L2, L3, L4, L5)
    abis (abi0, abi1, abi2)
    code (entry0)
}
layouts {
    L0 = f64
    L1 = record thin {
        read: ptr<L2>
        replacement: ptr<L0>
        restore: code<abi0>
        context: ptr<void>
    }
    L2 = unit
    L3 = bool
    L4 = record {
        item0: L3
        item1: L0
    }
    L5 = record thin {
        read: ptr<L0>
        replacement: ptr<L3>
        restore: code<abi2>
        context: ptr<void>
    }
}
abis {
    abi0 = (env: ptr<void>, L0) -> L2
    abi1 = (env: ptr<void>) -> L4
    abi2 = (env: ptr<void>, L3) -> L2
}
wrappers {}
callables {}
fn entry0() : abi1 env L2 {
    %0: L0 = 1
    %1: L4 = scope {
        bind $x = %0
        %2: L0 = 2
        %3: L4 = scope {
            bind $spare = %2
            %4: L3 = false
            %5: L5 = match %4 selected-focus(thin, thin) -> thin {
                true -> {
                    %6: L0 = move $spare
                    %7: L5 = scope {
                        bind _ = %6
                        %8: L5 = acquire $x
                        return %8 : L5
                    }
                    return %7 : L5
                }
                false -> setup {drop $spare} {
                    %9: L5 = acquire $x
                    return %9 : L5
                }
            }
            %10: L0 = scope {
                borrow loan0 = %5
                %11: L5 = acquire $p0@loan0
                %12: L3 = true
                %13: L0 = swap(%11, %12)
                return %13 : L0
                cleanup {release loan0}
            }
            %14: L4 = scope {
                bind _ = %10
                %15: L1 = acquire $spare
                %16: L0 = 3
                %17: L2 = swap(%15, %16)
                %18: L4 = scope {
                    bind _ = %17
                    %19: L3 = move $x
                    %20: L0 = move $spare
                    %21: L4 = (%19, %20)
                    return %21 : L4
                }
                return %18 : L4
            }
            return %14 : L4
            cleanup {drop $spare}
        }
        return %3 : L4
        cleanup {drop $x}
    }
    return %1 : L4
}`);
});
