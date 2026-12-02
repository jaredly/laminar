#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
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
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Union_IndexOutOfBounds_Tuple_Int_Int Union_IndexOutOfBounds_Tuple_Int_Int;
typedef struct Union_Empty_O_X Union_Empty_O_X;
typedef struct Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8;
typedef laminar_string *String;
typedef struct Union_InvalidArrayLength_ResourceLimit_Int_String Union_InvalidArrayLength_ResourceLimit_Int_String;
typedef struct Tuple_String_String_String Tuple_String_String_String;
typedef struct Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String;
typedef struct Union_Draw_Won_Union_Empty_O_X Union_Draw_Won_Union_Empty_O_X;
typedef struct Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d;
typedef struct Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc;
typedef struct Union_IoError_Tuple_String_String_String Union_IoError_Tuple_String_String_String;
typedef struct Lens_Union_Empty_O_X Lens_Union_Empty_O_X;
typedef struct Outcome0 Outcome0;
typedef struct Outcome1 Outcome1;
typedef struct Outcome2 Outcome2;
typedef struct Outcome3 Outcome3;
typedef struct Outcome4 Outcome4;
typedef struct Outcome5 Outcome5;
typedef struct Outcome6 Outcome6;
typedef struct Outcome7 Outcome7;
typedef struct Outcome8 Outcome8;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
typedef Unit (*Func_Union_Empty_O_X_to_Unit_7f44176619)(void *, Union_Empty_O_X);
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
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
enum { Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds = 0 };
struct Union_IndexOutOfBounds_Tuple_Int_Int { uint32_t tag; union { Tuple_Int_Int v0; } as; };
enum { Union_Empty_O_X_Empty = 0, Union_Empty_O_X_O = 1, Union_Empty_O_X_X = 2 };
struct Union_Empty_O_X { uint32_t tag; union { Unit v0; Unit v1; Unit v2; } as; };
enum { Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some = 0, Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None = 1 };
struct Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 { uint32_t tag; union { Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v0; Unit v1; } as; };
enum { Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength = 0, Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit = 1 };
struct Union_InvalidArrayLength_ResourceLimit_Int_String { uint32_t tag; union { int64_t v0; String v1; } as; };
struct Tuple_String_String_String { String item0; String item1; String item2; };
enum { Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds = 0, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError = 1 };
struct Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String { uint32_t tag; union { Tuple_Int_Int v0; Tuple_String_String_String v1; } as; };
enum { Union_Draw_Won_Union_Empty_O_X_Draw = 0, Union_Draw_Won_Union_Empty_O_X_Won = 1 };
struct Union_Draw_Won_Union_Empty_O_X { uint32_t tag; union { Unit v0; Union_Empty_O_X v1; } as; };
enum { Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IndexOutOfBounds = 0, Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_InvalidArrayLength = 1, Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IoError = 2, Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_ResourceLimit = 3 };
struct Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d { uint32_t tag; union { Tuple_Int_Int v0; int64_t v1; Tuple_String_String_String v2; String v3; } as; };
enum { Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Completed = 0, Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Failed = 1 };
struct Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc { uint32_t tag; union { Union_Draw_Won_Union_Empty_O_X v0; Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d v1; } as; };
enum { Union_IoError_Tuple_String_String_String_IoError = 0 };
struct Union_IoError_Tuple_String_String_String { uint32_t tag; union { Tuple_String_String_String v0; } as; };
struct Lens_Union_Empty_O_X { Union_Empty_O_X *read; Func_Union_Empty_O_X_to_Unit_7f44176619 restore; void *context; };
struct Outcome0 { bool failed; union { String ok; Union_IndexOutOfBounds_Tuple_Int_Int error; } as; };
struct Outcome1 { bool failed; union { Union_Draw_Won_Union_Empty_O_X ok; Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String error; } as; };
struct Outcome2 { bool failed; union { Union_Empty_O_X ok; Union_IndexOutOfBounds_Tuple_Int_Int error; } as; };
struct Outcome3 { bool failed; union { Lens_Union_Empty_O_X ok; Union_IndexOutOfBounds_Tuple_Int_Int error; } as; };
struct Outcome4 { bool failed; union { Unit ok; Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String error; } as; };
struct Outcome5 { bool failed; union { String ok; Union_IoError_Tuple_String_String_String error; } as; };
struct Outcome6 { bool failed; union { Vector_Union_Empty_O_X ok; Union_InvalidArrayLength_ResourceLimit_Int_String error; } as; };
struct Outcome7 { bool failed; union { Union_Draw_Won_Union_Empty_O_X ok; Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d error; } as; };
struct Outcome8 { bool failed; union { Unit ok; Union_IoError_Tuple_String_String_String error; } as; };
typedef struct { Vector_Union_Empty_O_X read0; } Backing_Vector_Union_Empty_O_X;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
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
void print_string(laminar_string *s);
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(void *environment, Union_Empty_O_X c);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winnerIn(void *environment, List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 lines, Lens_Vector_Union_Empty_O_X board);
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_takeTurn(void *environment, Union_Empty_O_X player, Lens_Vector_Union_Empty_O_X board);
Outcome7 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_game(void *environment);
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_play(void *environment, Union_Empty_O_X player, int64_t turns, Lens_Vector_Union_Empty_O_X board);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_lineOwner(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board);
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_render(void *environment, Lens_Vector_Union_Empty_O_X board);
Union_Empty_O_X _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_other(void *environment, Union_Empty_O_X player);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_row(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq, Lens_Vector_Union_Empty_O_X board);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winner(void *environment, Lens_Vector_Union_Empty_O_X board);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_slot(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq);
Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_parseSquare(void *environment, String input);
Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc entry(void *environment);
Outcome6 native0(void *environment, int64_t arg0, Union_Empty_O_X arg1);
Unit drop_Union_Empty_O_X(Union_Empty_O_X value);
Vector_Union_Empty_O_X vector_array_Vector_Union_Empty_O_X(int64_t length, Union_Empty_O_X init);
Union_Empty_O_X dup_Union_Empty_O_X(Union_Empty_O_X value);
Outcome5 native1(void *environment, String arg0);
Outcome3 native2(void *environment, int64_t arg0, Lens_Vector_Union_Empty_O_X arg1);
Union_Empty_O_X *vector_at_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value, int64_t index);
Outcome8 native3(void *environment, String arg0);
Union_Empty_O_X share_Union_Empty_O_X(Union_Empty_O_X value);
List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value);
Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value);
Unit drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value);
Unit drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value);
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error0(Union_IoError_Tuple_String_String_String from);
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error1(Union_IndexOutOfBounds_Tuple_Int_Int from);
_Bool equals_Union_Empty_O_X(Union_Empty_O_X left, Union_Empty_O_X right);
_Bool equal_Union_Empty_O_X(Union_Empty_O_X left, Union_Empty_O_X right);
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d convert_error2(Union_InvalidArrayLength_ResourceLimit_Int_String from);
void vector_drop_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value);
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d convert_error3(Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String from);
Union_Draw_Won_Union_Empty_O_X share_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value);
Unit drop_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value);
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d convert_error4(Union_IoError_Tuple_String_String_String from);
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d share_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d value);
Unit drop_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d value);
int64_t int_add(int64_t a, int64_t b);
void print_int(int64_t value);
void print_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc(Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc value);
void print_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value);
void print_Union_Empty_O_X(Union_Empty_O_X value);
void print_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d value);
Unit drop_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc(Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc value);
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(void *environment, Union_Empty_O_X c) {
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
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winnerIn(void *environment, List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 lines, Lens_Vector_Union_Empty_O_X board) {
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
            Outcome2 raised0 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_lineOwner(NULL, a, b, c, board);
            if (__builtin_expect(raised0.failed, 0)) {
                drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(v4.item1);
                drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item2);
                drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item1);
                drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item0);
                drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(lines);
                return (Outcome2){.failed = true, .as.error = raised0.as.error};
            }
            Union_Empty_O_X v13 = raised0.as.ok;
            Union_Empty_O_X v14 = {0};
            switch (v13.tag) {
                case Union_Empty_O_X_Empty:
                {
                    List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 rest = share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(v4.item1);
                    Outcome2 raised1 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winnerIn(NULL, rest, board);
                    if (__builtin_expect(raised1.failed, 0)) {
                        drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(v4.item1);
                        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item2);
                        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item1);
                        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v4.item0.item0);
                        drop_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(lines);
                        return (Outcome2){.failed = true, .as.error = raised1.as.error};
                    }
                    v14 = raised1.as.ok;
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
    return (Outcome2){.as.ok = v2};
}
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_takeTurn(void *environment, Union_Empty_O_X player, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_Empty_O_X player_2 = share_Union_Empty_O_X(player);
    String v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(NULL, player_2);
    string_builder v6 = {0};
    builder_bytes(&v6, "", 0);
    builder_string(&v6, v4);
    builder_bytes(&v6, ", pick a square (1-9): ", 23);
    String v5 = builder_finish(&v6);
    Outcome5 raised2 = native1(NULL, v5);
    if (__builtin_expect(raised2.failed, 0)) {
        drop_Union_Empty_O_X(player);
        return (Outcome4){.failed = true, .as.error = convert_error0(raised2.as.error)};
    }
    String input = raised2.as.ok;
    String input_2 = string_share(input);
    Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v11 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_parseSquare(NULL, input_2);
    Unit v12 = {0};
    switch (v11.tag) {
        case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_None:
        {
            String v14 = string_new("Please pick a number from 1 to 9.", 33);
            Outcome8 raised3 = native3(NULL, v14);
            if (__builtin_expect(raised3.failed, 0)) {
                string_drop(input);
                drop_Union_Empty_O_X(player);
                return (Outcome4){.failed = true, .as.error = convert_error0(raised3.as.error)};
            }
            Union_Empty_O_X player_3 = share_Union_Empty_O_X(player);
            Outcome4 raised4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_takeTurn(NULL, player_3, board);
            if (__builtin_expect(raised4.failed, 0)) {
                string_drop(input);
                drop_Union_Empty_O_X(player);
                return (Outcome4){.failed = true, .as.error = raised4.as.error};
            }
            v12 = raised4.as.ok;
            break;
        }
        case Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Some:
        {
            Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 square = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
            Outcome2 raised5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, square, board);
            if (__builtin_expect(raised5.failed, 0)) {
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
                string_drop(input);
                drop_Union_Empty_O_X(player);
                return (Outcome4){.failed = true, .as.error = convert_error1(raised5.as.error)};
            }
            Union_Empty_O_X v27 = raised5.as.ok;
            Union_Empty_O_X v28 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
            bool v29 = (!equals_Union_Empty_O_X(v27, v28));
            Unit v30 = {0};
            if (v29) {
                String v32 = string_new("That square is taken.", 21);
                Outcome8 raised6 = native3(NULL, v32);
                if (__builtin_expect(raised6.failed, 0)) {
                    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
                    string_drop(input);
                    drop_Union_Empty_O_X(player);
                    return (Outcome4){.failed = true, .as.error = convert_error0(raised6.as.error)};
                }
                Union_Empty_O_X player_4 = share_Union_Empty_O_X(player);
                Outcome4 raised7 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_takeTurn(NULL, player_4, board);
                if (__builtin_expect(raised7.failed, 0)) {
                    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
                    string_drop(input);
                    drop_Union_Empty_O_X(player);
                    return (Outcome4){.failed = true, .as.error = raised7.as.error};
                }
                v30 = raised7.as.ok;
            }
            else {
                Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 square_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
                int64_t v45 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_slot(NULL, square_2);
                Lens_Vector_Union_Empty_O_X v47 = (Lens_Vector_Union_Empty_O_X){.read=board.read};
                Outcome3 raised8 = native2(NULL, v45, v47);
                if (__builtin_expect(raised8.failed, 0)) {
                    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(v11.as.v0);
                    string_drop(input);
                    drop_Union_Empty_O_X(player);
                    return (Outcome4){.failed = true, .as.error = convert_error1(raised8.as.error)};
                }
                Lens_Union_Empty_O_X v46 = raised8.as.ok;
                Union_Empty_O_X player_5 = dup_Union_Empty_O_X(player);
                Union_Empty_O_X v50 = *v46.read;
                if (v46.restore) {
                    v46.restore(v46.context, player_5);
                }
                else {
                    *v46.read = player_5;
                }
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
    return (Outcome4){.as.ok = v7};
}
Outcome7 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_game(void *environment) {
    (void)environment;
    Union_Empty_O_X v2 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
    Outcome6 raised9 = native0(NULL, 9, v2);
    if (__builtin_expect(raised9.failed, 0)) {
        return (Outcome7){.failed = true, .as.error = convert_error2(raised9.as.error)};
    }
    Vector_Union_Empty_O_X board = raised9.as.ok;
    Union_Empty_O_X v6 = (Union_Empty_O_X){.tag=Union_Empty_O_X_X, .as.v2=(Unit){0}};
    Backing_Vector_Union_Empty_O_X back0 = {0};
    back0.read0 = board;
    Lens_Vector_Union_Empty_O_X v8 = (Lens_Vector_Union_Empty_O_X){.read=&back0.read0};
    Outcome1 raised10 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_play(NULL, v6, 0, v8);
    if (__builtin_expect(raised10.failed, 0)) {
        vector_drop_Vector_Union_Empty_O_X(back0.read0);
        return (Outcome7){.failed = true, .as.error = convert_error3(raised10.as.error)};
    }
    Union_Draw_Won_Union_Empty_O_X result_2 = raised10.as.ok;
    Union_Draw_Won_Union_Empty_O_X result_2_2 = share_Union_Draw_Won_Union_Empty_O_X(result_2);
    Unit v12 = {0};
    (void)v12;
    switch (result_2_2.tag) {
        case Union_Draw_Won_Union_Empty_O_X_Won:
        {
            Union_Empty_O_X who = share_Union_Empty_O_X(result_2_2.as.v1);
            String v17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(NULL, who);
            string_builder v19 = {0};
            builder_bytes(&v19, "", 0);
            builder_string(&v19, v17);
            builder_bytes(&v19, " wins!", 6);
            String v18 = builder_finish(&v19);
            Outcome8 raised11 = native3(NULL, v18);
            if (__builtin_expect(raised11.failed, 0)) {
                drop_Union_Empty_O_X(result_2_2.as.v1);
                drop_Union_Draw_Won_Union_Empty_O_X(result_2);
                vector_drop_Vector_Union_Empty_O_X(back0.read0);
                return (Outcome7){.failed = true, .as.error = convert_error4(raised11.as.error)};
            }
            Unit v20 = raised11.as.ok;
            drop_Union_Empty_O_X(result_2_2.as.v1);
            v12 = v20;
            break;
        }
        case Union_Draw_Won_Union_Empty_O_X_Draw:
        {
            String v22 = string_new("It's a draw.", 12);
            Outcome8 raised12 = native3(NULL, v22);
            if (__builtin_expect(raised12.failed, 0)) {
                drop_Union_Draw_Won_Union_Empty_O_X(result_2);
                vector_drop_Vector_Union_Empty_O_X(back0.read0);
                return (Outcome7){.failed = true, .as.error = convert_error4(raised12.as.error)};
            }
            v12 = raised12.as.ok;
            break;
        }
    }
    Union_Draw_Won_Union_Empty_O_X result_2_3 = share_Union_Draw_Won_Union_Empty_O_X(result_2);
    drop_Union_Draw_Won_Union_Empty_O_X(result_2);
    vector_drop_Vector_Union_Empty_O_X(back0.read0);
    return (Outcome7){.as.ok = result_2_3};
}
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_play(void *environment, Union_Empty_O_X player, int64_t turns, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Outcome4 raised13 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_render(NULL, board);
    if (__builtin_expect(raised13.failed, 0)) {
        drop_Union_Empty_O_X(player);
        return (Outcome1){.failed = true, .as.error = raised13.as.error};
    }
    Outcome2 raised14 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winner(NULL, board);
    if (__builtin_expect(raised14.failed, 0)) {
        drop_Union_Empty_O_X(player);
        return (Outcome1){.failed = true, .as.error = convert_error1(raised14.as.error)};
    }
    Union_Empty_O_X v6 = raised14.as.ok;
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
                Outcome4 raised15 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_takeTurn(NULL, player_2, board);
                if (__builtin_expect(raised15.failed, 0)) {
                    drop_Union_Empty_O_X(player);
                    return (Outcome1){.failed = true, .as.error = raised15.as.error};
                }
                Union_Empty_O_X player_3 = share_Union_Empty_O_X(player);
                Union_Empty_O_X v26 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_other(NULL, player_3);
                Outcome1 raised16 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_play(NULL, v26, int_add(turns, 1), board);
                if (__builtin_expect(raised16.failed, 0)) {
                    drop_Union_Empty_O_X(player);
                    return (Outcome1){.failed = true, .as.error = raised16.as.error};
                }
                v13 = raised16.as.ok;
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
    return (Outcome1){.as.ok = v3};
}
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_lineOwner(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
    Outcome2 raised17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, a_2, board);
    if (__builtin_expect(raised17.failed, 0)) {
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
        return (Outcome2){.failed = true, .as.error = raised17.as.error};
    }
    Union_Empty_O_X first = raised17.as.ok;
    Union_Empty_O_X first_2 = share_Union_Empty_O_X(first);
    Union_Empty_O_X v8 = (Union_Empty_O_X){.tag=Union_Empty_O_X_Empty, .as.v0=(Unit){0}};
    bool v9 = (!equals_Union_Empty_O_X(first_2, v8));
    bool v10 = false;
    if (v9) {
        Union_Empty_O_X first_3 = share_Union_Empty_O_X(first);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
        Outcome2 raised18 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, b_2, board);
        if (__builtin_expect(raised18.failed, 0)) {
            drop_Union_Empty_O_X(first_3);
            if (((Callable_Value_196fc0868a){0}).dispose) {
                ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
            }
            drop_Union_Empty_O_X(first);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
            return (Outcome2){.failed = true, .as.error = raised18.as.error};
        }
        Union_Empty_O_X v18 = raised18.as.ok;
        v10 = equals_Union_Empty_O_X(first_3, v18);
    }
    else {
        v10 = false;
    }
    bool v21 = false;
    if (v10) {
        Union_Empty_O_X first_4 = share_Union_Empty_O_X(first);
        Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
        Outcome2 raised19 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, c_2, board);
        if (__builtin_expect(raised19.failed, 0)) {
            drop_Union_Empty_O_X(first_4);
            if (((Callable_Value_196fc0868a){0}).dispose) {
                ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
            }
            drop_Union_Empty_O_X(first);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
            drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
            return (Outcome2){.failed = true, .as.error = raised19.as.error};
        }
        Union_Empty_O_X v29 = raised19.as.ok;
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
    return (Outcome2){.as.ok = v4};
}
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_render(void *environment, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v3 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C0, .as.v0=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v4 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C1, .as.v1=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v5 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C2, .as.v2=(Unit){0}};
    Outcome0 raised20 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_row(NULL, v3, v4, v5, board);
    if (__builtin_expect(raised20.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome4){.failed = true, .as.error = convert_error1(raised20.as.error)};
    }
    String v6 = raised20.as.ok;
    Outcome8 raised21 = native3(NULL, v6);
    if (__builtin_expect(raised21.failed, 0)) {
        return (Outcome4){.failed = true, .as.error = convert_error0(raised21.as.error)};
    }
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v12 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C3, .as.v3=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v13 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C4, .as.v4=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v14 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C5, .as.v5=(Unit){0}};
    Outcome0 raised22 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_row(NULL, v12, v13, v14, board);
    if (__builtin_expect(raised22.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome4){.failed = true, .as.error = convert_error1(raised22.as.error)};
    }
    String v15 = raised22.as.ok;
    Outcome8 raised23 = native3(NULL, v15);
    if (__builtin_expect(raised23.failed, 0)) {
        return (Outcome4){.failed = true, .as.error = convert_error0(raised23.as.error)};
    }
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v21 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C6, .as.v6=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v22 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C7, .as.v7=(Unit){0}};
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 v23 = (Union_C0_C1_C2_C3_C4_C5_C6_C7_C8){.tag=Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_C8, .as.v8=(Unit){0}};
    Outcome0 raised24 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_row(NULL, v21, v22, v23, board);
    if (__builtin_expect(raised24.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome4){.failed = true, .as.error = convert_error1(raised24.as.error)};
    }
    String v24 = raised24.as.ok;
    Outcome8 raised25 = native3(NULL, v24);
    if (__builtin_expect(raised25.failed, 0)) {
        return (Outcome4){.failed = true, .as.error = convert_error0(raised25.as.error)};
    }
    Unit v25 = raised25.as.ok;
    return (Outcome4){.as.ok = v25};
}
Union_Empty_O_X _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_other(void *environment, Union_Empty_O_X player) {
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
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_row(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 a_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
    Outcome2 raised26 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, a_2, board);
    if (__builtin_expect(raised26.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
        return (Outcome0){.failed = true, .as.error = raised26.as.error};
    }
    Union_Empty_O_X v5 = raised26.as.ok;
    String v6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(NULL, v5);
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 b_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
    Outcome2 raised27 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, b_2, board);
    if (__builtin_expect(raised27.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        string_drop(v6);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
        return (Outcome0){.failed = true, .as.error = raised27.as.error};
    }
    Union_Empty_O_X v12 = raised27.as.ok;
    String v13 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(NULL, v12);
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 c_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
    Outcome2 raised28 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(NULL, c_2, board);
    if (__builtin_expect(raised28.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        string_drop(v13);
        string_drop(v6);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(c);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(b);
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(a);
        return (Outcome0){.failed = true, .as.error = raised28.as.error};
    }
    Union_Empty_O_X v19 = raised28.as.ok;
    String v20 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_symbol(NULL, v19);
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
    return (Outcome0){.as.ok = v21};
}
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_cellAt(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq, Lens_Vector_Union_Empty_O_X board) {
    (void)environment;
    Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq_2 = share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
    int64_t v5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_slot(NULL, sq_2);
    Lens_Vector_Union_Empty_O_X v7 = (Lens_Vector_Union_Empty_O_X){.read=board.read};
    Outcome3 raised29 = native2(NULL, v5, v7);
    if (__builtin_expect(raised29.failed, 0)) {
        drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
        return (Outcome2){.failed = true, .as.error = raised29.as.error};
    }
    Lens_Union_Empty_O_X v6 = raised29.as.ok;
    Union_Empty_O_X v9 = dup_Union_Empty_O_X(*v6.read);
    Union_Empty_O_X v10 = *v6.read;
    if (v6.restore) {
        v6.restore(v6.context, v10);
    }
    else {
    }
    drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(sq);
    return (Outcome2){.as.ok = v9};
}
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winner(void *environment, Lens_Vector_Union_Empty_O_X board) {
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
    Outcome2 raised30 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_winnerIn(NULL, v49, board);
    if (__builtin_expect(raised30.failed, 0)) {
        return (Outcome2){.failed = true, .as.error = raised30.as.error};
    }
    Union_Empty_O_X v51 = raised30.as.ok;
    return (Outcome2){.as.ok = v51};
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_slot(void *environment, Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 sq) {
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
Option_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_parseSquare(void *environment, String input) {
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
Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc entry(void *environment) {
    (void)environment;
    Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d v1 = (Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d){0};
    Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc v0 = {0};
     {
        Outcome7 raised32 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ftic_u2d_tac_u2d_toe_u25_2Elm_u40_game(NULL);
        if (__builtin_expect(raised32.failed, 0)) {
            v1 = raised32.as.error;
            goto catch31;
        }
        Union_Draw_Won_Union_Empty_O_X v3 = raised32.as.ok;
        v0 = (Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc){.tag=Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Completed, .as.v0=v3};
        goto caught31;
    }
    catch31: ;
     {
        Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc v5 = {0};
        Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d error = share_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(v1);
        Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc v8 = (Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc){.tag=Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Failed, .as.v1=error};
        drop_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(v1);
        v5 = v8;
        v0 = v5;
    }
    caught31: ;
    return v0;
}
Unit drop_Union_Empty_O_X(Union_Empty_O_X value) {
    (void)value;
    return (Unit){0};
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
Outcome6 native0(void *environment, int64_t arg0, Union_Empty_O_X arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg0 < 0) {
        drop_Union_Empty_O_X(arg1);
        return (Outcome6){.failed=true, .as.error=(Union_InvalidArrayLength_ResourceLimit_Int_String){.tag=Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength, .as.v0=arg0}};
    }
    if ((uint64_t)arg0 > 2147483647 || (uint64_t)arg0 > (2147483647 - 2 * sizeof(size_t)) / sizeof arg1) {
        drop_Union_Empty_O_X(arg1);
        return (Outcome6){.failed=true, .as.error=(Union_InvalidArrayLength_ResourceLimit_Int_String){.tag=Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit, .as.v1=string_new("array exceeds the supported collection size", 43)}};
    }
    return (Outcome6){.as.ok = vector_array_Vector_Union_Empty_O_X(arg0, arg1)};
}
Outcome5 native1(void *environment, String arg0) {
    (void)environment;
    (void)arg0;
    int outputFailed = 0;
    if (arg0 && fwrite(arg0->bytes, 1, arg0->length, stdout) != arg0->length) {
        outputFailed = 1;
    }
    if (fflush(stdout) != 0) outputFailed = 1;
    string_drop(arg0);
    if (outputFailed) {
        int savedError = errno ? errno : EIO;
        return (Outcome5){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("getInput", 8), .item2=string_new("stdout", 6)}}};
    }
    string_builder line = {0};
    int input;
    while ((input = getchar()) != EOF && input != 10) {
        char byte = (char)input;
        builder_bytes(&line, &byte, 1);
    }
    if (ferror(stdin)) {
        int savedError = errno ? errno : EIO;
        free(line.bytes);
        return (Outcome5){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("getInput", 8), .item2=string_new("stdin", 5)}}};
    }
    return (Outcome5){.as.ok = builder_finish(&line)};
}
Union_Empty_O_X *vector_at_Vector_Union_Empty_O_X(Vector_Union_Empty_O_X value, int64_t index) {
    if (index < 0 || (uint64_t)index >= value.length) {
        abort();
    }
    return &value.elements[(size_t)index];
}
Outcome3 native2(void *environment, int64_t arg0, Lens_Vector_Union_Empty_O_X arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg0 < 0 || arg0 >= (int64_t)(*arg1.read).length) {
        return (Outcome3){.failed=true, .as.error=(Union_IndexOutOfBounds_Tuple_Int_Int){.tag=Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v0=(Tuple_Int_Int){.item0=arg0, .item1=(int64_t)(*arg1.read).length}}};
    }
    Union_Empty_O_X *at = vector_at_Vector_Union_Empty_O_X(*arg1.read, arg0);
    return (Outcome3){.as.ok = (Lens_Union_Empty_O_X){.read=at}};
}
Outcome8 native3(void *environment, String arg0) {
    (void)environment;
    (void)arg0;
    int outputFailed = 0;
    if (arg0 && fwrite(arg0->bytes, 1, arg0->length, stdout) != arg0->length) {
        outputFailed = 1;
    }
    if (fputc('\n', stdout) == EOF) {
        outputFailed = 1;
    }
    if (fflush(stdout) != 0) outputFailed = 1;
    string_drop(arg0);
    if (outputFailed) {
        int savedError = errno ? errno : EIO;
        return (Outcome8){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("print", 5), .item2=string_new("stdout", 6)}}};
    }
    return (Outcome8){.as.ok = (Unit){0}};
}
Union_Empty_O_X share_Union_Empty_O_X(Union_Empty_O_X value) {
    (void)value;
    return value;
}
List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 share_List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50(List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50 value) {
    (void)value;
    if (value.tag == List_Tuple_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8_Union_C0_C1_C2_C3_C4_C5_C6_39fc763e50_cons) {
        retain_context(value.as.v1);
    }
    return value;
}
Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 share_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value) {
    (void)value;
    return value;
}
Unit drop_Union_C0_C1_C2_C3_C4_C5_C6_C7_C8(Union_C0_C1_C2_C3_C4_C5_C6_C7_C8 value) {
    (void)value;
    return (Unit){0};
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
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error0(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v1 = from.as.v0};
    }
    abort();
}
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error1(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, .as.v0 = from.as.v0};
    }
    abort();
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
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d convert_error2(Union_InvalidArrayLength_ResourceLimit_Int_String from) {
    if (from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength) {
        return (Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d){.tag = Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_InvalidArrayLength, .as.v1 = from.as.v0};
    }
    if (from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit) {
        return (Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d){.tag = Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_ResourceLimit, .as.v3 = from.as.v1};
    }
    abort();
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
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d convert_error3(Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String from) {
    if (from.tag == Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds) {
        return (Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d){.tag = Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IndexOutOfBounds, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError) {
        return (Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d){.tag = Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IoError, .as.v2 = from.as.v1};
    }
    abort();
}
Union_Draw_Won_Union_Empty_O_X share_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value) {
    (void)value;
    if (value.tag == Union_Draw_Won_Union_Empty_O_X_Won) {
        value.as.v1 = share_Union_Empty_O_X(value.as.v1);
    }
    return value;
}
Unit drop_Union_Draw_Won_Union_Empty_O_X(Union_Draw_Won_Union_Empty_O_X value) {
    (void)value;
    if (value.tag == Union_Draw_Won_Union_Empty_O_X_Won) {
        drop_Union_Empty_O_X(value.as.v1);
    }
    return (Unit){0};
}
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d convert_error4(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d){.tag = Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IoError, .as.v2 = from.as.v0};
    }
    abort();
}
Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d share_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d value) {
    (void)value;
    if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IoError) {
        value.as.v2 = (Tuple_String_String_String){string_share(value.as.v2.item0), string_share(value.as.v2.item1), string_share(value.as.v2.item2)};
    }
    else if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_ResourceLimit) {
        value.as.v3 = string_share(value.as.v3);
    }
    return value;
}
Unit drop_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d value) {
    (void)value;
    if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IoError) {
        string_drop(value.as.v2.item0);
        string_drop(value.as.v2.item1);
        string_drop(value.as.v2.item2);
    }
    else if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_ResourceLimit) {
        string_drop(value.as.v3);
    }
    return (Unit){0};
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
    if (length > SIZE_MAX - b->length) {
        laminar_out_of_memory("string building");
    }
    if (b->length + length > b->capacity) {
        size_t capacity = b->capacity ? b->capacity : 16;
        while (capacity < b->length + length) {
            capacity = capacity > SIZE_MAX / 2 ? b->length + length : capacity * 2;
        }
        unsigned char *grown = realloc(b->bytes, capacity);
        if (!grown) {
            laminar_out_of_memory("string building");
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
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc(result0);
    putchar('\n');
    drop_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc(result0);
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
void print_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d value) {
    (void)value;
    if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IndexOutOfBounds) {
        fputs("{\"kind\":\"variant\",\"name\":\"IndexOutOfBounds\",\"items\":[", stdout);
        putchar('[');
        print_int(value.as.v0.item0);
        putchar(',');
        print_int(value.as.v0.item1);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_InvalidArrayLength) {
        fputs("{\"kind\":\"variant\",\"name\":\"InvalidArrayLength\",\"items\":[", stdout);
        print_int(value.as.v1);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_IoError) {
        fputs("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[", stdout);
        putchar('[');
        print_string(value.as.v2.item0);
        putchar(',');
        print_string(value.as.v2.item1);
        putchar(',');
        print_string(value.as.v2.item2);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d_ResourceLimit) {
        fputs("{\"kind\":\"variant\",\"name\":\"ResourceLimit\",\"items\":[", stdout);
        print_string(value.as.v3);
        fputs("]}", stdout);
    }
}
void print_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc(Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Completed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[", stdout);
        print_Union_Draw_Won_Union_Empty_O_X(value.as.v0);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Failed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[", stdout);
        print_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(value.as.v1);
        fputs("]}", stdout);
    }
}
Unit drop_Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc(Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Completed) {
        drop_Union_Draw_Won_Union_Empty_O_X(value.as.v0);
    }
    else if (value.tag == Union_Completed_Failed_Union_Draw_Won_Union_Empty_O_X_Union_IndexOutOf_84d8c8b9cc_Failed) {
        drop_Union_IndexOutOfBounds_InvalidArrayLength_IoError_ResourceLimit_Tuple__ba07c39d9d(value.as.v1);
    }
    return (Unit){0};
}
