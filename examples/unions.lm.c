#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
typedef struct _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree;
typedef struct Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f;
typedef struct Union_Square_Int Union_Square_Int;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Union_Circle_Rect_Square_Int_Int_Int_Int Union_Circle_Rect_Square_Int_Int_Int_Int;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Tuple_Int_Int_Union_Square_Int_Int Tuple_Int_Int_Union_Square_Int_Int;
typedef struct Unit Unit;
typedef struct Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit;
typedef struct Union_Circle_Square_Int_Int Union_Circle_Square_Int_Int;
typedef struct Lens_Union_Square_Int Lens_Union_Square_Int;
typedef struct Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df;
typedef int64_t (*Func_Union_Circle_Square_Int_Int_to_int64_t_5854acbbc8)(void *, Union_Circle_Square_Int_Int);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
typedef Unit (*Func_Union_Square_Int_to_Unit_b0fd42b907)(void *, Union_Square_Int);
enum { _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Leaf = 0, _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Node = 1 };
struct _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree { uint32_t tag; union { int64_t v0; Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f *v1; } as; };
struct Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f { _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree item0; _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree item1; };
enum { Union_Square_Int_Square = 0 };
struct Union_Square_Int { uint32_t tag; union { int64_t v0; } as; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
enum { Union_Circle_Rect_Square_Int_Int_Int_Int_Circle = 0, Union_Circle_Rect_Square_Int_Int_Int_Int_Rect = 1, Union_Circle_Rect_Square_Int_Int_Int_Int_Square = 2 };
struct Union_Circle_Rect_Square_Int_Int_Int_Int { uint32_t tag; union { int64_t v0; Tuple_Int_Int v1; int64_t v2; } as; };
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Tuple_Int_Int_Union_Square_Int_Int { int64_t item0; int64_t item1; Union_Square_Int item2; int64_t item3; };
struct Unit { unsigned char inhabitant; };
enum { Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed = 0, Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Failed = 1 };
struct Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit { uint32_t tag; union { Tuple_Int_Int_Union_Square_Int_Int v0; Unit v1; } as; };
enum { Union_Circle_Square_Int_Int_Circle = 0, Union_Circle_Square_Int_Int_Square = 1 };
struct Union_Circle_Square_Int_Int { uint32_t tag; union { int64_t v0; int64_t v1; } as; };
struct Lens_Union_Square_Int { Union_Square_Int *read; Func_Union_Square_Int_to_Unit_b0fd42b907 restore; void *context; };
struct Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df { void *environment; Func_to_Unit_67b7c9ce73 dispose; Func_Union_Circle_Square_Int_Int_to_int64_t_5854acbbc8 invoke0; };
typedef struct { Union_Square_Int read0; } Backing_Union_Square_Int;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
Union_Circle_Rect_Square_Int_Int_Int_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_grow(void *environment, Union_Circle_Rect_Square_Int_Int_Int_Int shape);
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_double(void *environment, Lens_Union_Square_Int shape);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_total(void *environment, _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree tree);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_rectOr(void *environment, Union_Circle_Rect_Square_Int_Int_Int_Int shape, Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df other);
_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_leaf(void *environment, int64_t n);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_area(void *environment, Union_Circle_Square_Int_Int shape);
Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit entry(void *environment);
int64_t int_add(int64_t a, int64_t b);
int64_t int_mul(int64_t a, int64_t b);
void print_int(int64_t value);
void print_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit value);
void print_Union_Square_Int(Union_Square_Int value);
Unit drop_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit value);
Unit drop_Union_Square_Int(Union_Square_Int value);
Union_Circle_Rect_Square_Int_Int_Int_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_grow(void *environment, Union_Circle_Rect_Square_Int_Int_Int_Int shape) {
    (void)environment;
    Union_Circle_Rect_Square_Int_Int_Int_Int v0 = {0};
    switch (shape.tag) {
        case Union_Circle_Rect_Square_Int_Int_Int_Int_Circle:
        {
            int64_t r = shape.as.v0;
            v0 = (Union_Circle_Rect_Square_Int_Int_Int_Int){.tag=Union_Circle_Rect_Square_Int_Int_Int_Int_Circle, .as.v0=int_add(r, 1)};
            break;
        }
        default:
        {
            v0 = shape;
            break;
        }
    }
    return v0;
}
Unit _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_double(void *environment, Lens_Union_Square_Int shape) {
    (void)environment;
    Union_Square_Int v4 = *shape.read;
    Unit v3 = {0};
    switch (v4.tag) {
        case Union_Square_Int_Square:
        {
            int64_t w = (*shape.read).as.v0;
            (*shape.read).as.v0 = int_mul(w, 2);
            v3 = (Unit){0};
            break;
        }
        default:
        {
            v3 = (Unit){0};
            break;
        }
    }
    return v3;
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_total(void *environment, _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree tree) {
    (void)environment;
    int64_t v0 = 0;
    switch (tree.tag) {
        case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Leaf:
        {
            v0 = tree.as.v0;
            break;
        }
        case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Node:
        {
            Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f v1 = *tree.as.v1;
            release_context(tree.as.v1);
            _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree l = v1.item0;
            int64_t v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_total(NULL, l);
            _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree r = v1.item1;
            int64_t v6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_total(NULL, r);
            v0 = int_add(v4, v6);
            break;
        }
    }
    return v0;
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_rectOr(void *environment, Union_Circle_Rect_Square_Int_Int_Int_Int shape, Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df other) {
    (void)environment;
    int64_t v0 = 0;
    switch (shape.tag) {
        case Union_Circle_Rect_Square_Int_Int_Int_Int_Rect:
        {
            int64_t w = shape.as.v1.item0;
            int64_t h = shape.as.v1.item1;
            if (other.dispose) {
                other.dispose(other.environment);
            }
            v0 = int_mul(w, h);
            break;
        }
        default:
        {
            Union_Circle_Square_Int_Int rest = {0};
            switch (shape.tag) {
                case Union_Circle_Rect_Square_Int_Int_Int_Int_Circle:
                {
                    int64_t v4 = shape.as.v0;
                    rest = (Union_Circle_Square_Int_Int){.tag=Union_Circle_Square_Int_Int_Circle, .as.v0=v4};
                    break;
                }
                case Union_Circle_Rect_Square_Int_Int_Int_Int_Square:
                {
                    int64_t v6 = shape.as.v2;
                    rest = (Union_Circle_Square_Int_Int){.tag=Union_Circle_Square_Int_Int_Square, .as.v1=v6};
                    break;
                }
                default:
                {
                    abort();
                    break;
                }
            }
            Union_Circle_Square_Int_Int rest_2 = rest;
            v0 = other.invoke0(other.environment, rest_2);
            break;
        }
    }
    return v0;
}
_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_leaf(void *environment, int64_t n) {
    (void)environment;
    return (_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree){.tag=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Leaf, .as.v0=n};
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_area(void *environment, Union_Circle_Square_Int_Int shape) {
    (void)environment;
    int64_t v0 = 0;
    switch (shape.tag) {
        case Union_Circle_Square_Int_Int_Circle:
        {
            int64_t r = shape.as.v0;
            int64_t r_2 = shape.as.v0;
            v0 = int_mul(int_mul(3, r), r_2);
            break;
        }
        case Union_Circle_Square_Int_Int_Square:
        {
            int64_t w = shape.as.v1;
            int64_t w_2 = shape.as.v1;
            v0 = int_mul(w, w_2);
            break;
        }
    }
    return v0;
}
Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit entry(void *environment) {
    (void)environment;
    Union_Circle_Rect_Square_Int_Int_Int_Int v4 = (Union_Circle_Rect_Square_Int_Int_Int_Int){.tag=Union_Circle_Rect_Square_Int_Int_Int_Int_Rect, .as.v1=(Tuple_Int_Int){2, 5}};
    Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df v5 = (Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df){.environment=NULL, .invoke0=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_area};
    int64_t rect = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_rectOr(NULL, v4, v5);
    Union_Circle_Rect_Square_Int_Int_Int_Int v10 = (Union_Circle_Rect_Square_Int_Int_Int_Int){.tag=Union_Circle_Rect_Square_Int_Int_Int_Int_Circle, .as.v0=1};
    Union_Circle_Rect_Square_Int_Int_Int_Int v11 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_grow(NULL, v10);
    Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df v12 = (Callable_Union_Circle_Square_Int_Int_to_int64_t_f2581686df){.environment=NULL, .invoke0=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_area};
    int64_t circle = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_rectOr(NULL, v11, v12);
    Union_Square_Int side = (Union_Square_Int){.tag=Union_Square_Int_Square, .as.v0=3};
    Backing_Union_Square_Int back0 = {0};
    back0.read0 = side;
    Lens_Union_Square_Int v19 = (Lens_Union_Square_Int){.read=&back0.read0};
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_double(NULL, v19);
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree v23 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_leaf(NULL, 1);
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree v26 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_leaf(NULL, 2);
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree v29 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_leaf(NULL, 3);
    Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f *v31 = allocate_context(sizeof *v31);
    *v31 = (Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f){v26, v29};
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree v30 = (_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree){.tag=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Node, .as.v1=v31};
    Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f *v32 = allocate_context(sizeof *v32);
    *v32 = (Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexample_0165ee601f){v23, v30};
    _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree tree = (_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree){.tag=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree_Node, .as.v1=v32};
    Union_Square_Int side_2 = back0.read0;
    int64_t v35 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_total(NULL, tree);
    Tuple_Int_Int_Union_Square_Int_Int v36 = (Tuple_Int_Int_Union_Square_Int_Int){rect, circle, side_2, v35};
    return (Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit){.tag=Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed, .as.v0=v36};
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
int64_t int_add(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a + (uint64_t)b);
}
int64_t int_mul(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a * (uint64_t)b);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit result0 = entry(NULL);
    (void)result0;
    print_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(result0);
    putchar('\n');
    drop_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_Union_Square_Int(Union_Square_Int value) {
    (void)value;
    if (value.tag == Union_Square_Int_Square) {
        fputs("{\"kind\":\"variant\",\"name\":\"Square\",\"items\":[", stdout);
        print_int(value.as.v0);
        fputs("]}", stdout);
    }
}
void print_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[", stdout);
        putchar('[');
        print_int(value.as.v0.item0);
        putchar(',');
        print_int(value.as.v0.item1);
        putchar(',');
        print_Union_Square_Int(value.as.v0.item2);
        putchar(',');
        print_int(value.as.v0.item3);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Failed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[", stdout);
        fputs("null", stdout);
        fputs("]}", stdout);
    }
}
Unit drop_Union_Square_Int(Union_Square_Int value) {
    (void)value;
    return (Unit){0};
}
Unit drop_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed) {
        drop_Union_Square_Int(value.as.v0.item2);
    }
    return (Unit){0};
}
