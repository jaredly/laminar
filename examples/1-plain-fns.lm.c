#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Unit Unit;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
struct Unit { unsigned char inhabitant; };
static size_t live_contexts = 0;
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(void *environment, int64_t n);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_add5(void *environment, int64_t x);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_width(void *environment);
Tuple_Int_Int entry(void *environment);
int64_t int_add(int64_t a, int64_t b);
int64_t int_sub(int64_t a, int64_t b);
void print_int(int64_t value);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(void *environment, int64_t n) {
    (void)environment;
    int64_t v5 = 0;
    if (n < 2) {
        v5 = 1;
    }
    else {
        int64_t v14 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(NULL, int_sub(n, 1));
        v5 = int_add(v14, n);
    }
    return v5;
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_add5(void *environment, int64_t x) {
    (void)environment;
    return int_add(int_add(x, 2), 3);
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_width(void *environment) {
    (void)environment;
    return 20;
}
Tuple_Int_Int entry(void *environment) {
    (void)environment;
    int64_t v2 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_width(NULL);
    int64_t v3 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_add5(NULL, v2);
    int64_t v6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F1_u2d_plain_u2d_fns_u25_2Elm_u40_fib(NULL, 5);
    return (Tuple_Int_Int){v3, v6};
}
int64_t int_add(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a + (uint64_t)b);
}
int64_t int_sub(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a - (uint64_t)b);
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
    putchar('\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
