#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Unit Unit;
typedef struct List_Int List_Int;
typedef struct Tuple_Int_List_Int Tuple_Int_List_Int;
struct Unit { unsigned char inhabitant; };
enum { List_Int_nil = 0, List_Int_cons = 1 };
struct List_Int { uint32_t tag; union { Unit v0; Tuple_Int_List_Int *v1; } as; };
struct Tuple_Int_List_Int { int64_t item0; List_Int item1; };
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
_Bool unique_context(void *context);
List_Int entry(void *environment);
void print_int(int64_t value);
void print_List_Int(List_Int value);
Unit drop_List_Int(List_Int value);
List_Int entry(void *environment) {
    (void)environment;
    List_Int v10 = (List_Int){.tag=List_Int_nil, .as.v0=(Unit){0}};
    Tuple_Int_List_Int *v12 = allocate_context(sizeof *v12);
    *v12 = (Tuple_Int_List_Int){1, v10};
    List_Int v11 = (List_Int){.tag=List_Int_cons, .as.v1=v12};
    Tuple_Int_List_Int *v14 = allocate_context(sizeof *v14);
    *v14 = (Tuple_Int_List_Int){2, v11};
    List_Int v13 = (List_Int){.tag=List_Int_cons, .as.v1=v14};
    Tuple_Int_List_Int *v16 = allocate_context(sizeof *v16);
    *v16 = (Tuple_Int_List_Int){3, v13};
    List_Int v15 = (List_Int){.tag=List_Int_cons, .as.v1=v16};
    Tuple_Int_List_Int *v18 = allocate_context(sizeof *v18);
    *v18 = (Tuple_Int_List_Int){4, v15};
    List_Int v17 = (List_Int){.tag=List_Int_cons, .as.v1=v18};
    Tuple_Int_List_Int *v20 = allocate_context(sizeof *v20);
    *v20 = (Tuple_Int_List_Int){5, v17};
    List_Int v19 = (List_Int){.tag=List_Int_cons, .as.v1=v20};
    Tuple_Int_List_Int *v22 = allocate_context(sizeof *v22);
    *v22 = (Tuple_Int_List_Int){6, v19};
    List_Int v21 = (List_Int){.tag=List_Int_cons, .as.v1=v22};
    Tuple_Int_List_Int *v24 = allocate_context(sizeof *v24);
    *v24 = (Tuple_Int_List_Int){7, v21};
    List_Int v23 = (List_Int){.tag=List_Int_cons, .as.v1=v24};
    Tuple_Int_List_Int *v26 = allocate_context(sizeof *v26);
    *v26 = (Tuple_Int_List_Int){8, v23};
    List_Int v25 = (List_Int){.tag=List_Int_cons, .as.v1=v26};
    Tuple_Int_List_Int *v28 = allocate_context(sizeof *v28);
    *v28 = (Tuple_Int_List_Int){9, v25};
    List_Int v27 = (List_Int){.tag=List_Int_cons, .as.v1=v28};
    Tuple_Int_List_Int *v30 = allocate_context(sizeof *v30);
    *v30 = (Tuple_Int_List_Int){10, v27};
    return (List_Int){.tag=List_Int_cons, .as.v1=v30};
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
