import { it, expect } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { emitC } from '@/src/backends/c/emit.ts';
import { printConcreteProgram } from '@/src/concrete-ir/print-concrete.ts';
function program() {
    const p = typedProgram(
        '{let mut x = 1\n let mut spare = 2\n {let f = ~{match false {true -> {spare\n x}; false -> x}}\n f := true}\n spare := 3\n (x, spare)}',
    );
    return compileConcreteProgram(p, cTestTarget('test'), [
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
typedef struct Unit Unit;
typedef struct Tuple_Bool_Int Tuple_Bool_Int;
struct Unit { unsigned char inhabitant; };
struct Tuple_Bool_Int { bool item0; int64_t item1; };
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
target "i686-unknown-linux-gnu" 32bit little c11 native
toolchain clang "test" features ()
entries (entry0)
forward {
    layouts (L0, L1, L2, L4, L5, L3)
    abis (abi0, abi1, abi2)
    code (entry0)
}
layouts {
    L0 = unit
    L1 = i64
    L2 = record thin {
        read: ptr<L1>
        replacement: ptr<L3>
        restore: code<abi0>
        context: ptr<void>
    }
    L3 = bool
    L4 = record {
        item0: L3
        item1: L1
    }
    L5 = record thin {
        read: ptr<L0>
        replacement: ptr<L1>
        restore: code<abi1>
        context: ptr<void>
    }
}
abis {
    abi0 = (env: ptr<void>, L3) -> L0
    abi1 = (env: ptr<void>, L1) -> L0
    abi2 = (env: ptr<void>) -> L4
}
wrappers {}
callables {}
fn entry0() : abi2 env L0 {
    %0: L1 = 1
    %1: L4 = scope {
        bind $x = %0
        %2: L1 = 2
        %3: L4 = scope {
            bind $spare = %2
            %4: L3 = false
            %5: L2 = match %4 selected-focus(thin, thin) -> thin {
                true -> {
                    %6: L1 = move $spare
                    %7: L2 = scope {
                        bind _ = %6
                        %8: L2 = acquire $x
                        return %8 : L2
                    }
                    return %7 : L2
                }
                false -> setup {drop $spare} {
                    %9: L2 = acquire $x
                    return %9 : L2
                }
            }
            %10: L1 = scope {
                borrow loan0 = %5
                %11: L2 = acquire $p0@loan0
                %12: L3 = true
                %13: L1 = swap(%11, %12)
                return %13 : L1
                cleanup {release loan0}
            }
            %14: L4 = scope {
                bind _ = %10
                %15: L5 = acquire $spare
                %16: L1 = 3
                %17: L0 = swap(%15, %16)
                %18: L4 = scope {
                    bind _ = %17
                    %19: L3 = move $x
                    %20: L1 = move $spare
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
