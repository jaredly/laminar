#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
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
typedef struct { List_Int read0; } Backing_List_Int;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
_Bool unique_context(void *context);
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_replace(void *environment, int64_t needle, int64_t repl, Lens_List_Int lst);
Fields_Option_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_find(void *environment, int64_t needle, Lens_List_Int lst);
List_Int entry(void *environment);
void print_int(int64_t value);
void print_List_Int(List_Int value);
Unit drop_List_Int(List_Int value);
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_replace(void *environment, int64_t needle, int64_t repl, Lens_List_Int lst) {
    (void)environment;
    List_Int v4 = *lst.read;
    Unit v3 = {0};
    switch (v4.tag) {
        case List_Int_cons:
        {
            Tuple_Int_List_Int *v5 = v4.as.v1;
            int64_t one = ((*v5)).item0;
            Unit v12 = {0};
            if (one == needle) {
                (*v5).item0 = repl;
                v12 = (Unit){0};
            }
            else {
                Lens_List_Int v20 = (Lens_List_Int){.read=&(*v5).item1};
                v12 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_replace(NULL, needle, repl, v20);
            }
            v3 = v12;
            break;
        }
        case List_Int_nil:
        {
            v3 = (Unit){0};
            break;
        }
    }
    return v3;
}
Fields_Option_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_find(void *environment, int64_t needle, Lens_List_Int lst) {
    (void)environment;
    List_Int v4 = *lst.read;
    int v5 = 0;
    (void)v5;
    Fields_Option_Int v27 = (Fields_Option_Int){0};
    switch (v4.tag) {
        case List_Int_cons:
        {
            Tuple_Int_List_Int *v7 = v4.as.v1;
            int64_t one = ((*v7)).item0;
            int v15 = 0;
            (void)v15;
            Fields_Option_Int v24 = (Fields_Option_Int){0};
            if (one == needle) {
                v24 = (Fields_Option_Int){.tag=Option_Int_Some, .v0=&(*v7).item0};
            }
            else {
                Lens_List_Int v23 = (Lens_List_Int){.read=&(*v7).item1};
                v24 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_find(NULL, needle, v23);
            }
            v27 = v24;
            break;
        }
        case List_Int_nil:
        {
            v27 = (Fields_Option_Int){.tag=Option_Int_None};
            break;
        }
    }
    return v27;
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
    Backing_List_Int back0 = {0};
    back0.read0 = x;
    Lens_List_Int v18 = (Lens_List_Int){.read=&back0.read0};
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_replace(NULL, 2, 5, v18);
    Backing_List_Int *back1 = allocate_context(sizeof *back1);
    back1->read0 = back0.read0;
    Lens_List_Int v24 = (Lens_List_Int){.read=&back1->read0};
    Fields_Option_Int v23 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdeep_u2d_update_u25_2Elm_u40_find(NULL, 3, v24);
    Unit v27 = {0};
    switch (v23.tag) {
        case Option_Int_Some:
        {
            *v23.v0 = 3;
            v27 = (Unit){0};
            break;
        }
        case Option_Int_None:
        {
            v27 = (Unit){0};
            break;
        }
    }
    if (v23.restore) {
        v23.restore(v23.context, (v23.tag == Option_Int_Some ? (Option_Int){.tag=Option_Int_Some, .as.v0=*v23.v0} : (Option_Int){.tag=Option_Int_None, .as.v1=(Unit){0}}));
    }
    List_Int v34 = *v24.read;
    release_context(back1);
    Unit v25 = v27;
    (void)v25;
    return v34;
}
void laminar_out_of_memory(const char *operation) {
    fflush(stdout);
    fprintf(stderr, "laminar: out of memory during %s\n", operation);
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
