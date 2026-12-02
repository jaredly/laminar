#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Unit Unit;
typedef struct Tuple_Int_Bool Tuple_Int_Bool;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Int_Bool { int64_t item0; bool item1; };
static size_t live_contexts = 0;
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_int(void *environment, int64_t x);
bool _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_bool(void *environment, bool x);
Tuple_Int_Bool entry(void *environment);
void print_int(int64_t value);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_int(void *environment, int64_t x) {
    (void)environment;
    return x;
}
bool _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_bool(void *environment, bool x) {
    (void)environment;
    return x;
}
Tuple_Int_Bool entry(void *environment) {
    (void)environment;
    int64_t v2 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_int(NULL, 42);
    bool v5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fgeneric_u25_2Elm_u40_identity_bool(NULL, true);
    return (Tuple_Int_Bool){v2, v5};
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Tuple_Int_Bool result0 = entry(NULL);
    (void)result0;
    putchar('[');
    print_int(result0.item0);
    putchar(',');
    fputs(result0.item1 ? "true" : "false", stdout);
    putchar(']');
    putchar('\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
