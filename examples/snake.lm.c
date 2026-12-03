#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
#include <poll.h>
#include <termios.h>
#include <unistd.h>
#include <time.h>
#include <string.h>
typedef struct laminar_string { size_t length; unsigned char bytes[]; } laminar_string;
typedef struct { unsigned char *bytes; size_t length; size_t capacity; } string_builder;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef laminar_string *String;
typedef struct Unit Unit;
typedef struct Union_Down_Left_Right_Up Union_Down_Left_Right_Up;
typedef struct Tuple_String_Union_Down_Left_Right_Up Tuple_String_Union_Down_Left_Right_Up;
typedef struct Tuple_String_String_String Tuple_String_String_String;
typedef struct Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String;
typedef struct Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String;
typedef struct Union_InvalidRandomBound_Int Union_InvalidRandomBound_Int;
typedef struct List_Tuple_Int_Int List_Tuple_Int_Int;
typedef struct Tuple_Tuple_Int_Int_List_Tuple_Int_Int Tuple_Tuple_Int_Int_List_Tuple_Int_Int;
typedef struct Union_IoError_Tuple_String_String_String Union_IoError_Tuple_String_String_String;
typedef struct Outcome0 Outcome0;
typedef struct Outcome1 Outcome1;
typedef struct Outcome2 Outcome2;
typedef struct Outcome3 Outcome3;
typedef struct Outcome4 Outcome4;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
struct Unit { unsigned char inhabitant; };
enum { Union_Down_Left_Right_Up_Down = 0, Union_Down_Left_Right_Up_Left = 1, Union_Down_Left_Right_Up_Right = 2, Union_Down_Left_Right_Up_Up = 3 };
struct Union_Down_Left_Right_Up { uint32_t tag; union { Unit v0; Unit v1; Unit v2; Unit v3; } as; };
struct Tuple_String_Union_Down_Left_Right_Up { String item0; Union_Down_Left_Right_Up item1; };
struct Tuple_String_String_String { String item0; String item1; String item2; };
enum { Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_InvalidRandomBound = 0, Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError = 1 };
struct Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String { uint32_t tag; union { int64_t v0; Tuple_String_String_String v1; } as; };
enum { Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Completed = 0, Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed = 1 };
struct Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String { uint32_t tag; union { int64_t v0; Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String v1; } as; };
enum { Union_InvalidRandomBound_Int_InvalidRandomBound = 0 };
struct Union_InvalidRandomBound_Int { uint32_t tag; union { int64_t v0; } as; };
enum { List_Tuple_Int_Int_nil = 0, List_Tuple_Int_Int_cons = 1 };
struct List_Tuple_Int_Int { uint32_t tag; union { Unit v0; Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v1; } as; };
struct Tuple_Tuple_Int_Int_List_Tuple_Int_Int { Tuple_Int_Int item0; List_Tuple_Int_Int item1; };
enum { Union_IoError_Tuple_String_String_String_IoError = 0 };
struct Union_IoError_Tuple_String_String_String { uint32_t tag; union { Tuple_String_String_String v0; } as; };
struct Outcome0 { bool failed; union { Tuple_Int_Int ok; Union_InvalidRandomBound_Int error; } as; };
struct Outcome1 { bool failed; union { int64_t ok; Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String error; } as; };
struct Outcome2 { bool failed; union { int64_t ok; Union_InvalidRandomBound_Int error; } as; };
struct Outcome3 { bool failed; union { Unit ok; Union_IoError_Tuple_String_String_String error; } as; };
struct Outcome4 { bool failed; union { String ok; Union_IoError_Tuple_String_String_String error; } as; };
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
void retain_context(void *context);
_Bool unique_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
laminar_string *string_share(laminar_string *s);
_Bool string_same(laminar_string *a, laminar_string *b);
_Bool string_equals(laminar_string *s, const char *bytes, size_t length);
void builder_bytes(string_builder *b, const char *bytes, size_t length);
void builder_string(string_builder *b, laminar_string *s);
void builder_int(string_builder *b, int64_t x);
laminar_string *builder_finish(string_builder *b);
void print_string(laminar_string *s);
List_Tuple_Int_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(void *environment, List_Tuple_Int_Int body);
Union_Down_Left_Right_Up _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_turn(void *environment, Union_Down_Left_Right_Up dir, String key);
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_cell(void *environment, Tuple_Int_Int spot, List_Tuple_Int_Int body, Tuple_Int_Int food);
bool _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_crashed(void *environment, Tuple_Int_Int head, List_Tuple_Int_Int body);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height(void *environment);
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_game(void *environment);
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(void *environment, List_Tuple_Int_Int body, Union_Down_Left_Right_Up dir, Tuple_Int_Int food, int64_t score);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(void *environment, List_Tuple_Int_Int body);
Tuple_Int_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_step(void *environment, Tuple_Int_Int spot, Union_Down_Left_Right_Up dir);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width(void *environment);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_render(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int food, int64_t score);
bool _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int spot);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_drawRows(void *environment, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food);
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(void *environment, int64_t x, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food);
Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String entry(void *environment);
Outcome2 native0(void *environment, int64_t arg0);
int64_t host_random_int64_t(int64_t value);
Outcome3 native1(void *environment, String arg0);
Outcome3 native2(void *environment, String arg0);
Outcome4 native3(void *environment, int64_t arg0);
List_Tuple_Int_Int share_List_Tuple_Int_Int(List_Tuple_Int_Int value);
Unit drop_List_Tuple_Int_Int(List_Tuple_Int_Int value);
Union_Down_Left_Right_Up share_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value);
Unit drop_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value);
_Bool equals_Tuple_Int_Int(Tuple_Int_Int left, Tuple_Int_Int right);
_Bool equal_Tuple_Int_Int(Tuple_Int_Int left, Tuple_Int_Int right);
Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String convert_error0(Union_InvalidRandomBound_Int from);
Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String convert_error1(Union_IoError_Tuple_String_String_String from);
_Bool equals_String(String left, String right);
Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String share_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value);
Unit drop_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value);
int64_t int_add(int64_t a, int64_t b);
int64_t int_sub(int64_t a, int64_t b);
void print_int(int64_t value);
void print_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value);
void print_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value);
Unit drop_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value);
List_Tuple_Int_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(void *environment, List_Tuple_Int_Int body) {
    (void)environment;
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    List_Tuple_Int_Int v2 = {0};
    if (body_2.tag == List_Tuple_Int_Int_nil) {
        v2 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_nil, .as.v0=(Unit){0}};
    }
    else if (body_2.tag == List_Tuple_Int_Int_cons && (*body_2.as.v1).item1.tag == List_Tuple_Int_Int_nil) {
        Tuple_Tuple_Int_Int_List_Tuple_Int_Int v4 = (unique_context(body_2.as.v1) ? *body_2.as.v1 : (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){(*body_2.as.v1).item0, share_List_Tuple_Int_Int((*body_2.as.v1).item1)});
        (void)v4;
        release_context(body_2.as.v1);
        v2 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_nil, .as.v0=(Unit){0}};
    }
    else if (body_2.tag == List_Tuple_Int_Int_cons) {
        Tuple_Tuple_Int_Int_List_Tuple_Int_Int v6 = (unique_context(body_2.as.v1) ? *body_2.as.v1 : (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){(*body_2.as.v1).item0, share_List_Tuple_Int_Int((*body_2.as.v1).item1)});
        release_context(body_2.as.v1);
        Tuple_Int_Int segment = v6.item0;
        List_Tuple_Int_Int rest = share_List_Tuple_Int_Int(v6.item1);
        List_Tuple_Int_Int v12 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(NULL, rest);
        Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v14 = allocate_context(sizeof *v14);
        *v14 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){segment, v12};
        List_Tuple_Int_Int v13 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v14};
        drop_List_Tuple_Int_Int(v6.item1);
        v2 = v13;
    }
    else {
        abort();
    }
    drop_List_Tuple_Int_Int(body);
    return v2;
}
Union_Down_Left_Right_Up _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_turn(void *environment, Union_Down_Left_Right_Up dir, String key) {
    (void)environment;
    String key_2 = string_share(key);
    Union_Down_Left_Right_Up dir_2 = share_Union_Down_Left_Right_Up(dir);
    Tuple_String_Union_Down_Left_Right_Up v2 = (Tuple_String_Union_Down_Left_Right_Up){key_2, dir_2};
    Union_Down_Left_Right_Up v3 = {0};
    if (string_equals(v2.item0, "w", 1) && v2.item1.tag == Union_Down_Left_Right_Up_Down) {
        string_drop(v2.item0);
        v3 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v2.item0, "s", 1) && v2.item1.tag == Union_Down_Left_Right_Up_Up) {
        string_drop(v2.item0);
        v3 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v2.item0, "a", 1) && v2.item1.tag == Union_Down_Left_Right_Up_Right) {
        string_drop(v2.item0);
        v3 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v2.item0, "d", 1) && v2.item1.tag == Union_Down_Left_Right_Up_Left) {
        string_drop(v2.item0);
        v3 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v2.item0, "w", 1) && 1) {
        string_drop(v2.item0);
        drop_Union_Down_Left_Right_Up(v2.item1);
        v3 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Up, .as.v3=(Unit){0}};
    }
    else if (string_equals(v2.item0, "s", 1) && 1) {
        string_drop(v2.item0);
        drop_Union_Down_Left_Right_Up(v2.item1);
        v3 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Down, .as.v0=(Unit){0}};
    }
    else if (string_equals(v2.item0, "a", 1) && 1) {
        string_drop(v2.item0);
        drop_Union_Down_Left_Right_Up(v2.item1);
        v3 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Left, .as.v1=(Unit){0}};
    }
    else if (string_equals(v2.item0, "d", 1) && 1) {
        string_drop(v2.item0);
        drop_Union_Down_Left_Right_Up(v2.item1);
        v3 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Right, .as.v2=(Unit){0}};
    }
    else {
        string_drop(v2.item0);
        drop_Union_Down_Left_Right_Up(v2.item1);
        v3 = share_Union_Down_Left_Right_Up(dir);
    }
    drop_Union_Down_Left_Right_Up(dir);
    string_drop(key);
    return v3;
}
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_cell(void *environment, Tuple_Int_Int spot, List_Tuple_Int_Int body, Tuple_Int_Int food) {
    (void)environment;
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    String v2 = NULL;
    switch (body_2.tag) {
        case List_Tuple_Int_Int_cons:
        {
            Tuple_Tuple_Int_Int_List_Tuple_Int_Int v3 = (unique_context(body_2.as.v1) ? *body_2.as.v1 : (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){(*body_2.as.v1).item0, share_List_Tuple_Int_Int((*body_2.as.v1).item1)});
            release_context(body_2.as.v1);
            drop_List_Tuple_Int_Int(v3.item1);
            Tuple_Int_Int head = v3.item0;
            bool v8 = equals_Tuple_Int_Int(spot, head);
            String v9 = NULL;
            if (v8) {
                v9 = string_new("O", 1);
            }
            else {
                List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
                bool v16 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(NULL, body_3, spot);
                String v17 = NULL;
                if (v16) {
                    v17 = string_new("o", 1);
                }
                else {
                    bool v23 = equals_Tuple_Int_Int(spot, food);
                    String v24 = NULL;
                    if (v23) {
                        v24 = string_new("*", 1);
                    }
                    else {
                        v24 = string_new(".", 1);
                    }
                    v17 = v24;
                }
                v9 = v17;
            }
            v2 = v9;
            break;
        }
        case List_Tuple_Int_Int_nil:
        {
            v2 = string_new(".", 1);
            break;
        }
    }
    drop_List_Tuple_Int_Int(body);
    return v2;
}
bool _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_crashed(void *environment, Tuple_Int_Int head, List_Tuple_Int_Int body) {
    (void)environment;
    int64_t x = head.item0;
    bool v5 = false;
    if (x < 0) {
        v5 = true;
    }
    else {
        int64_t x_2 = head.item0;
        int64_t v8 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width(NULL);
        v5 = x_2 >= v8;
    }
    bool v10 = false;
    if (v5) {
        v10 = true;
    }
    else {
        int64_t y = head.item1;
        v10 = y < 0;
    }
    bool v14 = false;
    if (v10) {
        v14 = true;
    }
    else {
        int64_t y_2 = head.item1;
        int64_t v17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height(NULL);
        v14 = y_2 >= v17;
    }
    bool v19 = false;
    if (v14) {
        v19 = true;
    }
    else {
        List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
        v19 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(NULL, body_2, head);
    }
    bool v2 = v19;
    drop_List_Tuple_Int_Int(body);
    return v2;
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height(void *environment) {
    (void)environment;
    return 10;
}
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_game(void *environment) {
    (void)environment;
    Tuple_Int_Int v2 = (Tuple_Int_Int){5, 5};
    Tuple_Int_Int v5 = (Tuple_Int_Int){4, 5};
    Tuple_Int_Int v8 = (Tuple_Int_Int){3, 5};
    List_Tuple_Int_Int v9 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_nil, .as.v0=(Unit){0}};
    Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v11 = allocate_context(sizeof *v11);
    *v11 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){v8, v9};
    List_Tuple_Int_Int v10 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v11};
    Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v13 = allocate_context(sizeof *v13);
    *v13 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){v5, v10};
    List_Tuple_Int_Int v12 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v13};
    Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v14 = allocate_context(sizeof *v14);
    *v14 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){v2, v12};
    List_Tuple_Int_Int body = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v14};
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    Union_Down_Left_Right_Up v19 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Right, .as.v2=(Unit){0}};
    List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
    Outcome0 raised0 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(NULL, body_3);
    if (__builtin_expect(raised0.failed, 0)) {
        drop_Union_Down_Left_Right_Up(v19);
        drop_List_Tuple_Int_Int(body_2);
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        drop_List_Tuple_Int_Int(body);
        return (Outcome1){.failed = true, .as.error = convert_error0(raised0.as.error)};
    }
    Tuple_Int_Int v23 = raised0.as.ok;
    Outcome1 raised1 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(NULL, body_2, v19, v23, 0);
    if (__builtin_expect(raised1.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome1){.failed = true, .as.error = raised1.as.error};
    }
    int64_t score = raised1.as.ok;
    string_builder v28 = {0};
    builder_bytes(&v28, "game over, score ", 17);
    builder_int(&v28, score);
    builder_bytes(&v28, "", 0);
    String v27 = builder_finish(&v28);
    Outcome3 raised2 = native2(NULL, v27);
    if (__builtin_expect(raised2.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome1){.failed = true, .as.error = convert_error1(raised2.as.error)};
    }
    drop_List_Tuple_Int_Int(body);
    return (Outcome1){.as.ok = score};
}
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(void *environment, List_Tuple_Int_Int body, Union_Down_Left_Right_Up dir, Tuple_Int_Int food, int64_t score) {
    (void)environment;
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    Outcome3 raised3 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_render(NULL, body_2, food, score);
    if (__builtin_expect(raised3.failed, 0)) {
        drop_Union_Down_Left_Right_Up(dir);
        drop_List_Tuple_Int_Int(body);
        return (Outcome1){.failed = true, .as.error = convert_error1(raised3.as.error)};
    }
    Outcome4 raised4 = native3(NULL, 150);
    if (__builtin_expect(raised4.failed, 0)) {
        drop_Union_Down_Left_Right_Up(dir);
        drop_List_Tuple_Int_Int(body);
        return (Outcome1){.failed = true, .as.error = convert_error1(raised4.as.error)};
    }
    String key = raised4.as.ok;
    String key_2 = string_share(key);
    String v10 = string_new("q", 1);
    bool v11 = equals_String(key_2, v10);
    int64_t v12 = 0;
    if (v11) {
        v12 = score;
    }
    else {
        Union_Down_Left_Right_Up dir_3 = share_Union_Down_Left_Right_Up(dir);
        String key_3 = string_share(key);
        Union_Down_Left_Right_Up dir_2 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_turn(NULL, dir_3, key_3);
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        int64_t v19 = 0;
        switch (body_3.tag) {
            case List_Tuple_Int_Int_nil:
            {
                v19 = score;
                break;
            }
            case List_Tuple_Int_Int_cons:
            {
                Tuple_Tuple_Int_Int_List_Tuple_Int_Int v20 = (unique_context(body_3.as.v1) ? *body_3.as.v1 : (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){(*body_3.as.v1).item0, share_List_Tuple_Int_Int((*body_3.as.v1).item1)});
                release_context(body_3.as.v1);
                drop_List_Tuple_Int_Int(v20.item1);
                Tuple_Int_Int head = v20.item0;
                Union_Down_Left_Right_Up dir_2_2 = share_Union_Down_Left_Right_Up(dir_2);
                Tuple_Int_Int next = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_step(NULL, head, dir_2_2);
                List_Tuple_Int_Int body_4 = share_List_Tuple_Int_Int(body);
                bool v32 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_crashed(NULL, next, body_4);
                int64_t v33 = 0;
                if (v32) {
                    v33 = score;
                }
                else {
                    bool v38 = equals_Tuple_Int_Int(next, food);
                    int64_t v39 = 0;
                    if (v38) {
                        List_Tuple_Int_Int body_5 = share_List_Tuple_Int_Int(body);
                        Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v44 = allocate_context(sizeof *v44);
                        *v44 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){next, body_5};
                        List_Tuple_Int_Int grown = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v44};
                        List_Tuple_Int_Int grown_2 = share_List_Tuple_Int_Int(grown);
                        Union_Down_Left_Right_Up dir_2_3 = share_Union_Down_Left_Right_Up(dir_2);
                        List_Tuple_Int_Int grown_3 = share_List_Tuple_Int_Int(grown);
                        Outcome0 raised5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(NULL, grown_3);
                        if (__builtin_expect(raised5.failed, 0)) {
                            drop_Union_Down_Left_Right_Up(dir_2_3);
                            drop_List_Tuple_Int_Int(grown_2);
                            if (((Callable_Value_196fc0868a){0}).dispose) {
                                ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                            }
                            drop_List_Tuple_Int_Int(grown);
                            drop_Union_Down_Left_Right_Up(dir_2);
                            string_drop(key);
                            drop_Union_Down_Left_Right_Up(dir);
                            drop_List_Tuple_Int_Int(body);
                            return (Outcome1){.failed = true, .as.error = convert_error0(raised5.as.error)};
                        }
                        Tuple_Int_Int v54 = raised5.as.ok;
                        Outcome1 raised6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(NULL, grown_2, dir_2_3, v54, int_add(score, 1));
                        if (__builtin_expect(raised6.failed, 0)) {
                            drop_List_Tuple_Int_Int(grown);
                            drop_Union_Down_Left_Right_Up(dir_2);
                            string_drop(key);
                            drop_Union_Down_Left_Right_Up(dir);
                            drop_List_Tuple_Int_Int(body);
                            return (Outcome1){.failed = true, .as.error = raised6.as.error};
                        }
                        int64_t v57 = raised6.as.ok;
                        drop_List_Tuple_Int_Int(grown);
                        v39 = v57;
                    }
                    else {
                        List_Tuple_Int_Int body_6 = share_List_Tuple_Int_Int(body);
                        List_Tuple_Int_Int v64 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(NULL, body_6);
                        Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v66 = allocate_context(sizeof *v66);
                        *v66 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){next, v64};
                        List_Tuple_Int_Int v65 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v66};
                        Union_Down_Left_Right_Up dir_2_4 = share_Union_Down_Left_Right_Up(dir_2);
                        Outcome1 raised7 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(NULL, v65, dir_2_4, food, score);
                        if (__builtin_expect(raised7.failed, 0)) {
                            drop_Union_Down_Left_Right_Up(dir_2);
                            string_drop(key);
                            drop_Union_Down_Left_Right_Up(dir);
                            drop_List_Tuple_Int_Int(body);
                            return (Outcome1){.failed = true, .as.error = raised7.as.error};
                        }
                        v39 = raised7.as.ok;
                    }
                    v33 = v39;
                }
                v19 = v33;
                break;
            }
        }
        drop_Union_Down_Left_Right_Up(dir_2);
        v12 = v19;
    }
    string_drop(key);
    int64_t v9 = v12;
    drop_List_Tuple_Int_Int(body);
    drop_Union_Down_Left_Right_Up(dir);
    return (Outcome1){.as.ok = v9};
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(void *environment, List_Tuple_Int_Int body) {
    (void)environment;
    int64_t v2 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width(NULL);
    Outcome2 raised8 = native0(NULL, v2);
    if (__builtin_expect(raised8.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome0){.failed = true, .as.error = raised8.as.error};
    }
    int64_t v3 = raised8.as.ok;
    int64_t v6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height(NULL);
    Outcome2 raised9 = native0(NULL, v6);
    if (__builtin_expect(raised9.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome0){.failed = true, .as.error = raised9.as.error};
    }
    int64_t v7 = raised9.as.ok;
    Tuple_Int_Int spot = (Tuple_Int_Int){v3, v7};
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    bool v14 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(NULL, body_2, spot);
    Tuple_Int_Int v15 = {0};
    if (v14) {
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        Outcome0 raised10 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(NULL, body_3);
        if (__builtin_expect(raised10.failed, 0)) {
            drop_List_Tuple_Int_Int(body);
            return (Outcome0){.failed = true, .as.error = raised10.as.error};
        }
        v15 = raised10.as.ok;
    }
    else {
        v15 = spot;
    }
    Tuple_Int_Int v8 = v15;
    drop_List_Tuple_Int_Int(body);
    return (Outcome0){.as.ok = v8};
}
Tuple_Int_Int _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_step(void *environment, Tuple_Int_Int spot, Union_Down_Left_Right_Up dir) {
    (void)environment;
    Union_Down_Left_Right_Up dir_2 = share_Union_Down_Left_Right_Up(dir);
    Tuple_Int_Int v5 = {0};
    switch (dir_2.tag) {
        case Union_Down_Left_Right_Up_Up:
        {
            int64_t x = spot.item0;
            int64_t y = spot.item1;
            v5 = (Tuple_Int_Int){x, int_sub(y, 1)};
            break;
        }
        case Union_Down_Left_Right_Up_Down:
        {
            int64_t x_2 = spot.item0;
            int64_t y_2 = spot.item1;
            v5 = (Tuple_Int_Int){x_2, int_add(y_2, 1)};
            break;
        }
        case Union_Down_Left_Right_Up_Left:
        {
            int64_t x_3 = spot.item0;
            int64_t y_3 = spot.item1;
            v5 = (Tuple_Int_Int){int_sub(x_3, 1), y_3};
            break;
        }
        case Union_Down_Left_Right_Up_Right:
        {
            int64_t x_4 = spot.item0;
            int64_t y_4 = spot.item1;
            v5 = (Tuple_Int_Int){int_add(x_4, 1), y_4};
            break;
        }
    }
    Tuple_Int_Int v2 = v5;
    drop_Union_Down_Left_Right_Up(dir);
    return v2;
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width(void *environment) {
    (void)environment;
    return 20;
}
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_render(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int food, int64_t score) {
    (void)environment;
    String v1 = string_new("\033[H\033[2J", 7);
    Outcome3 raised11 = native1(NULL, v1);
    if (__builtin_expect(raised11.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome3){.failed = true, .as.error = raised11.as.error};
    }
    string_builder v6 = {0};
    builder_bytes(&v6, "score: ", 7);
    builder_int(&v6, score);
    builder_bytes(&v6, "   (w/a/s/d to steer, q to quit)", 32);
    String v5 = builder_finish(&v6);
    Outcome3 raised12 = native2(NULL, v5);
    if (__builtin_expect(raised12.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome3){.failed = true, .as.error = raised12.as.error};
    }
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    Outcome3 raised13 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_drawRows(NULL, 0, body_2, food);
    if (__builtin_expect(raised13.failed, 0)) {
        drop_List_Tuple_Int_Int(body);
        return (Outcome3){.failed = true, .as.error = raised13.as.error};
    }
    Unit v15 = raised13.as.ok;
    drop_List_Tuple_Int_Int(body);
    return (Outcome3){.as.ok = v15};
}
bool _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int spot) {
    (void)environment;
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    bool v2 = false;
    switch (body_2.tag) {
        case List_Tuple_Int_Int_nil:
        {
            v2 = false;
            break;
        }
        case List_Tuple_Int_Int_cons:
        {
            Tuple_Tuple_Int_Int_List_Tuple_Int_Int v4 = (unique_context(body_2.as.v1) ? *body_2.as.v1 : (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){(*body_2.as.v1).item0, share_List_Tuple_Int_Int((*body_2.as.v1).item1)});
            release_context(body_2.as.v1);
            Tuple_Int_Int segment = v4.item0;
            bool v9 = equals_Tuple_Int_Int(segment, spot);
            bool v10 = false;
            if (v9) {
                v10 = true;
            }
            else {
                List_Tuple_Int_Int rest = share_List_Tuple_Int_Int(v4.item1);
                v10 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(NULL, rest, spot);
            }
            drop_List_Tuple_Int_Int(v4.item1);
            v2 = v10;
            break;
        }
    }
    drop_List_Tuple_Int_Int(body);
    return v2;
}
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_drawRows(void *environment, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food) {
    (void)environment;
    int64_t v1 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height(NULL);
    Unit v3 = {0};
    if (y >= v1) {
        v3 = (Unit){0};
    }
    else {
        List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
        String v12 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(NULL, 0, y, body_2, food);
        Outcome3 raised14 = native2(NULL, v12);
        if (__builtin_expect(raised14.failed, 0)) {
            drop_List_Tuple_Int_Int(body);
            return (Outcome3){.failed = true, .as.error = raised14.as.error};
        }
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        Outcome3 raised15 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_drawRows(NULL, int_add(y, 1), body_3, food);
        if (__builtin_expect(raised15.failed, 0)) {
            drop_List_Tuple_Int_Int(body);
            return (Outcome3){.failed = true, .as.error = raised15.as.error};
        }
        v3 = raised15.as.ok;
    }
    drop_List_Tuple_Int_Int(body);
    return (Outcome3){.as.ok = v3};
}
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(void *environment, int64_t x, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food) {
    (void)environment;
    int64_t v1 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width(NULL);
    String v3 = NULL;
    if (x >= v1) {
        v3 = string_new("", 0);
    }
    else {
        Tuple_Int_Int v6 = (Tuple_Int_Int){x, y};
        List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
        String v11 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_cell(NULL, v6, body_2, food);
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        String v19 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(NULL, int_add(x, 1), y, body_3, food);
        string_builder v21 = {0};
        builder_bytes(&v21, "", 0);
        builder_string(&v21, v11);
        builder_bytes(&v21, "", 0);
        builder_string(&v21, v19);
        builder_bytes(&v21, "", 0);
        v3 = builder_finish(&v21);
    }
    drop_List_Tuple_Int_Int(body);
    return v3;
}
Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String entry(void *environment) {
    (void)environment;
    Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String v1 = (Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String){0};
    Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String v0 = {0};
     {
        Outcome1 raised17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_game(NULL);
        if (__builtin_expect(raised17.failed, 0)) {
            v1 = raised17.as.error;
            goto catch16;
        }
        int64_t v3 = raised17.as.ok;
        v0 = (Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String){.tag=Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Completed, .as.v0=v3};
        goto caught16;
    }
    catch16: ;
     {
        Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String v5 = {0};
        Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String error = share_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(v1);
        Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String v8 = (Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String){.tag=Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed, .as.v1=error};
        drop_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(v1);
        v5 = v8;
        v0 = v5;
    }
    caught16: ;
    return v0;
}
int64_t host_random_int64_t(int64_t value) {
    (void)value;
    static uint32_t state = 0;
    if (value < 1 || value >= INT64_C(4294967296)) {
        abort();
    }
    if (state == 0) {
        const char *seed = getenv("LAMINAR_SEED");
        state = seed ? (uint32_t)strtoul(seed, NULL, 10) : (uint32_t)time(NULL);
        if (state == 0) {
            state = 2463534242u;
        }
    }
    state ^= state << 13;
    state ^= state >> 17;
    state ^= state << 5;
    return (int64_t)(state % (uint32_t)value);
}
Outcome2 native0(void *environment, int64_t arg0) {
    (void)environment;
    (void)arg0;
    if (arg0 < 1 || arg0 >= INT64_C(4294967296)) {
        return (Outcome2){.failed=true, .as.error=(Union_InvalidRandomBound_Int){.tag=Union_InvalidRandomBound_Int_InvalidRandomBound, .as.v0=arg0}};
    }
    return (Outcome2){.as.ok = host_random_int64_t(arg0)};
}
Outcome3 native1(void *environment, String arg0) {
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
        return (Outcome3){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("write", 5), .item2=string_new("stdout", 6)}}};
    }
    return (Outcome3){.as.ok = (Unit){0}};
}
Outcome3 native2(void *environment, String arg0) {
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
        return (Outcome3){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("print", 5), .item2=string_new("stdout", 6)}}};
    }
    return (Outcome3){.as.ok = (Unit){0}};
}
Outcome4 native3(void *environment, int64_t arg0) {
    (void)environment;
    (void)arg0;
    if (fflush(stdout) != 0) {
        int savedError = errno ? errno : EIO;
        return (Outcome4){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("waitKey", 7), .item2=string_new("stdout", 6)}}};
    }
    struct termios saved;
    int raw = 0, savedError = 0;
    if (isatty(0)) {
        if (tcgetattr(0, &saved) != 0) {
            savedError = errno ? errno : EIO;
        }
        else {
            struct termios unbuffered = saved;
            unbuffered.c_lflag &= (tcflag_t)~(ICANON | ECHO);
            unbuffered.c_cc[VMIN] = 1;
            unbuffered.c_cc[VTIME] = 0;
            if (tcsetattr(0, TCSANOW, &unbuffered) != 0) {
                savedError = errno ? errno : EIO;
            }
            else {
                raw = 1;
            }
        }
    }
    char byte = 0;
    ssize_t count = 0;
    if (!savedError) {
        int timeout = arg0 < 0 ? 0 : arg0 > 2147483647 ? 2147483647 : (int)arg0;
        struct pollfd ready = {0, POLLIN, 0};
        int readyCount = poll(&ready, 1, timeout);
        if (readyCount < 0 || (ready.revents & (POLLERR | POLLNVAL))) {
            savedError = errno ? errno : EIO;
        }
        else if (readyCount > 0) {
            count = read(0, &byte, 1);
            if (count < 0) {
                savedError = errno ? errno : EIO;
            }
        }
    }
    if (raw && tcsetattr(0, TCSANOW, &saved) != 0 && !savedError) {
        savedError = errno ? errno : EIO;
    }
    if (savedError) {
        return (Outcome4){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("waitKey", 7), .item2=string_new("stdin", 5)}}};
    }
    return (Outcome4){.as.ok = string_new(&byte, count == 1 ? 1 : 0)};
}
List_Tuple_Int_Int share_List_Tuple_Int_Int(List_Tuple_Int_Int value) {
    (void)value;
    if (value.tag == List_Tuple_Int_Int_cons) {
        retain_context(value.as.v1);
    }
    return value;
}
Unit drop_List_Tuple_Int_Int(List_Tuple_Int_Int value) {
    (void)value;
    if (value.tag == List_Tuple_Int_Int_cons) {
        if (unique_context(value.as.v1)) {
            drop_List_Tuple_Int_Int((*value.as.v1).item1);
        }
        release_context(value.as.v1);
    }
    return (Unit){0};
}
Union_Down_Left_Right_Up share_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value) {
    (void)value;
    return value;
}
Unit drop_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value) {
    (void)value;
    return (Unit){0};
}
_Bool equal_Tuple_Int_Int(Tuple_Int_Int left, Tuple_Int_Int right) {
    (void)left;
    (void)right;
    return (left.item0 == right.item0) && (left.item1 == right.item1);
}
_Bool equals_Tuple_Int_Int(Tuple_Int_Int left, Tuple_Int_Int right) {
    (void)left;
    (void)right;
    _Bool same = equal_Tuple_Int_Int(left, right);
    return same;
}
Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String convert_error0(Union_InvalidRandomBound_Int from) {
    if (from.tag == Union_InvalidRandomBound_Int_InvalidRandomBound) {
        return (Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String){.tag = Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_InvalidRandomBound, .as.v0 = from.as.v0};
    }
    abort();
}
Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String convert_error1(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String){.tag = Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError, .as.v1 = from.as.v0};
    }
    abort();
}
_Bool equals_String(String left, String right) {
    (void)left;
    (void)right;
    _Bool same = string_same(left, right);
    string_drop(left);
    string_drop(right);
    return same;
}
Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String share_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError) {
        value.as.v1 = (Tuple_String_String_String){string_share(value.as.v1.item0), string_share(value.as.v1.item1), string_share(value.as.v1.item2)};
    }
    return value;
}
Unit drop_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError) {
        string_drop(value.as.v1.item0);
        string_drop(value.as.v1.item1);
        string_drop(value.as.v1.item2);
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
_Bool string_same(laminar_string *a, laminar_string *b) {
    size_t n = a ? a->length : 0;
    return n == (b ? b->length : 0) && (!n || memcmp(a->bytes, b->bytes, n) == 0);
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
void builder_int(string_builder *b, int64_t x) {
    char text[24];
    int written = snprintf(text, sizeof text, "%lld", (long long)x);
    builder_bytes(b, text, (size_t)written);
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
int64_t int_sub(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a - (uint64_t)b);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(result0);
    putchar('\n');
    drop_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_InvalidRandomBound) {
        fputs("{\"kind\":\"variant\",\"name\":\"InvalidRandomBound\",\"items\":[", stdout);
        print_int(value.as.v0);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError) {
        fputs("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[", stdout);
        putchar('[');
        print_string(value.as.v1.item0);
        putchar(',');
        print_string(value.as.v1.item1);
        putchar(',');
        print_string(value.as.v1.item2);
        putchar(']');
        fputs("]}", stdout);
    }
}
void print_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Completed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[", stdout);
        print_int(value.as.v0);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[", stdout);
        print_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(value.as.v1);
        fputs("]}", stdout);
    }
}
Unit drop_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed) {
        drop_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(value.as.v1);
    }
    return (Unit){0};
}
