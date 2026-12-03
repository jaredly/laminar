#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Unit Unit;
typedef struct List_Int List_Int;
typedef struct Tuple_Int_List_Int Tuple_Int_List_Int;
typedef struct Lens_List_Int Lens_List_Int;
typedef Unit (*Func_List_Int_to_Unit_5eb670d8da)(void *, List_Int);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
enum { List_Int_nil = 0, List_Int_cons = 1 };
struct List_Int { uint32_t tag; union { Unit v0; Tuple_Int_List_Int *v1; } as; };
struct Tuple_Int_List_Int { int64_t item0; List_Int item1; };
struct Lens_List_Int { List_Int *read; Func_List_Int_to_Unit_5eb670d8da restore; void *context; };
typedef struct { List_Int read0; } Backing_List_Int;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
_Bool unique_context(void *context);
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fbump_u25_2Elm_u40_bump(void *environment, Lens_List_Int xs);
List_Int entry(void *environment);
int64_t int_add(int64_t a, int64_t b);
void print_int(int64_t value);
void print_List_Int(List_Int value);
Unit drop_List_Int(List_Int value);
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fbump_u25_2Elm_u40_bump(void *environment, Lens_List_Int xs) {
    for (;;) {
        (void)environment;
        List_Int v4 = *xs.read;
        Unit v3 = {0};
        switch (v4.tag) {
            case List_Int_nil:
            {
                v3 = (Unit){0};
                break;
            }
            case List_Int_cons:
            {
                Tuple_Int_List_Int *v6 = v4.as.v1;
                int64_t head = ((*v6)).item0;
                (*v6).item0 = int_add(head, 1);
                Lens_List_Int v15 = (Lens_List_Int){.read=&(*v6).item1};
                xs = v15;
                continue;
                break;
            }
        }
        return v3;
    }
}
List_Int entry(void *environment) {
    (void)environment;
    List_Int v3 = (List_Int){.tag=List_Int_nil, .as.v0=(Unit){0}};
    Tuple_Int_List_Int *v5 = allocate_context(sizeof *v5);
    *v5 = (Tuple_Int_List_Int){3, v3};
    List_Int v4 = (List_Int){.tag=List_Int_cons, .as.v1=v5};
    Tuple_Int_List_Int *v7 = allocate_context(sizeof *v7);
    *v7 = (Tuple_Int_List_Int){2, v4};
    List_Int v6 = (List_Int){.tag=List_Int_cons, .as.v1=v7};
    Tuple_Int_List_Int *v8 = allocate_context(sizeof *v8);
    *v8 = (Tuple_Int_List_Int){1, v6};
    List_Int x = (List_Int){.tag=List_Int_cons, .as.v1=v8};
    Backing_List_Int back0 = {0};
    back0.read0 = x;
    Lens_List_Int v13 = (Lens_List_Int){.read=&back0.read0};
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fbump_u25_2Elm_u40_bump(NULL, v13);
    return back0.read0;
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
int64_t int_add(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a + (uint64_t)b);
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
