#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
typedef struct laminar_string { size_t length; unsigned char bytes[]; } laminar_string;
typedef struct { unsigned char *bytes; size_t length; size_t capacity; } string_builder;
typedef struct Unit Unit;
typedef struct Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 Union_C0_C1_C2_C3_C4_C5_C6_C7_C8;
typedef struct Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a;
typedef struct Lens_Vector_Union_Empty_O_X Lens_Vector_Union_Empty_O_X;
typedef struct List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50;
typedef struct Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Vector_Union_Empty_O_X Vector_Union_Empty_O_X;
typedef struct Union_Empty_O_X Union_Empty_O_X;
typedef struct Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8;
typedef laminar_string *String;
typedef struct Union_Draw_Won_Union_Empty_O_X Union_Draw_Won_Union_Empty_O_X;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
typedef Unit (*Func_Vector_Union_Empty_O_X_to_Unit_c5c7bb6f34)(void *, Vector_Union_Empty_O_X);
struct Unit { unsigned char inhabitant; };
enum { Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0 = 0, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1 = 1, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2 = 2, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3 = 3, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4 = 4, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5 = 5, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6 = 6, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7 = 7, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8 = 8 };
struct Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 { uint32_t tag; union { Unit v0; Unit v1; Unit v2; Unit v3; Unit v4; Unit v5; Unit v6; Unit v7; Unit v8; } as; };
struct Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a { Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 item0; Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 item1; Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 item2; };
struct Lens_Vector_Union_Empty_O_X { Vector_Union_Empty_O_X *read; Func_Vector_Union_Empty_O_X_to_Unit_c5c7bb6f34 restore; void *context; };
enum { List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_nil = 0, List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons = 1 };
struct List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 { uint32_t tag; union { Unit v0; Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v1; } as; };
struct Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a { Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a item0; List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 item1; };
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Vector_Union_Empty_O_X { Union_Empty_O_X *elements; size_t length; size_t capacity; };
enum { Union_Empty_O_X_Empty = 0, Union_Empty_O_X_O = 1, Union_Empty_O_X_X = 2 };
struct Union_Empty_O_X { uint32_t tag; union { Unit v0; Unit v1; Unit v2; } as; };
enum { Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some = 0, Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None = 1 };
struct Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 { uint32_t tag; union { Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v0; Unit v1; } as; };
enum { Union_Draw_Won_Union_Empty_O_X_Draw = 0, Union_Draw_Won_Union_Empty_O_X_Won = 1 };
struct Union_Draw_Won_Union_Empty_O_X { uint32_t tag; union { Unit v0; Union_Empty_O_X v1; } as; };
typedef struct { Vector_Union_Empty_O_X read0; } Backing_Vector_Union_Empty_O_X;
static size_t live_contexts = 0;
void *allocate_context(size_t size);
void release_context(void *context);
void retain_context(void *context);
_Bool unique_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
laminar_string *string_share(laminar_string *s);
_Bool string_equals(laminar_string *s, const char *bytes, size_t length);
void builder_bytes(string_builder *b, const char *bytes, size_t length);
void builder_string(string_builder *b, laminar_string *s);
laminar_string *builder_finish(string_builder *b);
Union_Empty_O_X cellAt(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq, Lens_Vector_Union_Empty_O_X board);
Union_Draw_Won_Union_Empty_O_X game(void *environment);
Union_Empty_O_X lineOwner(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board);
Union_Empty_O_X winner(void *environment, Lens_Vector_Union_Empty_O_X board);
Unit render(void *environment, Lens_Vector_Union_Empty_O_X board);
Unit takeTurn(void *environment, Union_Empty_O_X player, Lens_Vector_Union_Empty_O_X board);
int64_t slot(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq);
String symbol(void *environment, Union_Empty_O_X c);
Union_Draw_Won_Union_Empty_O_X play(void *environment, Union_Empty_O_X player, int64_t turns, Lens_Vector_Union_Empty_O_X board);
String row(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board);
Union_Empty_O_X winnerIn(void *environment, List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 lines, Lens_Vector_Union_Empty_O_X board);
Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 parseSquare(void *environment, String input);
Union_Empty_O_X other(void *environment, Union_Empty_O_X player);
Union_Draw_Won_Union_Empty_O_X entry(void *environment);
Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value);
Union_Empty_O_X *vector_at_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value, int64_t index);
Union_Empty_O_X dup_Union_Empty_O_X(Union_Empty_O_X value);
Unit drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value);
Vector_Union_Empty_O_X vector_array_Vector_Union_Empty_O_X(int64_t length, Union_Empty_O_X init);
Unit drop_Union_Empty_O_X(Union_Empty_O_X value);
Union_Draw_Won_Union_Empty_O_X share_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value);
Union_Empty_O_X share_Union_Empty_O_X(Union_Empty_O_X value);
Unit host_print_Unit(String value);
Unit drop_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value);
void vector_drop_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value);
_Bool equals_Union_Empty_O_X(Union_Empty_O_X left, Union_Empty_O_X right);
_Bool equal_Union_Empty_O_X(Union_Empty_O_X left, Union_Empty_O_X right);
String host_input_String(String value);
List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value);
Unit drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value);
int64_t int_add(int64_t a, int64_t b);
void print_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value);
void print_Union_Empty_O_X(Union_Empty_O_X value);
Union_Empty_O_X cellAt(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
    int64_t v5 = slot(NULL, sq_2);
    Union_Empty_O_X *v7 = vector_at_Vector_Union_Empty_O_X(*board.read, v5);
    Union_Empty_O_X v9 = dup_Union_Empty_O_X((*v7));
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
    return v9;
}
Union_Draw_Won_Union_Empty_O_X game(void *environment) {
    (void)environment;
    Union_Empty_O_X v2 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
    Vector_Union_Empty_O_X board = vector_array_Vector_Union_Empty_O_X(9, v2);
    Union_Empty_O_X v6 = (Union_Empty_O_X){.tag=Union_Empty_O_X_X, .as.v2=(Unit){0}};
    Backing_Vector_Union_Empty_O_X back0 = {0};
    back0.read0 = board;
    Lens_Vector_Union_Empty_O_X v8 = (Lens_Vector_Union_Empty_O_X){.read=&back0.read0};
    Union_Draw_Won_Union_Empty_O_X result_2 = play(NULL, v6, 0, v8);
    Union_Draw_Won_Union_Empty_O_X result_2_2 = share_Union_Draw_Won_Union_Empty_O_X(result_2);
    Unit v12 = {0};
    (void)v12;
    switch (result_2_2.tag) {
        case Union_Draw_Won_Union_Empty_O_X_Won:
        {
            Union_Empty_O_X who = share_Union_Empty_O_X(result_2_2.as.v1);
            String v17 = symbol(NULL, who);
            string_builder v19 = {0};
            builder_bytes(&v19, "", 0);
            builder_string(&v19, v17);
            builder_bytes(&v19, " wins!", 6);
            String v18 = builder_finish(&v19);
            Unit v20 = host_print_Unit(v18);
            drop_Union_Empty_O_X(result_2_2.as.v1);
            v12 = v20;
            break;
        }
        case Union_Draw_Won_Union_Empty_O_X_Draw:
        {
            String v22 = string_new("It's a draw.", 12);
            v12 = host_print_Unit(v22);
            break;
        }
    }
    Union_Draw_Won_Union_Empty_O_X result_2_3 = share_Union_Draw_Won_Union_Empty_O_X(result_2);
    drop_Union_Draw_Won_Union_Empty_O_X(result_2);
    vector_drop_Vector_Union_Empty_O_X(back0.read0);
    return result_2_3;
}
Union_Empty_O_X lineOwner(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
    Union_Empty_O_X first = cellAt(NULL, a_2, board);
    Union_Empty_O_X first_2 = share_Union_Empty_O_X(first);
    Union_Empty_O_X v8 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
    bool v9 = (!equals_Union_Empty_O_X(first_2, v8));
    bool v10 = false;
    if (v9) {
        Union_Empty_O_X first_3 = share_Union_Empty_O_X(first);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
        Union_Empty_O_X v18 = cellAt(NULL, b_2, board);
        v10 = equals_Union_Empty_O_X(first_3, v18);
    }
    else {
        v10 = false;
    }
    bool v21 = false;
    if (v10) {
        Union_Empty_O_X first_4 = share_Union_Empty_O_X(first);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
        Union_Empty_O_X v29 = cellAt(NULL, c_2, board);
        v21 = equals_Union_Empty_O_X(first_4, v29);
    }
    else {
        v21 = false;
    }
    Union_Empty_O_X v32 = {0};
    if (v21) {
        v32 = share_Union_Empty_O_X(first);
    }
    else {
        v32 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
    }
    drop_Union_Empty_O_X(first);
    Union_Empty_O_X v4 = v32;
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
    return v4;
}
Union_Empty_O_X winner(void *environment, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v2 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, .as.v0=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v3 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, .as.v1=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v4 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, .as.v2=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v5 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v2, v3, v4};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v6 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, .as.v3=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v7 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v8 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, .as.v5=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v9 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v6, v7, v8};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v10 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, .as.v6=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v11 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, .as.v7=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v12 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, .as.v8=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v13 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v10, v11, v12};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v14 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, .as.v0=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v15 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, .as.v3=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v16 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, .as.v6=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v17 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v14, v15, v16};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v18 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, .as.v1=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v19 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v20 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, .as.v7=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v21 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v18, v19, v20};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v22 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, .as.v2=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v23 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, .as.v5=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v24 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, .as.v8=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v25 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v22, v23, v24};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v26 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, .as.v0=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v27 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v28 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, .as.v8=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v29 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v26, v27, v28};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v30 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, .as.v2=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v31 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v32 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, .as.v6=(Unit){0}};
    Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a v33 = (Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){v30, v31, v32};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v34 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_nil, .as.v0=(Unit){0}};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v36 = allocate_context(sizeof *v36);
    *v36 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v33, v34};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v35 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v36};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v38 = allocate_context(sizeof *v38);
    *v38 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v29, v35};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v37 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v38};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v40 = allocate_context(sizeof *v40);
    *v40 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v25, v37};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v39 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v40};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v42 = allocate_context(sizeof *v42);
    *v42 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v21, v39};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v41 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v42};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v44 = allocate_context(sizeof *v44);
    *v44 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v17, v41};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v43 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v44};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v46 = allocate_context(sizeof *v46);
    *v46 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v13, v43};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v45 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v46};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v48 = allocate_context(sizeof *v48);
    *v48 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v9, v45};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v47 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v48};
    Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a *v50 = allocate_context(sizeof *v50);
    *v50 = (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){v5, v47};
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 v49 = (List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50){.tag=List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons, .as.v1=v50};
    return winnerIn(NULL, v49, board);
}
Unit render(void *environment, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v3 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, .as.v0=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v4 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, .as.v1=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v5 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, .as.v2=(Unit){0}};
    String v6 = row(NULL, v3, v4, v5, board);
    host_print_Unit(v6);
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v12 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, .as.v3=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v13 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v14 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, .as.v5=(Unit){0}};
    String v15 = row(NULL, v12, v13, v14, board);
    host_print_Unit(v15);
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v21 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, .as.v6=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v22 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, .as.v7=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v23 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, .as.v8=(Unit){0}};
    String v24 = row(NULL, v21, v22, v23, board);
    return host_print_Unit(v24);
}
Unit takeTurn(void *environment, Union_Empty_O_X player, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_Empty_O_X player_2 = share_Union_Empty_O_X(player);
    String v4 = symbol(NULL, player_2);
    string_builder v6 = {0};
    builder_bytes(&v6, "", 0);
    builder_string(&v6, v4);
    builder_bytes(&v6, ", pick a square (1-9): ", 23);
    String v5 = builder_finish(&v6);
    String input = host_input_String(v5);
    String input_2 = string_share(input);
    Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v11 = parseSquare(NULL, input_2);
    Unit v12 = {0};
    switch (v11.tag) {
        case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None:
        {
            String v14 = string_new("Please pick a number from 1 to 9.", 33);
            host_print_Unit(v14);
            Union_Empty_O_X player_3 = share_Union_Empty_O_X(player);
            v12 = takeTurn(NULL, player_3, board);
            break;
        }
        case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some:
        {
            Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 square = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
            Union_Empty_O_X v27 = cellAt(NULL, square, board);
            Union_Empty_O_X v28 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
            bool v29 = (!equals_Union_Empty_O_X(v27, v28));
            Unit v30 = {0};
            if (v29) {
                String v32 = string_new("That square is taken.", 21);
                host_print_Unit(v32);
                Union_Empty_O_X player_4 = share_Union_Empty_O_X(player);
                v30 = takeTurn(NULL, player_4, board);
            }
            else {
                Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 square_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
                int64_t v45 = slot(NULL, square_2);
                Union_Empty_O_X *v47 = vector_at_Vector_Union_Empty_O_X(*board.read, v45);
                Union_Empty_O_X player_5 = dup_Union_Empty_O_X(player);
                Union_Empty_O_X v50 = (*v47);
                *v47 = player_5;
                drop_Union_Empty_O_X(v50);
                v30 = (Unit){0};
            }
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
            v12 = v30;
            break;
        }
    }
    string_drop(input);
    Unit v7 = v12;
    drop_Union_Empty_O_X(player);
    return v7;
}
int64_t slot(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
    int64_t v2 = 0;
    switch (sq_2.tag) {
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0:
        {
            v2 = 0;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1:
        {
            v2 = 1;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2:
        {
            v2 = 2;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3:
        {
            v2 = 3;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4:
        {
            v2 = 4;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5:
        {
            v2 = 5;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6:
        {
            v2 = 6;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7:
        {
            v2 = 7;
            break;
        }
        case Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8:
        {
            v2 = 8;
            break;
        }
    }
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
    return v2;
}
String symbol(void *environment, Union_Empty_O_X c) {
    (void)environment;
    Union_Empty_O_X c_2 = share_Union_Empty_O_X(c);
    String v2 = NULL;
    switch (c_2.tag) {
        case Union_Empty_O_X_Empty:
        {
            v2 = string_new(".", 1);
            break;
        }
        case Union_Empty_O_X_X:
        {
            v2 = string_new("X", 1);
            break;
        }
        case Union_Empty_O_X_O:
        {
            v2 = string_new("O", 1);
            break;
        }
    }
    drop_Union_Empty_O_X(c);
    return v2;
}
Union_Draw_Won_Union_Empty_O_X play(void *environment, Union_Empty_O_X player, int64_t turns, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    render(NULL, board);
    Union_Empty_O_X v6 = winner(NULL, board);
    Union_Draw_Won_Union_Empty_O_X v7 = {0};
    switch (v6.tag) {
        case Union_Empty_O_X_Empty:
        {
            Union_Draw_Won_Union_Empty_O_X v13 = {0};
            if (turns == 9) {
                v13 = (Union_Draw_Won_Union_Empty_O_X){.tag=Union_Draw_Won_Union_Empty_O_X_Draw, .as.v0=(Unit){0}};
            }
            else {
                Union_Empty_O_X player_2 = share_Union_Empty_O_X(player);
                takeTurn(NULL, player_2, board);
                Union_Empty_O_X player_3 = share_Union_Empty_O_X(player);
                Union_Empty_O_X v26 = other(NULL, player_3);
                v13 = play(NULL, v26, int_add(turns, 1), board);
            }
            v7 = v13;
            break;
        }
        default:
        {
            Union_Empty_O_X owner = share_Union_Empty_O_X(v6);
            Union_Draw_Won_Union_Empty_O_X v35 = (Union_Draw_Won_Union_Empty_O_X){.tag=Union_Draw_Won_Union_Empty_O_X_Won, .as.v1=owner};
            drop_Union_Empty_O_X(v6);
            v7 = v35;
            break;
        }
    }
    Union_Draw_Won_Union_Empty_O_X v3 = v7;
    drop_Union_Empty_O_X(player);
    return v3;
}
String row(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
    Union_Empty_O_X v5 = cellAt(NULL, a_2, board);
    String v6 = symbol(NULL, v5);
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
    Union_Empty_O_X v12 = cellAt(NULL, b_2, board);
    String v13 = symbol(NULL, v12);
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
    Union_Empty_O_X v19 = cellAt(NULL, c_2, board);
    String v20 = symbol(NULL, v19);
    string_builder v22 = {0};
    builder_bytes(&v22, "", 0);
    builder_string(&v22, v6);
    builder_bytes(&v22, " ", 1);
    builder_string(&v22, v13);
    builder_bytes(&v22, " ", 1);
    builder_string(&v22, v20);
    builder_bytes(&v22, "", 0);
    String v21 = builder_finish(&v22);
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
    return v21;
}
Union_Empty_O_X winnerIn(void *environment, List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 lines, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 lines_2 = share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(lines);
    Union_Empty_O_X v2 = {0};
    switch (lines_2.tag) {
        case List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_nil:
        {
            v2 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
            break;
        }
        case List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons:
        {
            Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a v4 = (unique_context(lines_2.as.v1) ? *lines_2.as.v1 : (Tuple_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C_158c57c23a){(Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_C7_C_12dbad2b8a){share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8((*lines_2.as.v1).item0.item0), share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8((*lines_2.as.v1).item0.item1), share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8((*lines_2.as.v1).item0.item2)}, share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50((*lines_2.as.v1).item1)});
            release_context(lines_2.as.v1);
            Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item0);
            Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item1);
            Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item2);
            Union_Empty_O_X v13 = lineOwner(NULL, a, b, c, board);
            Union_Empty_O_X v14 = {0};
            switch (v13.tag) {
                case Union_Empty_O_X_Empty:
                {
                    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 rest = share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(v4.item1);
                    v14 = winnerIn(NULL, rest, board);
                    break;
                }
                default:
                {
                    Union_Empty_O_X owner = share_Union_Empty_O_X(v13);
                    drop_Union_Empty_O_X(v13);
                    v14 = owner;
                    break;
                }
            }
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item0);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item1);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item2);
            drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(v4.item1);
            v2 = v14;
            break;
        }
    }
    drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(lines);
    return v2;
}
Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 parseSquare(void *environment, String input) {
    (void)environment;
    String input_2 = string_share(input);
    Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v2 = {0};
    if (string_equals(input_2, "1", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v3 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, .as.v0=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v3};
    }
    else if (string_equals(input_2, "2", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v5 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, .as.v1=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v5};
    }
    else if (string_equals(input_2, "3", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v7 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, .as.v2=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v7};
    }
    else if (string_equals(input_2, "4", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v9 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, .as.v3=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v9};
    }
    else if (string_equals(input_2, "5", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v11 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v11};
    }
    else if (string_equals(input_2, "6", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v13 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, .as.v5=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v13};
    }
    else if (string_equals(input_2, "7", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v15 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, .as.v6=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v15};
    }
    else if (string_equals(input_2, "8", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v17 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, .as.v7=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v17};
    }
    else if (string_equals(input_2, "9", 1)) {
        string_drop(input_2);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v19 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, .as.v8=(Unit){0}};
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some, .as.v0=v19};
    }
    else {
        string_drop(input_2);
        v2 = (Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None, .as.v1=(Unit){0}};
    }
    string_drop(input);
    return v2;
}
Union_Empty_O_X other(void *environment, Union_Empty_O_X player) {
    (void)environment;
    Union_Empty_O_X player_2 = share_Union_Empty_O_X(player);
    Union_Empty_O_X v2 = {0};
    switch (player_2.tag) {
        case Union_Empty_O_X_X:
        {
            v2 = (Union_Empty_O_X){.tag=Union_Empty_O_X_O, .as.v1=(Unit){0}};
            break;
        }
        default:
        {
            drop_Union_Empty_O_X(player_2);
            v2 = (Union_Empty_O_X){.tag=Union_Empty_O_X_X, .as.v2=(Unit){0}};
            break;
        }
    }
    drop_Union_Empty_O_X(player);
    return v2;
}
Union_Draw_Won_Union_Empty_O_X entry(void *environment) {
    (void)environment;
    return game(NULL);
}
Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value) {
    (void)value;
    return value;
}
Union_Empty_O_X *vector_at_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value, int64_t index) {
    if (index < 0 || (uint64_t)index >= value.length) {
        abort();
    }
    return &value.elements[(size_t)index];
}
Union_Empty_O_X dup_Union_Empty_O_X(Union_Empty_O_X value) {
    (void)value;
    Union_Empty_O_X copy = value;
    if (value.tag == Union_Empty_O_X_Empty) {
        copy.as.v0 = value.as.v0;
    }
    else if (value.tag == Union_Empty_O_X_O) {
        copy.as.v1 = value.as.v1;
    }
    else if (value.tag == Union_Empty_O_X_X) {
        copy.as.v2 = value.as.v2;
    }
    return copy;
}
Unit drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value) {
    (void)value;
    return (Unit){0};
}
Unit drop_Union_Empty_O_X(Union_Empty_O_X value) {
    (void)value;
    return (Unit){0};
}
Vector_Union_Empty_O_X vector_array_Vector_Union_Empty_O_X(int64_t length, Union_Empty_O_X init) {
    if (length < 0 || (uint64_t)length > SIZE_MAX / sizeof init) {
        abort();
    }
    Vector_Union_Empty_O_X value = {0};
    if (length == 0) {
        drop_Union_Empty_O_X(init);
        return value;
    }
    value.length = value.capacity = (size_t)length;
    value.elements = allocate_context(value.length * sizeof *value.elements);
    for (size_t i = 0; i + 1 < value.length; i++) {
        value.elements[i] = dup_Union_Empty_O_X(init);
    }
    value.elements[value.length - 1] = init;
    return value;
}
Union_Empty_O_X share_Union_Empty_O_X(Union_Empty_O_X value) {
    (void)value;
    return value;
}
Union_Draw_Won_Union_Empty_O_X share_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value) {
    (void)value;
    if (value.tag == Union_Draw_Won_Union_Empty_O_X_Won) {
        value.as.v1 = share_Union_Empty_O_X(value.as.v1);
    }
    return value;
}
Unit host_print_Unit(String value) {
    (void)value;
    if (value) {
        fwrite(value->bytes, 1, value->length, stdout);
    }
    putchar('\n');
    string_drop(value);
    return (Unit){0};
}
Unit drop_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value) {
    (void)value;
    if (value.tag == Union_Draw_Won_Union_Empty_O_X_Won) {
        drop_Union_Empty_O_X(value.as.v1);
    }
    return (Unit){0};
}
void vector_drop_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value) {
    if (value.elements && unique_context(value.elements)) {
        for (size_t i = 0; i < value.length; i++) {
            drop_Union_Empty_O_X(value.elements[i]);
        }
    }
    if (value.elements) {
        release_context(value.elements);
    }
}
_Bool equal_Union_Empty_O_X(Union_Empty_O_X left, Union_Empty_O_X right) {
    (void)left;
    (void)right;
    if (left.tag != right.tag) {
        return 0;
    }
    if (left.tag == Union_Empty_O_X_Empty) {
        return 1;
    }
    if (left.tag == Union_Empty_O_X_O) {
        return 1;
    }
    if (left.tag == Union_Empty_O_X_X) {
        return 1;
    }
    return 1;
}
_Bool equals_Union_Empty_O_X(Union_Empty_O_X left, Union_Empty_O_X right) {
    (void)left;
    (void)right;
    _Bool same = equal_Union_Empty_O_X(left, right);
    drop_Union_Empty_O_X(left);
    drop_Union_Empty_O_X(right);
    return same;
}
String host_input_String(String value) {
    (void)value;
    if (value) {
        fwrite(value->bytes, 1, value->length, stdout);
    }
    fflush(stdout);
    string_drop(value);
    string_builder line = {0};
    int c;
    while ((c = getchar()) != EOF && c != 10) {
        char byte = (char)c;
        builder_bytes(&line, &byte, 1);
    }
    return builder_finish(&line);
}
List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value) {
    (void)value;
    if (value.tag == List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons) {
        retain_context(value.as.v1);
    }
    return value;
}
Unit drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value) {
    (void)value;
    if (value.tag == List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons) {
        if (unique_context(value.as.v1)) {
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8((*value.as.v1).item0.item0);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8((*value.as.v1).item0.item1);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8((*value.as.v1).item0.item2);
            drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50((*value.as.v1).item1);
        }
        release_context(value.as.v1);
    }
    return (Unit){0};
}
laminar_string *string_new(const char *bytes, size_t length) {
    if (!length) {
        return NULL;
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
laminar_string *string_share(laminar_string *s) {
    if (s) {
        retain_context(s);
    }
    return s;
}
_Bool string_equals(laminar_string *s, const char *bytes, size_t length) {
    size_t n = s ? s->length : 0;
    return n == length && (!length || memcmp(s->bytes, bytes, length) == 0);
}
void builder_bytes(string_builder *b, const char *bytes, size_t length) {
    if (!length) {
        return;
    }
    if (b->length + length > b->capacity) {
        size_t capacity = b->capacity ? b->capacity : 16;
        while (capacity < b->length + length) {
            capacity *= 2;
        }
        unsigned char *grown = realloc(b->bytes, capacity);
        if (!grown) {
            abort();
        }
        b->bytes = grown;
        b->capacity = capacity;
    }
    memcpy(b->bytes + b->length, bytes, length);
    b->length += length;
}
void builder_string(string_builder *b, laminar_string *s) {
    if (s) {
        builder_bytes(b, (const char *)s->bytes, s->length);
        string_drop(s);
    }
}
laminar_string *builder_finish(string_builder *b) {
    laminar_string *s = string_new((const char *)b->bytes, b->length);
    free(b->bytes);
    return s;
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
void retain_context(void *context) {
    ++((size_t *)context)[-2];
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
int main(void) {
    Union_Draw_Won_Union_Empty_O_X result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_Union_Draw_Won_Union_Empty_O_X(result0);
    putchar('\n');
    drop_Union_Draw_Won_Union_Empty_O_X(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_Union_Empty_O_X(Union_Empty_O_X value) {
    (void)value;
    if (value.tag == Union_Empty_O_X_Empty) {
        fputs("{\"kind\":\"variant\",\"name\":\"Empty\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Empty_O_X_O) {
        fputs("{\"kind\":\"variant\",\"name\":\"O\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Empty_O_X_X) {
        fputs("{\"kind\":\"variant\",\"name\":\"X\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
}
void print_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value) {
    (void)value;
    if (value.tag == Union_Draw_Won_Union_Empty_O_X_Draw) {
        fputs("{\"kind\":\"variant\",\"name\":\"Draw\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Draw_Won_Union_Empty_O_X_Won) {
        fputs("{\"kind\":\"variant\",\"name\":\"Won\",\"items\":[", stdout);
        print_Union_Empty_O_X(value.as.v1);
        fputs("]}", stdout);
    }
}
