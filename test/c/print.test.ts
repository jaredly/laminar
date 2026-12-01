import { it, expect } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/concrete-ir/lower-concrete.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { emitC } from '../../src/backends/c/emit.ts';
function compile(source: string, specializeLenses?: readonly string[]) {
    const p = typedProgram(source);
    return emitC(
        compileConcreteProgram(
            p,
            wasm32Emscripten('test'),
            [{ unit: p.units.at(-1)!.id, arguments: [] }],
            { specializeLenses },
        ),
    );
}

it('prints complete tuple C', () => {
    expect(compile('(1, true, ())')).toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Unit Unit;
typedef struct Tuple_Int_Bool_Unit Tuple_Int_Bool_Unit;
struct Unit { unsigned char inhabitant; };
struct Tuple_Int_Bool_Unit { int64_t item0; bool item1; Unit item2; };
static size_t live_contexts = 0;
Tuple_Int_Bool_Unit entry(void *environment);
void print_int(int64_t value);
Tuple_Int_Bool_Unit entry(void *environment) {
    (void)environment;
    Unit v2 = {0};
    return (Tuple_Int_Bool_Unit){1, true, v2};
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Tuple_Int_Bool_Unit result0 = entry(NULL);
    (void)result0;
    putchar('[');
    print_int(result0.item0);
    putchar(',');
    fputs(result0.item1 ? "true" : "false", stdout);
    putchar(',');
    fputs("null", stdout);
    putchar(']');
    putchar('\\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
`);
});

it('prints complete thin-update C', () => {
    expect(compile('fn inc(~x) {x := x + 1}\n{let x = 1\n inc(~x)\n x}')).toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Unit Unit;
typedef struct Lens_int64_t Lens_int64_t;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef Unit (*Func_int64_t_to_Unit_9197208759)(void *, int64_t);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
struct Unit { unsigned char inhabitant; };
struct Lens_int64_t { int64_t *read; Func_int64_t_to_Unit_9197208759 restore; void *context; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
typedef struct { int64_t read0; } Backing_int64_t;
static size_t live_contexts = 0;
Unit inc(void *environment, Lens_int64_t x);
int64_t entry(void *environment);
int64_t int_add(int64_t a, int64_t b);
void print_int(int64_t value);
Unit inc(void *environment, Lens_int64_t x) {
    (void)environment;
    int64_t x_2 = *x.read;
    Unit v4 = {0};
    *x.read = int_add(x_2, 1);
    return v4;
}
int64_t entry(void *environment) {
    (void)environment;
    Backing_int64_t back0 = {0};
    back0.read0 = 1;
    Lens_int64_t v5 = (Lens_int64_t){.read=&back0.read0};
    inc(NULL, v5);
    return back0.read0;
}
int64_t int_add(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a + (uint64_t)b);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    int64_t result0 = entry(NULL);
    (void)result0;
    print_int(result0);
    putchar('\\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
`);
});

it('prints complete scattered-update C', () => {
    expect(compile('fn inc(~(x, y)) {x := x + 1}\n{let a = 1\n let b = 2\n inc(~(a, b))\n (a, b)}'))
        .toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Lens_int64_t Lens_int64_t;
typedef struct Scattered_Lens_int64_t_Lens_int64_t Scattered_Lens_int64_t_Lens_int64_t;
typedef struct Unit Unit;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef Unit (*Func_Tuple_Int_Int_to_Unit_05a776257a)(void *, Tuple_Int_Int);
typedef Unit (*Func_int64_t_to_Unit_9197208759)(void *, int64_t);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
struct Lens_int64_t { int64_t *read; Func_int64_t_to_Unit_9197208759 restore; void *context; };
struct Scattered_Lens_int64_t_Lens_int64_t { Lens_int64_t item0; Lens_int64_t item1; Func_Tuple_Int_Int_to_Unit_05a776257a restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
typedef struct { int64_t read0; int64_t read1; } Backing_int64_t_int64_t;
static size_t live_contexts = 0;
Unit inc(void *environment, Scattered_Lens_int64_t_Lens_int64_t x_y);
Tuple_Int_Int entry(void *environment);
int64_t int_add(int64_t a, int64_t b);
void print_int(int64_t value);
Unit inc(void *environment, Scattered_Lens_int64_t_Lens_int64_t x_y) {
    (void)environment;
    int64_t x = *x_y.item0.read;
    Unit v4 = {0};
    *x_y.item0.read = int_add(x, 1);
    return v4;
}
Tuple_Int_Int entry(void *environment) {
    (void)environment;
    Backing_int64_t_int64_t back0 = {0};
    back0.read0 = 1;
    back0.read1 = 2;
    Scattered_Lens_int64_t_Lens_int64_t v9 = (Scattered_Lens_int64_t_Lens_int64_t){.item0=(Lens_int64_t){.read=&back0.read0}, .item1=(Lens_int64_t){.read=&back0.read1}};
    inc(NULL, v9);
    int64_t a = back0.read0;
    int64_t b = back0.read1;
    return (Tuple_Int_Int){a, b};
}
int64_t int_add(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a + (uint64_t)b);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Tuple_Int_Int result0 = entry(NULL);
    (void)result0;
    putchar('[');
    print_int(result0.item0);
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

it('prints complete returned-scattered C', () => {
    expect(
        compile(
            'fn both(~(x, y)) ~(x, y)\n{let x = 1\n let y = 2\n both(~(x, y)) := (true, (3, 4))\n (x, y)}',
        ),
    ).toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Lens_int64_t_to_bool Lens_int64_t_to_bool;
typedef struct Unit Unit;
typedef struct Lens_int64_t_to_Tuple_Int_Int Lens_int64_t_to_Tuple_Int_Int;
typedef struct Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef struct Tuple_Bool_Tuple_Int_Int Tuple_Bool_Tuple_Int_Int;
typedef Unit (*Func_Tuple_Int_Int_to_Unit_05a776257a)(void *, Tuple_Int_Int);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
typedef Unit (*Func_Tuple_Bool_Tuple_Int_Int_to_Unit_d86a145a02)(void *, Tuple_Bool_Tuple_Int_Int);
typedef Unit (*Func_bool_to_Unit_fe0e204ab7)(void *, bool);
struct Lens_int64_t_to_bool { int64_t *read; bool *replacement; Func_bool_to_Unit_fe0e204ab7 restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Lens_int64_t_to_Tuple_Int_Int { int64_t *read; Tuple_Int_Int *replacement; Func_Tuple_Int_Int_to_Unit_05a776257a restore; void *context; };
struct Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int { Lens_int64_t_to_bool item0; Lens_int64_t_to_Tuple_Int_Int item1; Func_Tuple_Bool_Tuple_Int_Int_to_Unit_d86a145a02 restore; void *context; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
struct Tuple_Bool_Tuple_Int_Int { bool item0; Tuple_Int_Int item1; };
typedef struct { Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int x_y; int64_t focus_0; bool focus_0out; int64_t focus_1; Tuple_Int_Int focus_1out; } Restore0;
typedef struct { int64_t read0; bool write0; int64_t read2; Tuple_Int_Int write2; } Backing_int64_t_bool_int64_t_Tuple_Int_Int;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int both(void *environment, Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int x_y);
Tuple_Bool_Tuple_Int_Int entry(void *environment);
Unit restore0(void *opaque, Tuple_Bool_Tuple_Int_Int replacement);
void print_int(int64_t value);
Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int both(void *environment, Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int x_y) {
    (void)environment;
    Restore0 *ctx = allocate_context(sizeof *ctx);
    ctx->x_y = x_y;
    ctx->focus_0 = *x_y.item0.read;
    ctx->focus_1 = *x_y.item1.read;
    Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int v3 = (Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int){.item0=(Lens_int64_t_to_bool){.read=&ctx->focus_0, .replacement=&ctx->focus_0out}, .item1=(Lens_int64_t_to_Tuple_Int_Int){.read=&ctx->focus_1, .replacement=&ctx->focus_1out}};
    v3.restore = restore0;
    v3.context = ctx;
    return v3;
}
Tuple_Bool_Tuple_Int_Int entry(void *environment) {
    (void)environment;
    Backing_int64_t_bool_int64_t_Tuple_Int_Int *back1 = allocate_context(sizeof *back1);
    back1->read0 = 1;
    back1->write0 = (bool){0};
    back1->read2 = 2;
    back1->write2 = (Tuple_Int_Int){0};
    Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int v9 = (Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int){.item0=(Lens_int64_t_to_bool){.read=&back1->read0, .replacement=&back1->write0}, .item1=(Lens_int64_t_to_Tuple_Int_Int){.read=&back1->read2, .replacement=&back1->write2}};
    Scattered_Lens_int64_t_to_bool_Lens_int64_t_to_Tuple_Int_Int v8 = both(NULL, v9);
    Tuple_Int_Int v13 = (Tuple_Int_Int){3, 4};
    Tuple_Bool_Tuple_Int_Int v14 = (Tuple_Bool_Tuple_Int_Int){true, v13};
    Tuple_Bool_Tuple_Int_Int v16 = (Tuple_Bool_Tuple_Int_Int){v14.item0, v14.item1};
    if (v8.restore) {
        v8.restore(v8.context, v16);
    }
    else {
        *v8.item0.replacement = v14.item0;
        *v8.item1.replacement = v14.item1;
    }
    Tuple_Bool_Tuple_Int_Int v17 = (Tuple_Bool_Tuple_Int_Int){*v9.item0.replacement, *v9.item1.replacement};
    release_context(back1);
    bool x = v17.item0;
    Tuple_Int_Int y = v17.item1;
    return (Tuple_Bool_Tuple_Int_Int){x, y};
}
Unit restore0(void *opaque, Tuple_Bool_Tuple_Int_Int replacement) {
    Restore0 *ctx = opaque;
    (void)replacement;
    *ctx->x_y.item0.replacement = replacement.item0;
    *ctx->x_y.item1.replacement = replacement.item1;
    release_context(ctx);
    return (Unit){0};
}
void laminar_out_of_memory(const char *operation) {
    fflush(stdout);
    fprintf(stderr, "laminar: out of memory during %s\\n", operation);
    exit(71);
}
void *allocate_context(size_t size) {
    if (size > SIZE_MAX - 2 * sizeof(size_t)) {
        laminar_out_of_memory("a heap allocation");
    }
    size_t *context = malloc(size + 2 * sizeof *context);
    if (!context) {
        laminar_out_of_memory("a heap allocation");
    }
    ++live_contexts;
    *context = 1;
    return context + 2;
}
void release_context(void *context) {
    if (!context || live_contexts == 0) {
        abort();
    }
    size_t *refs = (size_t *)context - 2;
    if (--*refs) {
        return;
    }
    --live_contexts;
    free(refs);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Tuple_Bool_Tuple_Int_Int result0 = entry(NULL);
    (void)result0;
    putchar('[');
    fputs(result0.item0 ? "true" : "false", stdout);
    putchar(',');
    putchar('[');
    print_int(result0.item1.item0);
    putchar(',');
    print_int(result0.item1.item1);
    putchar(']');
    putchar(']');
    putchar('\\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
`);
});

it('prints complete user-focus-thin C', () => {
    expect(compile('fn first(~(x, y)) ~x\n{let x = (1, 2)\n first(~x) := true\n x}', ['first']))
        .toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Lens_int64_t_to_bool Lens_int64_t_to_bool;
typedef struct Tuple_Bool_Int Tuple_Bool_Int;
typedef struct Unit Unit;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef struct Lens_Tuple_Int_Int_to_Tuple_Bool_Int Lens_Tuple_Int_Int_to_Tuple_Bool_Int;
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
typedef Unit (*Func_Tuple_Bool_Int_to_Unit_ee9a0158f5)(void *, Tuple_Bool_Int);
typedef Unit (*Func_bool_to_Unit_fe0e204ab7)(void *, bool);
struct Lens_int64_t_to_bool { int64_t *read; bool *replacement; Func_bool_to_Unit_fe0e204ab7 restore; void *context; };
struct Tuple_Bool_Int { bool item0; int64_t item1; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
struct Lens_Tuple_Int_Int_to_Tuple_Bool_Int { Tuple_Int_Int *read; Tuple_Bool_Int *replacement; Func_Tuple_Bool_Int_to_Unit_ee9a0158f5 restore; void *context; };
typedef struct { Lens_Tuple_Int_Int_to_Tuple_Bool_Int x_y; int64_t focus; bool focusout; } Restore0;
typedef struct { Tuple_Int_Int read0; Tuple_Bool_Int write0; } Backing_Tuple_Int_Int_Tuple_Bool_Int;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
Lens_int64_t_to_bool first(void *environment, Lens_Tuple_Int_Int_to_Tuple_Bool_Int x_y);
Tuple_Bool_Int entry(void *environment);
Unit restore0(void *opaque, bool replacement);
void print_int(int64_t value);
Lens_int64_t_to_bool first(void *environment, Lens_Tuple_Int_Int_to_Tuple_Bool_Int x_y) {
    (void)environment;
    Restore0 *ctx = allocate_context(sizeof *ctx);
    ctx->x_y = x_y;
    ctx->focus = (*x_y.read).item0;
    Lens_int64_t_to_bool v1 = (Lens_int64_t_to_bool){.read=&ctx->focus, .replacement=&ctx->focusout};
    v1.restore = restore0;
    v1.context = ctx;
    return v1;
}
Tuple_Bool_Int entry(void *environment) {
    (void)environment;
    Tuple_Int_Int x = (Tuple_Int_Int){1, 2};
    Backing_Tuple_Int_Int_Tuple_Bool_Int *back1 = allocate_context(sizeof *back1);
    back1->read0 = x;
    back1->write0 = (Tuple_Bool_Int){0};
    Lens_Tuple_Int_Int_to_Tuple_Bool_Int v6 = (Lens_Tuple_Int_Int_to_Tuple_Bool_Int){.read=&back1->read0, .replacement=&back1->write0};
    Lens_int64_t_to_bool v5 = first(NULL, v6);
    bool v7 = true;
    if (v5.restore) {
        v5.restore(v5.context, v7);
    }
    else {
        *v5.replacement = v7;
    }
    Tuple_Bool_Int v10 = *v6.replacement;
    release_context(back1);
    return v10;
}
Unit restore0(void *opaque, bool replacement) {
    Restore0 *ctx = opaque;
    (void)replacement;
    *ctx->x_y.replacement = (Tuple_Bool_Int){replacement, (*ctx->x_y.read).item1};
    release_context(ctx);
    return (Unit){0};
}
void laminar_out_of_memory(const char *operation) {
    fflush(stdout);
    fprintf(stderr, "laminar: out of memory during %s\\n", operation);
    exit(71);
}
void *allocate_context(size_t size) {
    if (size > SIZE_MAX - 2 * sizeof(size_t)) {
        laminar_out_of_memory("a heap allocation");
    }
    size_t *context = malloc(size + 2 * sizeof *context);
    if (!context) {
        laminar_out_of_memory("a heap allocation");
    }
    ++live_contexts;
    *context = 1;
    return context + 2;
}
void release_context(void *context) {
    if (!context || live_contexts == 0) {
        abort();
    }
    size_t *refs = (size_t *)context - 2;
    if (--*refs) {
        return;
    }
    --live_contexts;
    free(refs);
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

it('prints complete branch-change C', () => {
    expect(compile('{let x = 1\n match true {true -> {x := true}; false -> {x := false}}\n x}'))
        .toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Unit Unit;
struct Unit { unsigned char inhabitant; };
static size_t live_contexts = 0;
bool entry(void *environment);
bool entry(void *environment) {
    (void)environment;
    int64_t v0 = 1;
    int64_t v3 = 0;
    (void)v3;
    bool v10 = false;
    if (true) {
        v3 = v0;
        v10 = true;
    }
    else {
        v3 = v0;
        v10 = false;
    }
    return v10;
}
int main(void) {
    bool result0 = entry(NULL);
    (void)result0;
    fputs(result0 ? "true" : "false", stdout);
    putchar('\\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
`);
});
