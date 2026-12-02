#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
#include <string.h>
typedef struct laminar_string { size_t length; unsigned char bytes[]; } laminar_string;
typedef struct { unsigned char *bytes; size_t length; size_t capacity; } string_builder;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Unit Unit;
typedef laminar_string *String;
typedef struct Tuple_Int_String Tuple_Int_String;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Int_String { int64_t item0; String item1; };
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
void print_string(laminar_string *s);
Tuple_Int_String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Frecords_u25_2Elm_u40_main(void *environment);
Tuple_Int_String entry(void *environment);
void print_int(int64_t value);
Tuple_Int_String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Frecords_u25_2Elm_u40_main(void *environment) {
    (void)environment;
    String v0 = string_new("Lam", 3);
    Tuple_Int_String person = (Tuple_Int_String){5, v0};
    String v6 = string_new("Yes", 3);
    String v7 = person.item1;
    string_drop(v7);
    return (Tuple_Int_String){person.item0, v6};
}
Tuple_Int_String entry(void *environment) {
    (void)environment;
    return _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Frecords_u25_2Elm_u40_main(NULL);
}
laminar_string *string_new(const char *bytes, size_t length) {
    if (!length) {
        return NULL;
    }
    if (length > SIZE_MAX - sizeof(laminar_string)) {
        laminar_out_of_memory("string construction");
    }
    laminar_string *s = allocate_context(sizeof *s + length);
    s->length = length;
    memcpy(s->bytes, bytes, length);
    return s;
}
void string_drop(laminar_string *s) {
    if (s) {
        release_context(s);
    }
}
void print_string(laminar_string *s) {
    putchar('"');
    size_t n = s ? s->length : 0;
    for (size_t i = 0; i < n; i++) {
        unsigned char c = s->bytes[i];
        if (c == '"' || c == '\\') {
            putchar('\\');
            putchar(c);
        }
        else if (c < 32) {
            printf("\\u%04x", c);
        }
        else {
            putchar(c);
        }
    }
    putchar('"');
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
    Tuple_Int_String result0 = entry(NULL);
    (void)result0;
    putchar('[');
    print_int(result0.item0);
    putchar(',');
    print_string(result0.item1);
    putchar(']');
    putchar('\n');
    string_drop(result0.item1);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
