import { it, expect } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/lower-concrete.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { emitC } from '../../src/c/emit.ts';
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
typedef struct Unit Unit;
typedef struct Tuple_Float_Bool_Unit Tuple_Float_Bool_Unit;
struct Unit { unsigned char inhabitant; };
struct Tuple_Float_Bool_Unit { double item0; bool item1; Unit item2; };
static size_t live_contexts = 0;
Tuple_Float_Bool_Unit entry(void *environment);
void print_number(double x);
Tuple_Float_Bool_Unit entry(void *environment) {
    (void)environment;
    Unit v2 = {0};
    return (Tuple_Float_Bool_Unit){1, true, v2};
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
    Tuple_Float_Bool_Unit result0 = entry(NULL);
    (void)result0;
    putchar('[');
    print_number(result0.item0);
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
typedef struct Lens_double Lens_double;
typedef struct Unit Unit;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef Unit (*Func_double_to_Unit_7a6dc91bc1)(void *, double);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
struct Lens_double { double *read; Func_double_to_Unit_7a6dc91bc1 restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
typedef struct { double read0; } Backing_double;
static size_t live_contexts = 0;
Unit inc(void *environment, Lens_double x);
double entry(void *environment);
void print_number(double x);
Unit inc(void *environment, Lens_double x) {
    (void)environment;
    double x_2 = *x.read;
    Unit v4 = {0};
    *x.read = x_2 + 1;
    return v4;
}
double entry(void *environment) {
    (void)environment;
    Backing_double back0 = {0};
    back0.read0 = 1;
    Lens_double v5 = (Lens_double){.read=&back0.read0};
    inc(NULL, v5);
    return back0.read0;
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
    double result0 = entry(NULL);
    (void)result0;
    print_number(result0);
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
typedef struct Lens_double Lens_double;
typedef struct Unit Unit;
typedef struct Scattered_Lens_double_Lens_double Scattered_Lens_double_Lens_double;
typedef struct Tuple_Float_Float Tuple_Float_Float;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef Unit (*Func_Tuple_Float_Float_to_Unit_1a524c182a)(void *, Tuple_Float_Float);
typedef Unit (*Func_double_to_Unit_7a6dc91bc1)(void *, double);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
struct Lens_double { double *read; Func_double_to_Unit_7a6dc91bc1 restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Scattered_Lens_double_Lens_double { Lens_double item0; Lens_double item1; Func_Tuple_Float_Float_to_Unit_1a524c182a restore; void *context; };
struct Tuple_Float_Float { double item0; double item1; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
typedef struct { double read0; double read1; } Backing_double_double;
static size_t live_contexts = 0;
Unit inc(void *environment, Scattered_Lens_double_Lens_double x_y);
Tuple_Float_Float entry(void *environment);
void print_number(double x);
Unit inc(void *environment, Scattered_Lens_double_Lens_double x_y) {
    (void)environment;
    double x = *x_y.item0.read;
    Unit v4 = {0};
    *x_y.item0.read = x + 1;
    return v4;
}
Tuple_Float_Float entry(void *environment) {
    (void)environment;
    Backing_double_double back0 = {0};
    back0.read0 = 1;
    back0.read1 = 2;
    Scattered_Lens_double_Lens_double v9 = (Scattered_Lens_double_Lens_double){.item0=(Lens_double){.read=&back0.read0}, .item1=(Lens_double){.read=&back0.read1}};
    inc(NULL, v9);
    double a = back0.read0;
    double b = back0.read1;
    return (Tuple_Float_Float){a, b};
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
    Tuple_Float_Float result0 = entry(NULL);
    (void)result0;
    putchar('[');
    print_number(result0.item0);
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
typedef struct Lens_double_to_Tuple_Float_Float Lens_double_to_Tuple_Float_Float;
typedef struct Unit Unit;
typedef struct Tuple_Float_Float Tuple_Float_Float;
typedef struct Lens_double_to_bool Lens_double_to_bool;
typedef struct Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float;
typedef struct Tuple_Bool_Tuple_Float_Float Tuple_Bool_Tuple_Float_Float;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef Unit (*Func_Tuple_Float_Float_to_Unit_1a524c182a)(void *, Tuple_Float_Float);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
typedef Unit (*Func_Tuple_Bool_Tuple_Float_Float_to_Unit_c598a172fa)(void *, Tuple_Bool_Tuple_Float_Float);
typedef Unit (*Func_bool_to_Unit_fe0e204ab7)(void *, bool);
struct Lens_double_to_Tuple_Float_Float { double *read; Tuple_Float_Float *replacement; Func_Tuple_Float_Float_to_Unit_1a524c182a restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Float_Float { double item0; double item1; };
struct Lens_double_to_bool { double *read; bool *replacement; Func_bool_to_Unit_fe0e204ab7 restore; void *context; };
struct Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float { Lens_double_to_bool item0; Lens_double_to_Tuple_Float_Float item1; Func_Tuple_Bool_Tuple_Float_Float_to_Unit_c598a172fa restore; void *context; };
struct Tuple_Bool_Tuple_Float_Float { bool item0; Tuple_Float_Float item1; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
typedef struct { Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float x_y; double focus_0; bool focus_0out; double focus_1; Tuple_Float_Float focus_1out; } Restore0;
typedef struct { double read0; bool write0; double read2; Tuple_Float_Float write2; } Backing_double_bool_double_Tuple_Float_Float;
static size_t live_contexts = 0;
void *allocate_context(size_t size);
void release_context(void *context);
Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float both(void *environment, Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float x_y);
Tuple_Bool_Tuple_Float_Float entry(void *environment);
Unit restore0(void *opaque, Tuple_Bool_Tuple_Float_Float replacement);
void print_number(double x);
Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float both(void *environment, Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float x_y) {
    (void)environment;
    Restore0 *ctx = allocate_context(sizeof *ctx);
    if (!ctx) {
        abort();
    }
    ctx->x_y = x_y;
    ctx->focus_0 = *x_y.item0.read;
    ctx->focus_1 = *x_y.item1.read;
    Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float v3 = (Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float){.item0=(Lens_double_to_bool){.read=&ctx->focus_0, .replacement=&ctx->focus_0out}, .item1=(Lens_double_to_Tuple_Float_Float){.read=&ctx->focus_1, .replacement=&ctx->focus_1out}};
    v3.restore = restore0;
    v3.context = ctx;
    return v3;
}
Tuple_Bool_Tuple_Float_Float entry(void *environment) {
    (void)environment;
    Backing_double_bool_double_Tuple_Float_Float *back1 = allocate_context(sizeof *back1);
    if (!back1) {
        abort();
    }
    back1->read0 = 1;
    back1->write0 = (bool){0};
    back1->read2 = 2;
    back1->write2 = (Tuple_Float_Float){0};
    Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float v9 = (Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float){.item0=(Lens_double_to_bool){.read=&back1->read0, .replacement=&back1->write0}, .item1=(Lens_double_to_Tuple_Float_Float){.read=&back1->read2, .replacement=&back1->write2}};
    Scattered_Lens_double_to_bool_Lens_double_to_Tuple_Float_Float v8 = both(NULL, v9);
    Tuple_Float_Float v13 = (Tuple_Float_Float){3, 4};
    Tuple_Bool_Tuple_Float_Float v14 = (Tuple_Bool_Tuple_Float_Float){true, v13};
    Tuple_Bool_Tuple_Float_Float v16 = (Tuple_Bool_Tuple_Float_Float){v14.item0, v14.item1};
    if (v8.restore) {
        v8.restore(v8.context, v16);
    }
    else {
        *v8.item0.replacement = v14.item0;
        *v8.item1.replacement = v14.item1;
    }
    Tuple_Bool_Tuple_Float_Float v17 = (Tuple_Bool_Tuple_Float_Float){*v9.item0.replacement, *v9.item1.replacement};
    release_context(back1);
    bool x = v17.item0;
    Tuple_Float_Float y = v17.item1;
    return (Tuple_Bool_Tuple_Float_Float){x, y};
}
Unit restore0(void *opaque, Tuple_Bool_Tuple_Float_Float replacement) {
    Restore0 *ctx = opaque;
    (void)replacement;
    *ctx->x_y.item0.replacement = replacement.item0;
    *ctx->x_y.item1.replacement = replacement.item1;
    release_context(ctx);
    return (Unit){0};
}
void *allocate_context(size_t size) {
    size_t *context = malloc(size + 2 * sizeof *context);
    if (!context) {
        abort();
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
    Tuple_Bool_Tuple_Float_Float result0 = entry(NULL);
    (void)result0;
    putchar('[');
    fputs(result0.item0 ? "true" : "false", stdout);
    putchar(',');
    putchar('[');
    print_number(result0.item1.item0);
    putchar(',');
    print_number(result0.item1.item1);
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
typedef struct Lens_Tuple_Float_Float_to_Tuple_Bool_Float Lens_Tuple_Float_Float_to_Tuple_Bool_Float;
typedef struct Unit Unit;
typedef struct Tuple_Float_Float Tuple_Float_Float;
typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
typedef struct Tuple_Bool_Float Tuple_Bool_Float;
typedef struct Lens_double_to_bool Lens_double_to_bool;
typedef Unit (*Func_Tuple_Bool_Float_to_Unit_9dec113662)(void *, Tuple_Bool_Float);
typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
typedef Unit (*Func_bool_to_Unit_fe0e204ab7)(void *, bool);
struct Lens_Tuple_Float_Float_to_Tuple_Bool_Float { Tuple_Float_Float *read; Tuple_Bool_Float *replacement; Func_Tuple_Bool_Float_to_Unit_9dec113662 restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Float_Float { double item0; double item1; };
struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
struct Tuple_Bool_Float { bool item0; double item1; };
struct Lens_double_to_bool { double *read; bool *replacement; Func_bool_to_Unit_fe0e204ab7 restore; void *context; };
typedef struct { Lens_Tuple_Float_Float_to_Tuple_Bool_Float x_y; double focus; bool focusout; } Restore0;
typedef struct { Tuple_Float_Float read0; Tuple_Bool_Float write0; } Backing_Tuple_Float_Float_Tuple_Bool_Float;
static size_t live_contexts = 0;
void *allocate_context(size_t size);
void release_context(void *context);
Lens_double_to_bool first(void *environment, Lens_Tuple_Float_Float_to_Tuple_Bool_Float x_y);
Tuple_Bool_Float entry(void *environment);
Unit restore0(void *opaque, bool replacement);
void print_number(double x);
Lens_double_to_bool first(void *environment, Lens_Tuple_Float_Float_to_Tuple_Bool_Float x_y) {
    (void)environment;
    Restore0 *ctx = allocate_context(sizeof *ctx);
    if (!ctx) {
        abort();
    }
    ctx->x_y = x_y;
    ctx->focus = (*x_y.read).item0;
    Lens_double_to_bool v1 = (Lens_double_to_bool){.read=&ctx->focus, .replacement=&ctx->focusout};
    v1.restore = restore0;
    v1.context = ctx;
    return v1;
}
Tuple_Bool_Float entry(void *environment) {
    (void)environment;
    Tuple_Float_Float x = (Tuple_Float_Float){1, 2};
    Backing_Tuple_Float_Float_Tuple_Bool_Float *back1 = allocate_context(sizeof *back1);
    if (!back1) {
        abort();
    }
    back1->read0 = x;
    back1->write0 = (Tuple_Bool_Float){0};
    Lens_Tuple_Float_Float_to_Tuple_Bool_Float v6 = (Lens_Tuple_Float_Float_to_Tuple_Bool_Float){.read=&back1->read0, .replacement=&back1->write0};
    Lens_double_to_bool v5 = first(NULL, v6);
    bool v7 = true;
    if (v5.restore) {
        v5.restore(v5.context, v7);
    }
    else {
        *v5.replacement = v7;
    }
    Tuple_Bool_Float v10 = *v6.replacement;
    release_context(back1);
    return v10;
}
Unit restore0(void *opaque, bool replacement) {
    Restore0 *ctx = opaque;
    (void)replacement;
    *ctx->x_y.replacement = (Tuple_Bool_Float){replacement, (*ctx->x_y.read).item1};
    release_context(ctx);
    return (Unit){0};
}
void *allocate_context(size_t size) {
    size_t *context = malloc(size + 2 * sizeof *context);
    if (!context) {
        abort();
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

it('prints complete branch-change C', () => {
    expect(compile('{let x = 1\n match true {true -> {x := true}; false -> {x := false}}\n x}'))
        .toBe(`#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
typedef struct Unit Unit;
struct Unit { unsigned char inhabitant; };
static size_t live_contexts = 0;
bool entry(void *environment);
bool entry(void *environment) {
    (void)environment;
    double v0 = 1;
    double v3 = 0;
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
