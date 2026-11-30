#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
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
typedef struct List_Tuple_Int_Int List_Tuple_Int_Int;
typedef struct Tuple_Tuple_Int_Int_List_Tuple_Int_Int Tuple_Tuple_Int_Int_List_Tuple_Int_Int;
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
struct Unit { unsigned char inhabitant; };
enum { Union_Down_Left_Right_Up_Down = 0, Union_Down_Left_Right_Up_Left = 1, Union_Down_Left_Right_Up_Right = 2, Union_Down_Left_Right_Up_Up = 3 };
struct Union_Down_Left_Right_Up { uint32_t tag; union { Unit v0; Unit v1; Unit v2; Unit v3; } as; };
struct Tuple_String_Union_Down_Left_Right_Up { String item0; Union_Down_Left_Right_Up item1; };
enum { List_Tuple_Int_Int_nil = 0, List_Tuple_Int_Int_cons = 1 };
struct List_Tuple_Int_Int { uint32_t tag; union { Unit v0; Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v1; } as; };
struct Tuple_Tuple_Int_Int_List_Tuple_Int_Int { Tuple_Int_Int item0; List_Tuple_Int_Int item1; };
static size_t live_contexts = 0;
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
Union_Down_Left_Right_Up turn(void *environment, Union_Down_Left_Right_Up dir, String key);
int64_t height(void *environment);
String rowText(void *environment, int64_t x, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food);
Tuple_Int_Int placeFood(void *environment, List_Tuple_Int_Int body);
String cell_2(void *environment, Tuple_Int_Int spot, List_Tuple_Int_Int body, Tuple_Int_Int food);
bool crashed(void *environment, Tuple_Int_Int head, List_Tuple_Int_Int body);
int64_t play(void *environment, List_Tuple_Int_Int body, Union_Down_Left_Right_Up dir, Tuple_Int_Int food, int64_t score);
List_Tuple_Int_Int dropLast(void *environment, List_Tuple_Int_Int body);
Tuple_Int_Int step(void *environment, Tuple_Int_Int spot, Union_Down_Left_Right_Up dir);
int64_t game(void *environment);
int64_t width(void *environment);
Unit drawRows(void *environment, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food);
Unit render(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int food, int64_t score);
bool contains(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int spot);
int64_t entry(void *environment);
Union_Down_Left_Right_Up share_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value);
Unit drop_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value);
List_Tuple_Int_Int share_List_Tuple_Int_Int(List_Tuple_Int_Int value);
Unit drop_List_Tuple_Int_Int(List_Tuple_Int_Int value);
int64_t host_random_int64_t(int64_t value);
_Bool equals_Tuple_Int_Int(Tuple_Int_Int left, Tuple_Int_Int right);
_Bool equal_Tuple_Int_Int(Tuple_Int_Int left, Tuple_Int_Int right);
String host_key_String(int64_t value);
_Bool equals_String(String left, String right);
Unit host_print_Unit(String value);
Unit host_write_Unit(String value);
int64_t int_add(int64_t a, int64_t b);
int64_t int_sub(int64_t a, int64_t b);
void print_int(int64_t value);
Union_Down_Left_Right_Up turn(void *environment, Union_Down_Left_Right_Up dir, String key) {
    (void)environment;
    String key_2 = string_share(key);
    Union_Down_Left_Right_Up dir_2 = share_Union_Down_Left_Right_Up(dir);
    Tuple_String_Union_Down_Left_Right_Up v4 = (Tuple_String_Union_Down_Left_Right_Up){key_2, dir_2};
    Union_Down_Left_Right_Up v5 = {0};
    if (string_equals(v4.item0, "w", 1) && v4.item1.tag == Union_Down_Left_Right_Up_Down) {
        string_drop(v4.item0);
        v5 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v4.item0, "s", 1) && v4.item1.tag == Union_Down_Left_Right_Up_Up) {
        string_drop(v4.item0);
        v5 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v4.item0, "a", 1) && v4.item1.tag == Union_Down_Left_Right_Up_Right) {
        string_drop(v4.item0);
        v5 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v4.item0, "d", 1) && v4.item1.tag == Union_Down_Left_Right_Up_Left) {
        string_drop(v4.item0);
        v5 = share_Union_Down_Left_Right_Up(dir);
    }
    else if (string_equals(v4.item0, "w", 1) && 1) {
        string_drop(v4.item0);
        drop_Union_Down_Left_Right_Up(v4.item1);
        v5 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Up, .as.v3=(Unit){0}};
    }
    else if (string_equals(v4.item0, "s", 1) && 1) {
        string_drop(v4.item0);
        drop_Union_Down_Left_Right_Up(v4.item1);
        v5 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Down, .as.v0=(Unit){0}};
    }
    else if (string_equals(v4.item0, "a", 1) && 1) {
        string_drop(v4.item0);
        drop_Union_Down_Left_Right_Up(v4.item1);
        v5 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Left, .as.v1=(Unit){0}};
    }
    else if (string_equals(v4.item0, "d", 1) && 1) {
        string_drop(v4.item0);
        drop_Union_Down_Left_Right_Up(v4.item1);
        v5 = (Union_Down_Left_Right_Up){.tag=Union_Down_Left_Right_Up_Right, .as.v2=(Unit){0}};
    }
    else {
        string_drop(v4.item0);
        drop_Union_Down_Left_Right_Up(v4.item1);
        v5 = share_Union_Down_Left_Right_Up(dir);
    }
    drop_Union_Down_Left_Right_Up(dir);
    string_drop(key);
    return v5;
}
int64_t height(void *environment) {
    (void)environment;
    return 10;
}
String rowText(void *environment, int64_t x, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food) {
    (void)environment;
    int64_t v4 = width(NULL);
    String v6 = NULL;
    if (x >= v4) {
        v6 = string_new("", 0);
    }
    else {
        Tuple_Int_Int v13 = (Tuple_Int_Int){x, y};
        List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
        String v18 = cell_2(NULL, v13, body_2, food);
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        String v31 = rowText(NULL, int_add(x, 1), y, body_3, food);
        string_builder v33 = {0};
        builder_bytes(&v33, "", 0);
        builder_string(&v33, v18);
        builder_bytes(&v33, "", 0);
        builder_string(&v33, v31);
        builder_bytes(&v33, "", 0);
        v6 = builder_finish(&v33);
    }
    drop_List_Tuple_Int_Int(body);
    return v6;
}
Tuple_Int_Int placeFood(void *environment, List_Tuple_Int_Int body) {
    (void)environment;
    int64_t v2 = width(NULL);
    int64_t v3 = host_random_int64_t(v2);
    int64_t v6 = height(NULL);
    int64_t v7 = host_random_int64_t(v6);
    Tuple_Int_Int spot = (Tuple_Int_Int){v3, v7};
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    bool v14 = contains(NULL, body_2, spot);
    Tuple_Int_Int v15 = {0};
    if (v14) {
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        v15 = placeFood(NULL, body_3);
    }
    else {
        v15 = spot;
    }
    Tuple_Int_Int v8 = v15;
    drop_List_Tuple_Int_Int(body);
    return v8;
}
String cell_2(void *environment, Tuple_Int_Int spot, List_Tuple_Int_Int body, Tuple_Int_Int food) {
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
            bool v9 = equals_Tuple_Int_Int(spot, head);
            String v10 = NULL;
            if (v9) {
                v10 = string_new("O", 1);
            }
            else {
                List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
                bool v17 = contains(NULL, body_3, spot);
                String v18 = NULL;
                if (v17) {
                    v18 = string_new("o", 1);
                }
                else {
                    bool v25 = equals_Tuple_Int_Int(spot, food);
                    String v26 = NULL;
                    if (v25) {
                        v26 = string_new("*", 1);
                    }
                    else {
                        v26 = string_new(".", 1);
                    }
                    v18 = v26;
                }
                v10 = v18;
            }
            v2 = v10;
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
bool crashed(void *environment, Tuple_Int_Int head, List_Tuple_Int_Int body) {
    (void)environment;
    int64_t x = head.item0;
    bool v8 = false;
    if (x < 0) {
        v8 = true;
    }
    else {
        int64_t x_2 = head.item0;
        int64_t v14 = width(NULL);
        v8 = x_2 >= v14;
    }
    bool v16 = false;
    if (v8) {
        v16 = true;
    }
    else {
        int64_t y = head.item1;
        v16 = y < 0;
    }
    bool v23 = false;
    if (v16) {
        v23 = true;
    }
    else {
        int64_t y_2 = head.item1;
        int64_t v29 = height(NULL);
        v23 = y_2 >= v29;
    }
    bool v31 = false;
    if (v23) {
        v31 = true;
    }
    else {
        List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
        v31 = contains(NULL, body_2, head);
    }
    bool v2 = v31;
    drop_List_Tuple_Int_Int(body);
    return v2;
}
int64_t play(void *environment, List_Tuple_Int_Int body, Union_Down_Left_Right_Up dir, Tuple_Int_Int food, int64_t score) {
    (void)environment;
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    render(NULL, body_2, food, score);
    String key = host_key_String(150);
    String key_2 = string_share(key);
    String v15 = string_new("q", 1);
    bool v16 = equals_String(key_2, v15);
    int64_t v17 = 0;
    if (v16) {
        v17 = score;
    }
    else {
        Union_Down_Left_Right_Up dir_3 = share_Union_Down_Left_Right_Up(dir);
        String key_3 = string_share(key);
        Union_Down_Left_Right_Up dir_2 = turn(NULL, dir_3, key_3);
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        int64_t v28 = 0;
        switch (body_3.tag) {
            case List_Tuple_Int_Int_nil:
            {
                v28 = score;
                break;
            }
            case List_Tuple_Int_Int_cons:
            {
                Tuple_Tuple_Int_Int_List_Tuple_Int_Int v31 = (unique_context(body_3.as.v1) ? *body_3.as.v1 : (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){(*body_3.as.v1).item0, share_List_Tuple_Int_Int((*body_3.as.v1).item1)});
                release_context(body_3.as.v1);
                drop_List_Tuple_Int_Int(v31.item1);
                Tuple_Int_Int head = v31.item0;
                Union_Down_Left_Right_Up dir_2_2 = share_Union_Down_Left_Right_Up(dir_2);
                Tuple_Int_Int next = step(NULL, head, dir_2_2);
                List_Tuple_Int_Int body_4 = share_List_Tuple_Int_Int(body);
                bool v43 = crashed(NULL, next, body_4);
                int64_t v44 = 0;
                if (v43) {
                    v44 = score;
                }
                else {
                    bool v52 = equals_Tuple_Int_Int(next, food);
                    int64_t v53 = 0;
                    if (v52) {
                        List_Tuple_Int_Int body_5 = share_List_Tuple_Int_Int(body);
                        Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v58 = allocate_context(sizeof *v58);
                        *v58 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){next, body_5};
                        List_Tuple_Int_Int grown = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v58};
                        List_Tuple_Int_Int grown_2 = share_List_Tuple_Int_Int(grown);
                        Union_Down_Left_Right_Up dir_2_3 = share_Union_Down_Left_Right_Up(dir_2);
                        List_Tuple_Int_Int grown_3 = share_List_Tuple_Int_Int(grown);
                        Tuple_Int_Int v68 = placeFood(NULL, grown_3);
                        int64_t v74 = play(NULL, grown_2, dir_2_3, v68, int_add(score, 1));
                        drop_List_Tuple_Int_Int(grown);
                        v53 = v74;
                    }
                    else {
                        List_Tuple_Int_Int body_6 = share_List_Tuple_Int_Int(body);
                        List_Tuple_Int_Int v81 = dropLast(NULL, body_6);
                        Tuple_Tuple_Int_Int_List_Tuple_Int_Int *v83 = allocate_context(sizeof *v83);
                        *v83 = (Tuple_Tuple_Int_Int_List_Tuple_Int_Int){next, v81};
                        List_Tuple_Int_Int v82 = (List_Tuple_Int_Int){.tag=List_Tuple_Int_Int_cons, .as.v1=v83};
                        Union_Down_Left_Right_Up dir_2_4 = share_Union_Down_Left_Right_Up(dir_2);
                        v53 = play(NULL, v82, dir_2_4, food, score);
                    }
                    v44 = v53;
                }
                v28 = v44;
                break;
            }
        }
        drop_Union_Down_Left_Right_Up(dir_2);
        v17 = v28;
    }
    string_drop(key);
    int64_t v11 = v17;
    drop_List_Tuple_Int_Int(body);
    drop_Union_Down_Left_Right_Up(dir);
    return v11;
}
List_Tuple_Int_Int dropLast(void *environment, List_Tuple_Int_Int body) {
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
        List_Tuple_Int_Int v12 = dropLast(NULL, rest);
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
Tuple_Int_Int step(void *environment, Tuple_Int_Int spot, Union_Down_Left_Right_Up dir) {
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
int64_t game(void *environment) {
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
    Tuple_Int_Int v23 = placeFood(NULL, body_3);
    int64_t score = play(NULL, body_2, v19, v23, 0);
    string_builder v30 = {0};
    builder_bytes(&v30, "game over, score ", 17);
    builder_int(&v30, score);
    builder_bytes(&v30, "", 0);
    String v29 = builder_finish(&v30);
    host_print_Unit(v29);
    drop_List_Tuple_Int_Int(body);
    return score;
}
int64_t width(void *environment) {
    (void)environment;
    return 20;
}
Unit drawRows(void *environment, int64_t y, List_Tuple_Int_Int body, Tuple_Int_Int food) {
    (void)environment;
    int64_t v4 = height(NULL);
    Unit v6 = {0};
    if (y >= v4) {
        v6 = (Unit){0};
    }
    else {
        List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
        String v17 = rowText(NULL, 0, y, body_2, food);
        host_print_Unit(v17);
        List_Tuple_Int_Int body_3 = share_List_Tuple_Int_Int(body);
        v6 = drawRows(NULL, int_add(y, 1), body_3, food);
    }
    drop_List_Tuple_Int_Int(body);
    return v6;
}
Unit render(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int food, int64_t score) {
    (void)environment;
    String v1 = string_new("\033[H\033[2J", 7);
    host_write_Unit(v1);
    string_builder v8 = {0};
    builder_bytes(&v8, "score: ", 7);
    builder_int(&v8, score);
    builder_bytes(&v8, "   (w/a/s/d to steer, q to quit)", 32);
    String v7 = builder_finish(&v8);
    host_print_Unit(v7);
    List_Tuple_Int_Int body_2 = share_List_Tuple_Int_Int(body);
    Unit v17 = drawRows(NULL, 0, body_2, food);
    drop_List_Tuple_Int_Int(body);
    return v17;
}
bool contains(void *environment, List_Tuple_Int_Int body, Tuple_Int_Int spot) {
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
            bool v10 = equals_Tuple_Int_Int(segment, spot);
            bool v11 = false;
            if (v10) {
                v11 = true;
            }
            else {
                List_Tuple_Int_Int rest = share_List_Tuple_Int_Int(v4.item1);
                v11 = contains(NULL, rest, spot);
            }
            drop_List_Tuple_Int_Int(v4.item1);
            v2 = v11;
            break;
        }
    }
    drop_List_Tuple_Int_Int(body);
    return v2;
}
int64_t entry(void *environment) {
    (void)environment;
    return game(NULL);
}
Union_Down_Left_Right_Up share_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value) {
    (void)value;
    return value;
}
Unit drop_Union_Down_Left_Right_Up(Union_Down_Left_Right_Up value) {
    (void)value;
    return (Unit){0};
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
String host_key_String(int64_t value) {
    (void)value;
    fflush(stdout);
    struct termios saved;
    int raw = 0;
    if (isatty(0) && tcgetattr(0, &saved) == 0) {
        struct termios unbuffered = saved;
        unbuffered.c_lflag &= (tcflag_t)~(ICANON | ECHO);
        unbuffered.c_cc[VMIN] = 1;
        unbuffered.c_cc[VTIME] = 0;
        tcsetattr(0, TCSANOW, &unbuffered);
        raw = 1;
    }
    int timeout = value < 0 ? 0 : value > 2147483647 ? 2147483647 : (int)value;
    struct pollfd ready = {0, POLLIN, 0};
    string_builder key = {0};
    if (poll(&ready, 1, timeout) > 0) {
        char byte;
        if (read(0, &byte, 1) == 1) {
            builder_bytes(&key, &byte, 1);
        }
    }
    if (raw) {
        tcsetattr(0, TCSANOW, &saved);
    }
    return builder_finish(&key);
}
_Bool equals_String(String left, String right) {
    (void)left;
    (void)right;
    _Bool same = string_same(left, right);
    string_drop(left);
    string_drop(right);
    return same;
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
Unit host_write_Unit(String value) {
    (void)value;
    if (value) {
        fwrite(value->bytes, 1, value->length, stdout);
    }
    fflush(stdout);
    string_drop(value);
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
int64_t int_sub(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a - (uint64_t)b);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    int64_t result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_int(result0);
    putchar('\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
