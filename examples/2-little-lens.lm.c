#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Unit Unit;
typedef struct Lens_int64_t Lens_int64_t;
typedef Unit (*Func_int64_t_to_Unit_637f1cdb92)(void *, int64_t);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
struct Lens_int64_t { int64_t *read; Func_int64_t_to_Unit_637f1cdb92 restore; void *context; };
typedef struct { int64_t read0; } Backing_int64_t;
static size_t live_contexts = 0;
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F2_u2d_little_u2d_lens_u25_2Elm_u40_inc(void *environment, Lens_int64_t x);
int64_t entry(void *environment);
int64_t int_add(int64_t a, int64_t b);
void print_int(int64_t value);
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F2_u2d_little_u2d_lens_u25_2Elm_u40_inc(void *environment, Lens_int64_t x) {
    (void)environment;
    int64_t x_2 = *x.read;
    Unit v3 = {0};
    *x.read = int_add(x_2, 1);
    return v3;
}
int64_t entry(void *environment) {
    (void)environment;
    Backing_int64_t back0 = {0};
    back0.read0 = 3;
    Lens_int64_t v9 = (Lens_int64_t){.read=&back0.read0};
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2F2_u2d_little_u2d_lens_u25_2Elm_u40_inc(NULL, v9);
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
    putchar('\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
