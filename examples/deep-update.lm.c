#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
typedef struct Fields_Option_Int Fields_Option_Int;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Unit Unit;
typedef struct List_Int List_Int;
typedef struct Tuple_Int_List_Int Tuple_Int_List_Int;
typedef struct Option_Int Option_Int;
typedef struct Lens_List_Int Lens_List_Int;
typedef Unit (*Func_Option_Int_to_Unit_50d9f2166d)(void *, Option_Int);
typedef Unit (*Func_List_Int_to_Unit_5eb670d8da)(void *, List_Int);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Fields_Option_Int { uint32_t tag; int64_t *v0; Func_Option_Int_to_Unit_50d9f2166d restore; void *context; };
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
enum { List_Int_nil = 0, List_Int_cons = 1 };
struct List_Int { uint32_t tag; union { Unit v0; Tuple_Int_List_Int *v1; } as; };
struct Tuple_Int_List_Int { int64_t item0; List_Int item1; };
enum { Option_Int_Some = 0, Option_Int_None = 1 };
struct Option_Int { uint32_t tag; union { int64_t v0; Unit v1; } as; };
struct Lens_List_Int { List_Int *read; Func_List_Int_to_Unit_5eb670d8da restore; void *context; };
typedef struct { Lens_List_Int lst; Option_Int focus; } Restore0;
typedef struct { List_Int read0; } Backing_List_Int;
static size_t live_contexts = 0;
void *allocate_context(size_t size);
void release_context(void *context);
_Bool unique_context(void *context);
Fields_Option_Int find(void *environment, int64_t needle, Lens_List_Int lst);
Unit replace(void *environment, int64_t needle, int64_t repl, Lens_List_Int lst);
List_Int entry(void *environment);
Unit restore0(void *opaque, Option_Int replacement);
void print_int(int64_t value);
void print_List_Int(List_Int value);
Unit drop_List_Int(List_Int value);
Fields_Option_Int find(void *environment, int64_t needle, Lens_List_Int lst) {
    (void)environment;
    List_Int v2 = *lst.read;
    int v4 = 0;
    (void)v4;
    Fields_Option_Int v38 = (Fields_Option_Int){0};
    switch (v2.tag) {
        case List_Int_cons:
        {
            Tuple_Int_List_Int *v6 = v2.as.v1;
            int64_t one = ((*v6)).item0;
            int v19 = 0;
            (void)v19;
            Fields_Option_Int v28 = (Fields_Option_Int){0};
            if (one == needle) {
                v28 = (Fields_Option_Int){.tag=Option_Int_Some, .v0=&(*v6).item0};
            }
            else {
                Lens_List_Int v27 = (Lens_List_Int){.read=&(*v6).item1};
                v28 = find(NULL, needle, v27);
            }
            v38 = v28;
            break;
        }
        case List_Int_nil:
        {
            Restore0 *ctx = allocate_context(sizeof *ctx);
            if (!ctx) {
                abort();
            }
            ctx->lst = lst;
            ctx->focus = (Option_Int){.tag=Option_Int_None, .as.v1=(Unit){0}};
            Fields_Option_Int v43 = (Fields_Option_Int){.tag=ctx->focus.tag, .v0=&ctx->focus.as.v0};
            v43.restore = restore0;
            v43.context = ctx;
            v38 = v43;
            break;
        }
    }
    return v38;
}
Unit replace(void *environment, int64_t needle, int64_t repl, Lens_List_Int lst) {
    (void)environment;
    List_Int v2 = *lst.read;
    Unit v3 = {0};
    List_Int v33 = {0};
    switch (v2.tag) {
        case List_Int_cons:
        {
            Tuple_Int_List_Int *v4 = v2.as.v1;
            int64_t one = ((*v4)).item0;
            Unit v16 = {0};
            if (one == needle) {
                (*v4).item0 = repl;
                v16 = (Unit){0};
            }
            else {
                Lens_List_Int v24 = (Lens_List_Int){.read=&(*v4).item1};
                v16 = replace(NULL, needle, repl, v24);
            }
            v3 = v16;
            v33 = *lst.read;
            break;
        }
        case List_Int_nil:
        {
            Unit v28 = {0};
            List_Int v31 = (List_Int){.tag=List_Int_nil, .as.v0=(Unit){0}};
            v3 = v28;
            v33 = v31;
            break;
        }
    }
    Unit v1 = v3;
    *lst.read = v33;
    return v1;
}
List_Int entry(void *environment) {
    (void)environment;
    List_Int v4 = (List_Int){.tag=List_Int_nil, .as.v0=(Unit){0}};
    Tuple_Int_List_Int *v6 = allocate_context(sizeof *v6);
    *v6 = (Tuple_Int_List_Int){4, v4};
    List_Int v5 = (List_Int){.tag=List_Int_cons, .as.v1=v6};
    Tuple_Int_List_Int *v8 = allocate_context(sizeof *v8);
    *v8 = (Tuple_Int_List_Int){3, v5};
    List_Int v7 = (List_Int){.tag=List_Int_cons, .as.v1=v8};
    Tuple_Int_List_Int *v10 = allocate_context(sizeof *v10);
    *v10 = (Tuple_Int_List_Int){2, v7};
    List_Int v9 = (List_Int){.tag=List_Int_cons, .as.v1=v10};
    Tuple_Int_List_Int *v11 = allocate_context(sizeof *v11);
    *v11 = (Tuple_Int_List_Int){1, v9};
    List_Int x = (List_Int){.tag=List_Int_cons, .as.v1=v11};
    Backing_List_Int back1 = {0};
    back1.read0 = x;
    Lens_List_Int v18 = (Lens_List_Int){.read=&back1.read0};
    replace(NULL, 2, 5, v18);
    Backing_List_Int *back2 = allocate_context(sizeof *back2);
    if (!back2) {
        abort();
    }
    back2->read0 = back1.read0;
    Lens_List_Int v24 = (Lens_List_Int){.read=&back2->read0};
    Fields_Option_Int v23 = find(NULL, 3, v24);
    Unit v27 = {0};
    switch (v23.tag) {
        case Option_Int_Some:
        {
            int64_t v32 = 3;
            Unit v35 = {0};
            *v23.v0 = v32;
            v27 = v35;
            break;
        }
        case Option_Int_None:
        {
            Unit v44 = {0};
            v27 = v44;
            break;
        }
    }
    if (v23.restore) {
        v23.restore(v23.context, (v23.tag == Option_Int_Some ? (Option_Int){.tag=Option_Int_Some, .as.v0=*v23.v0} : (Option_Int){.tag=Option_Int_None, .as.v1=(Unit){0}}));
    }
    List_Int v49 = *v24.read;
    release_context(back2);
    Unit v25 = v27;
    (void)v25;
    return v49;
}
Unit restore0(void *opaque, Option_Int replacement) {
    Restore0 *ctx = opaque;
    (void)replacement;
    if (replacement.tag != Option_Int_None) {
        abort();
    }
    Unit v39 = (Unit){0};
    (void)v39;
    List_Int v41 = (List_Int){.tag=List_Int_nil, .as.v0=(Unit){0}};
    Unit v42 = (Unit){0};
    (void)v42;
    *ctx->lst.read = v41;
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
_Bool unique_context(void *context) {
    return ((size_t *)context)[-2] == 1;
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
    List_Int result0 = entry(NULL);
    (void)result0;
    print_List_Int(result0);
    putchar('\n');
    drop_List_Int(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_List_Int(List_Int value) {
    (void)value;
    int first = 1;
    putchar('[');
    while (value.tag == List_Int_cons) {
        if (!first) {
            putchar(',');
        }
        first = 0;
        print_int((*value.as.v1).item0);
        value = (*value.as.v1).item1;
    }
    putchar(']');
}
Unit drop_List_Int(List_Int value) {
    (void)value;
    if (value.tag == List_Int_cons) {
        if (unique_context(value.as.v1)) {
            drop_List_Int((*value.as.v1).item1);
        }
        release_context(value.as.v1);
    }
    return (Unit){0};
}
