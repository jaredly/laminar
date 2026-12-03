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
typedef struct List_Char List_Char;
typedef struct Tuple_Char_List_Char Tuple_Char_List_Char;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Union_IndexOutOfBounds_Tuple_Int_Int Union_IndexOutOfBounds_Tuple_Int_Int;
typedef laminar_string *String;
typedef struct Union_Empty_NotADigit_String Union_Empty_NotADigit_String;
typedef struct Tuple_String_String_String Tuple_String_String_String;
typedef struct Union_DivisionByZero_IoError_Tuple_String_String_String Union_DivisionByZero_IoError_Tuple_String_String_String;
typedef struct Lens_String Lens_String;
typedef struct Union_DivisionByZero Union_DivisionByZero;
typedef struct Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String;
typedef struct Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0;
typedef struct Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String;
typedef struct Union_IoError_Tuple_String_String_String Union_IoError_Tuple_String_String_String;
typedef struct Callable_int64_t_to_int64_t_b14e13d862 Callable_int64_t_to_int64_t_b14e13d862;
typedef struct Union_Odd_Int Union_Odd_Int;
typedef struct Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String;
typedef struct Lens_Vector_String Lens_Vector_String;
typedef struct Callable_int64_t_to_int64_t_d9c99a8efb Callable_int64_t_to_int64_t_d9c99a8efb;
typedef struct Union_NotADigit_String Union_NotADigit_String;
typedef struct Union_DivisionByZero_Odd_Int Union_DivisionByZero_Odd_Int;
typedef struct Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int;
typedef struct Union_Empty Union_Empty;
typedef struct Vector_String Vector_String;
typedef struct Outcome0 Outcome0;
typedef struct Outcome1 Outcome1;
typedef struct Outcome2 Outcome2;
typedef struct Outcome3 Outcome3;
typedef struct Outcome4 Outcome4;
typedef struct Outcome5 Outcome5;
typedef struct Outcome6 Outcome6;
typedef struct Outcome7 Outcome7;
typedef struct Outcome8 Outcome8;
typedef Unit (*Func_Vector_String_to_Unit_09e3a1fcde)(void *, Vector_String);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
typedef int64_t (*Func_int64_t_to_int64_t_a2576fde77)(void *, int64_t);
typedef Unit (*Func_String_to_Unit_b25b30ea0f)(void *, String);
typedef Outcome6 (*Func_int64_t_to_int64_t_c843b0c35f)(void *, int64_t);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
enum { List_Char_nil = 0, List_Char_cons = 1 };
struct List_Char { uint32_t tag; union { Unit v0; Tuple_Char_List_Char *v1; } as; };
struct Tuple_Char_List_Char { uint32_t item0; List_Char item1; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
enum { Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds = 0 };
struct Union_IndexOutOfBounds_Tuple_Int_Int { uint32_t tag; union { Tuple_Int_Int v0; } as; };
enum { Union_Empty_NotADigit_String_Empty = 0, Union_Empty_NotADigit_String_NotADigit = 1 };
struct Union_Empty_NotADigit_String { uint32_t tag; union { Unit v0; String v1; } as; };
struct Tuple_String_String_String { String item0; String item1; String item2; };
enum { Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero = 0, Union_DivisionByZero_IoError_Tuple_String_String_String_IoError = 1 };
struct Union_DivisionByZero_IoError_Tuple_String_String_String { uint32_t tag; union { Unit v0; Tuple_String_String_String v1; } as; };
struct Lens_String { String *read; Func_String_to_Unit_b25b30ea0f restore; void *context; };
enum { Union_DivisionByZero_DivisionByZero = 0 };
struct Union_DivisionByZero { uint32_t tag; union { Unit v0; } as; };
enum { Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_DivisionByZero = 0, Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds = 1, Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError = 2 };
struct Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String { uint32_t tag; union { Unit v0; Tuple_Int_Int v1; Tuple_String_String_String v2; } as; };
enum { Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Completed = 0, Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Failed = 1 };
struct Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 { uint32_t tag; union { Unit v0; Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String v1; } as; };
enum { Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds = 0, Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError = 1 };
struct Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String { uint32_t tag; union { Tuple_Int_Int v0; Tuple_String_String_String v1; } as; };
enum { Union_IoError_Tuple_String_String_String_IoError = 0 };
struct Union_IoError_Tuple_String_String_String { uint32_t tag; union { Tuple_String_String_String v0; } as; };
struct Callable_int64_t_to_int64_t_b14e13d862 { void *environment; Func_to_Unit_67b7c9ce73 dispose; Func_int64_t_to_int64_t_c843b0c35f invoke0; };
enum { Union_Odd_Int_Odd = 0 };
struct Union_Odd_Int { uint32_t tag; union { int64_t v0; } as; };
enum { Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty = 0, Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds = 1, Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit = 2 };
struct Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String { uint32_t tag; union { Unit v0; Tuple_Int_Int v1; String v2; } as; };
struct Lens_Vector_String { Vector_String *read; Func_Vector_String_to_Unit_09e3a1fcde restore; void *context; };
struct Callable_int64_t_to_int64_t_d9c99a8efb { void *environment; Func_to_Unit_67b7c9ce73 dispose; Func_int64_t_to_int64_t_a2576fde77 invoke0; };
enum { Union_NotADigit_String_NotADigit = 0 };
struct Union_NotADigit_String { uint32_t tag; union { String v0; } as; };
enum { Union_DivisionByZero_Odd_Int_DivisionByZero = 0, Union_DivisionByZero_Odd_Int_Odd = 1 };
struct Union_DivisionByZero_Odd_Int { uint32_t tag; union { Unit v0; int64_t v1; } as; };
enum { Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero = 0, Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError = 1, Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd = 2 };
struct Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int { uint32_t tag; union { Unit v0; Tuple_String_String_String v1; int64_t v2; } as; };
enum { Union_Empty_Empty = 0 };
struct Union_Empty { uint32_t tag; union { Unit v0; } as; };
struct Vector_String { String *elements; size_t length; size_t capacity; };
struct Outcome0 { bool failed; union { int64_t ok; Union_NotADigit_String error; } as; };
struct Outcome1 { bool failed; union { int64_t ok; Union_Empty_NotADigit_String error; } as; };
struct Outcome2 { bool failed; union { Unit ok; Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String error; } as; };
struct Outcome3 { bool failed; union { String ok; Union_IndexOutOfBounds_Tuple_Int_Int error; } as; };
struct Outcome4 { bool failed; union { String ok; Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String error; } as; };
struct Outcome5 { bool failed; union { int64_t ok; Union_DivisionByZero error; } as; };
struct Outcome6 { bool failed; union { int64_t ok; Union_DivisionByZero_Odd_Int error; } as; };
struct Outcome7 { bool failed; union { Unit ok; Union_IoError_Tuple_String_String_String error; } as; };
struct Outcome8 { bool failed; union { Lens_String ok; Union_IndexOutOfBounds_Tuple_Int_Int error; } as; };
typedef struct { Vector_String read0; } Backing_Vector_String;
typedef struct { Vector_String focus; } Restore0;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
void retain_context(void *context);
_Bool unique_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
laminar_string *string_share(laminar_string *s);
laminar_string *string_dup(laminar_string *s);
_Bool string_same(laminar_string *a, laminar_string *b);
void builder_bytes(string_builder *b, const char *bytes, size_t length);
void builder_string(string_builder *b, laminar_string *s);
void builder_char(string_builder *b, uint32_t c);
void builder_int(string_builder *b, int64_t x);
laminar_string *builder_finish(string_builder *b);
void print_string(laminar_string *s);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(void *environment, String text);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(void *environment, uint32_t c);
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(void *environment, String text);
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(void *environment, Callable_int64_t_to_int64_t_b14e13d862 f, int64_t x);
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(void *environment, String text);
Lens_Vector_String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(void *environment, Vector_String lines);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(void *environment, String text, Lens_Vector_String out);
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(void *environment, String text);
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve(void *environment, int64_t n);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(void *environment, String text);
int64_t closure(void *environment, int64_t n);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(void *environment, Callable_int64_t_to_int64_t_d9c99a8efb f, int64_t x);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(void *environment, List_Char chars, int64_t total);
Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 entry(void *environment);
Outcome5 native0(void *environment, int64_t arg0, int64_t arg1);
Outcome5 native1(void *environment, int64_t arg0, int64_t arg1);
Outcome7 native2(void *environment, String arg0);
Outcome8 native3(void *environment, int64_t arg0, Lens_Vector_String arg1);
String *vector_at_Vector_String(Vector_String value, int64_t index);
Callable_int64_t_to_int64_t_b14e13d862 share_Callable_int64_t_to_int64_t_b14e13d862(Callable_int64_t_to_int64_t_b14e13d862 value);
Vector_String vector_push_Vector_String(Vector_String value, String item);
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error0(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error1(Union_IoError_Tuple_String_String_String from);
void vector_drop_Vector_String(Vector_String value);
Unit restore0(void *opaque, Vector_String replacement);
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error2(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error3(Union_Empty_NotADigit_String from);
_Bool equals_String(String left, String right);
Union_Empty_NotADigit_String convert_error4(Union_Empty from);
List_Char char_list_List_Char(String value);
Union_Empty_NotADigit_String convert_error5(Union_NotADigit_String from);
Union_DivisionByZero_Odd_Int convert_error6(Union_DivisionByZero from);
Union_DivisionByZero_Odd_Int convert_error7(Union_Odd_Int from);
Callable_int64_t_to_int64_t_d9c99a8efb share_Callable_int64_t_to_int64_t_d9c99a8efb(Callable_int64_t_to_int64_t_d9c99a8efb value);
List_Char share_List_Char(List_Char value);
Unit drop_List_Char(List_Char value);
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error8(Union_IoError_Tuple_String_String_String from);
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error9(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int convert_error10(Union_DivisionByZero_Odd_Int from);
Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int convert_error11(Union_IoError_Tuple_String_String_String from);
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error12(Union_DivisionByZero_IoError_Tuple_String_String_String from);
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String share_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String value);
Unit drop_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String value);
int64_t int_add(int64_t a, int64_t b);
int64_t int_mul(int64_t a, int64_t b);
int64_t int_div(int64_t a, int64_t b);
int64_t int_rem(int64_t a, int64_t b);
size_t utf8_encode(uint32_t c, char *out);
size_t utf8_decode(const unsigned char *in, size_t length, uint32_t *out);
void print_int(int64_t value);
void print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 value);
void print_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String value);
Unit drop_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 value);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(void *environment, String text) {
    (void)environment;
    Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String v1 = (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){0};
    String v0 = NULL;
     {
        String text_2 = string_share(text);
        Outcome4 raised1 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(NULL, text_2);
        if (__builtin_expect(raised1.failed, 0)) {
            v1 = raised1.as.error;
            goto catch0;
        }
        v0 = raised1.as.ok;
        goto caught0;
    }
    catch0: ;
     {
        String v4 = NULL;
        switch (v1.tag) {
            case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty:
            {
                v4 = string_new("nothing to read", 15);
                break;
            }
            case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit:
            {
                String c = string_share(v1.as.v2);
                string_builder v7 = {0};
                builder_bytes(&v7, "stopped at '", 12);
                builder_string(&v7, c);
                builder_bytes(&v7, "'", 1);
                String v6 = builder_finish(&v7);
                string_drop(v1.as.v2);
                v4 = v6;
                break;
            }
            default:
            {
                Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String v8 = v1;
                Union_IndexOutOfBounds_Tuple_Int_Int v9 = {0};
                switch (v8.tag) {
                    case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds:
                    {
                        Tuple_Int_Int v10 = v8.as.v1;
                        v9 = (Union_IndexOutOfBounds_Tuple_Int_Int){.tag=Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v0=v10};
                        break;
                    }
                    default:
                    {
                        abort();
                        break;
                    }
                }
                Union_IndexOutOfBounds_Tuple_Int_Int v12 = v9;
                Union_IndexOutOfBounds_Tuple_Int_Int v14 = v12;
                string_drop(text);
                return (Outcome3){.failed = true, .as.error = v14};
                break;
            }
        }
        v0 = v4;
    }
    caught0: ;
    string_drop(text);
    return (Outcome3){.as.ok = v0};
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(void *environment, uint32_t c) {
    (void)environment;
    int64_t v0 = 0;
    if (c == '0') {
        v0 = 0;
    }
    else if (c == '1') {
        v0 = 1;
    }
    else if (c == '2') {
        v0 = 2;
    }
    else if (c == '3') {
        v0 = 3;
    }
    else if (c == '4') {
        v0 = 4;
    }
    else if (c == '5') {
        v0 = 5;
    }
    else if (c == '6') {
        v0 = 6;
    }
    else if (c == '7') {
        v0 = 7;
    }
    else if (c == '8') {
        v0 = 8;
    }
    else if (c == '9') {
        v0 = 9;
    }
    else {
        string_builder v12 = {0};
        builder_bytes(&v12, "", 0);
        builder_char(&v12, c);
        builder_bytes(&v12, "", 0);
        String v11 = builder_finish(&v12);
        Union_NotADigit_String v13 = (Union_NotADigit_String){.tag=Union_NotADigit_String_NotADigit, .as.v0=v11};
        Union_NotADigit_String v15 = v13;
        return (Outcome0){.failed = true, .as.error = v15};
    }
    return (Outcome0){.as.ok = v0};
}
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(void *environment, String text) {
    (void)environment;
    Union_NotADigit_String v1 = (Union_NotADigit_String){0};
    String v0 = NULL;
     {
        String text_2 = string_share(text);
        Outcome0 raised3 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(NULL, text_2);
        if (__builtin_expect(raised3.failed, 0)) {
            v1 = raised3.as.error;
            goto catch2;
        }
        int64_t v3 = raised3.as.ok;
        string_builder v5 = {0};
        builder_bytes(&v5, "", 0);
        builder_int(&v5, v3);
        builder_bytes(&v5, "", 0);
        v0 = builder_finish(&v5);
        goto caught2;
    }
    catch2: ;
     {
        String v6 = NULL;
        switch (v1.tag) {
            case Union_NotADigit_String_NotADigit:
            {
                String c = string_share(v1.as.v0);
                string_builder v8 = {0};
                builder_bytes(&v8, "not a number: ", 14);
                builder_string(&v8, c);
                builder_bytes(&v8, "", 0);
                String v7 = builder_finish(&v8);
                string_drop(v1.as.v0);
                v6 = v7;
                break;
            }
        }
        v0 = v6;
    }
    caught2: ;
    string_drop(text);
    return v0;
}
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(void *environment, Callable_int64_t_to_int64_t_b14e13d862 f, int64_t x) {
    (void)environment;
    Callable_int64_t_to_int64_t_b14e13d862 f_2 = share_Callable_int64_t_to_int64_t_b14e13d862(f);
    Outcome6 raised4 = f_2.invoke0(f_2.environment, x);
    if (__builtin_expect(raised4.failed, 0)) {
        if (f.dispose) {
            f.dispose(f.environment);
        }
        return (Outcome6){.failed = true, .as.error = raised4.as.error};
    }
    int64_t first = raised4.as.ok;
    Callable_int64_t_to_int64_t_b14e13d862 f_3 = share_Callable_int64_t_to_int64_t_b14e13d862(f);
    Outcome6 raised5 = f_3.invoke0(f_3.environment, first);
    if (__builtin_expect(raised5.failed, 0)) {
        if (f.dispose) {
            f.dispose(f.environment);
        }
        return (Outcome6){.failed = true, .as.error = raised5.as.error};
    }
    int64_t v1 = raised5.as.ok;
    if (f.dispose) {
        f.dispose(f.environment);
    }
    return (Outcome6){.as.ok = v1};
}
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(void *environment, String text) {
    (void)environment;
    Vector_String v3 = {0};
    String v4 = string_new("nothing yet", 11);
    Vector_String v5 = vector_push_Vector_String(v3, v4);
    Lens_Vector_String v6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(NULL, v5);
    String text_2 = string_share(text);
    Lens_Vector_String v11 = (Lens_Vector_String){.read=v6.read};
    Outcome2 raised6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(NULL, text_2, v11);
    if (__builtin_expect(raised6.failed, 0)) {
        Vector_String v12 = *v6.read;
        if (v6.restore) {
            v6.restore(v6.context, v12);
        }
        else {
        }
        string_drop(text);
        return (Outcome4){.failed = true, .as.error = raised6.as.error};
    }
    String v14 = string_new("done", 4);
    Vector_String v15 = *v6.read;
    if (v6.restore) {
        v6.restore(v6.context, v15);
    }
    else {
    }
    string_drop(text);
    return (Outcome4){.as.ok = v14};
}
Lens_Vector_String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(void *environment, Vector_String lines) {
    (void)environment;
    Restore0 *ctx = allocate_context(sizeof *ctx);
    ctx->focus = lines;
    Lens_Vector_String v19 = (Lens_Vector_String){.read=&ctx->focus};
    v19.restore = restore0;
    v19.context = ctx;
    return v19;
}
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(void *environment, String text, Lens_Vector_String out) {
    (void)environment;
    Lens_Vector_String v3 = (Lens_Vector_String){.read=out.read};
    Outcome8 raised10 = native3(NULL, 0, v3);
    if (__builtin_expect(raised10.failed, 0)) {
        string_drop(text);
        return (Outcome2){.failed = true, .as.error = convert_error2(raised10.as.error)};
    }
    Lens_String v2 = raised10.as.ok;
    String text_2 = string_share(text);
    string_builder v5 = {0};
    builder_bytes(&v5, "reading '", 9);
    builder_string(&v5, text_2);
    builder_bytes(&v5, "'", 1);
    String v4 = builder_finish(&v5);
    String v6 = *v2.read;
    if (v2.restore) {
        v2.restore(v2.context, v4);
    }
    else {
        *v2.read = v4;
    }
    string_drop(v6);
    String text_3 = string_share(text);
    Outcome1 raised11 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(NULL, text_3);
    if (__builtin_expect(raised11.failed, 0)) {
        string_drop(text);
        return (Outcome2){.failed = true, .as.error = convert_error3(raised11.as.error)};
    }
    int64_t n = raised11.as.ok;
    Lens_Vector_String v14 = (Lens_Vector_String){.read=out.read};
    Outcome8 raised12 = native3(NULL, 0, v14);
    if (__builtin_expect(raised12.failed, 0)) {
        string_drop(text);
        return (Outcome2){.failed = true, .as.error = convert_error2(raised12.as.error)};
    }
    Lens_String v13 = raised12.as.ok;
    string_builder v16 = {0};
    builder_bytes(&v16, "read ", 5);
    builder_int(&v16, n);
    builder_bytes(&v16, "", 0);
    String v15 = builder_finish(&v16);
    String v17 = *v13.read;
    if (v13.restore) {
        v13.restore(v13.context, v15);
    }
    else {
        *v13.read = v15;
    }
    string_drop(v17);
    Unit v20 = {0};
    string_drop(text);
    return (Outcome2){.as.ok = v20};
}
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(void *environment, String text) {
    (void)environment;
    String text_2 = string_share(text);
    String v0 = string_new("", 0);
    bool v1 = equals_String(text_2, v0);
    int64_t v2 = 0;
    if (v1) {
        Union_Empty v3 = (Union_Empty){.tag=Union_Empty_Empty, .as.v0=(Unit){0}};
        Union_Empty v5 = v3;
        string_drop(text);
        return (Outcome1){.failed = true, .as.error = convert_error4(v5)};
    }
    else {
        String text_3 = string_share(text);
        List_Char v7 = char_list_List_Char(text_3);
        Outcome0 raised13 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(NULL, v7, 0);
        if (__builtin_expect(raised13.failed, 0)) {
            string_drop(text);
            return (Outcome1){.failed = true, .as.error = convert_error5(raised13.as.error)};
        }
        v2 = raised13.as.ok;
    }
    string_drop(text);
    return (Outcome1){.as.ok = v2};
}
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve(void *environment, int64_t n) {
    (void)environment;
    Outcome5 raised14 = native0(NULL, n, 2);
    if (__builtin_expect(raised14.failed, 0)) {
        return (Outcome6){.failed = true, .as.error = convert_error6(raised14.as.error)};
    }
    int64_t v1 = raised14.as.ok;
    int64_t v4 = 0;
    if (v1 != 0) {
        Union_Odd_Int v7 = (Union_Odd_Int){.tag=Union_Odd_Int_Odd, .as.v0=int_mul(n, 1)};
        Union_Odd_Int v9 = v7;
        return (Outcome6){.failed = true, .as.error = convert_error7(v9)};
    }
    else {
        Outcome5 raised15 = native1(NULL, n, 2);
        if (__builtin_expect(raised15.failed, 0)) {
            return (Outcome6){.failed = true, .as.error = convert_error6(raised15.as.error)};
        }
        v4 = raised15.as.ok;
    }
    return (Outcome6){.as.ok = v4};
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(void *environment, String text) {
    (void)environment;
    Union_Empty_NotADigit_String v1 = (Union_Empty_NotADigit_String){0};
    int64_t v0 = 0;
     {
        String text_2 = string_share(text);
        Outcome1 raised17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(NULL, text_2);
        if (__builtin_expect(raised17.failed, 0)) {
            v1 = raised17.as.error;
            goto catch16;
        }
        v0 = raised17.as.ok;
        goto caught16;
    }
    catch16: ;
     {
        int64_t v4 = 0;
        switch (v1.tag) {
            case Union_Empty_NotADigit_String_Empty:
            {
                v4 = 0;
                break;
            }
            default:
            {
                Union_Empty_NotADigit_String v6 = v1;
                Union_NotADigit_String v7 = {0};
                switch (v6.tag) {
                    case Union_Empty_NotADigit_String_NotADigit:
                    {
                        String v8 = v6.as.v1;
                        v7 = (Union_NotADigit_String){.tag=Union_NotADigit_String_NotADigit, .as.v0=v8};
                        break;
                    }
                    default:
                    {
                        abort();
                        break;
                    }
                }
                Union_NotADigit_String v10 = v7;
                Union_NotADigit_String v12 = v10;
                string_drop(text);
                return (Outcome0){.failed = true, .as.error = v12};
                break;
            }
        }
        v0 = v4;
    }
    caught16: ;
    string_drop(text);
    return (Outcome0){.as.ok = v0};
}
int64_t closure(void *environment, int64_t n) {
    (void)environment;
    return int_mul(n, 3);
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(void *environment, Callable_int64_t_to_int64_t_d9c99a8efb f, int64_t x) {
    (void)environment;
    Callable_int64_t_to_int64_t_d9c99a8efb f_2 = share_Callable_int64_t_to_int64_t_d9c99a8efb(f);
    int64_t first = f_2.invoke0(f_2.environment, x);
    Callable_int64_t_to_int64_t_d9c99a8efb f_3 = share_Callable_int64_t_to_int64_t_d9c99a8efb(f);
    int64_t v1 = f_3.invoke0(f_3.environment, first);
    if (f.dispose) {
        f.dispose(f.environment);
    }
    return v1;
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(void *environment, List_Char chars, int64_t total) {
    (void)environment;
    List_Char chars_2 = share_List_Char(chars);
    int64_t v0 = 0;
    switch (chars_2.tag) {
        case List_Char_nil:
        {
            v0 = int_mul(total, 1);
            break;
        }
        case List_Char_cons:
        {
            Tuple_Char_List_Char v3 = (unique_context(chars_2.as.v1) ? *chars_2.as.v1 : (Tuple_Char_List_Char){(*chars_2.as.v1).item0, share_List_Char((*chars_2.as.v1).item1)});
            release_context(chars_2.as.v1);
            List_Char rest = share_List_Char(v3.item1);
            uint32_t c = v3.item0;
            Outcome0 raised18 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(NULL, c);
            if (__builtin_expect(raised18.failed, 0)) {
                drop_List_Char(rest);
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                drop_List_Char(v3.item1);
                drop_List_Char(chars);
                return (Outcome0){.failed = true, .as.error = raised18.as.error};
            }
            int64_t v8 = raised18.as.ok;
            Outcome0 raised19 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(NULL, rest, int_add(int_mul(total, 10), v8));
            if (__builtin_expect(raised19.failed, 0)) {
                drop_List_Char(v3.item1);
                drop_List_Char(chars);
                return (Outcome0){.failed = true, .as.error = raised19.as.error};
            }
            int64_t v10 = raised19.as.ok;
            drop_List_Char(v3.item1);
            v0 = v10;
            break;
        }
    }
    drop_List_Char(chars);
    return (Outcome0){.as.ok = v0};
}
Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 entry(void *environment) {
    (void)environment;
    Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String v1 = (Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){0};
    Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 v0 = {0};
     {
        String v3 = string_new("42", 2);
        String v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(NULL, v3);
        Outcome7 raised21 = native2(NULL, v4);
        if (__builtin_expect(raised21.failed, 0)) {
            v1 = convert_error8(raised21.as.error);
            goto catch20;
        }
        String v8 = string_new("", 0);
        String v9 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(NULL, v8);
        Outcome7 raised22 = native2(NULL, v9);
        if (__builtin_expect(raised22.failed, 0)) {
            v1 = convert_error8(raised22.as.error);
            goto catch20;
        }
        String v13 = string_new("4x2", 3);
        String v14 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(NULL, v13);
        Outcome7 raised23 = native2(NULL, v14);
        if (__builtin_expect(raised23.failed, 0)) {
            v1 = convert_error8(raised23.as.error);
            goto catch20;
        }
        String v18 = string_new("7", 1);
        Outcome3 raised24 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(NULL, v18);
        if (__builtin_expect(raised24.failed, 0)) {
            v1 = convert_error9(raised24.as.error);
            goto catch20;
        }
        String v19 = raised24.as.ok;
        Outcome7 raised25 = native2(NULL, v19);
        if (__builtin_expect(raised25.failed, 0)) {
            v1 = convert_error8(raised25.as.error);
            goto catch20;
        }
        String v23 = string_new("seven", 5);
        Outcome3 raised26 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(NULL, v23);
        if (__builtin_expect(raised26.failed, 0)) {
            v1 = convert_error9(raised26.as.error);
            goto catch20;
        }
        String v24 = raised26.as.ok;
        Outcome7 raised27 = native2(NULL, v24);
        if (__builtin_expect(raised27.failed, 0)) {
            v1 = convert_error8(raised27.as.error);
            goto catch20;
        }
        Callable_int64_t_to_int64_t_d9c99a8efb v28 = (Callable_int64_t_to_int64_t_d9c99a8efb){.environment=NULL, .invoke0=closure};
        int64_t v30 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(NULL, v28, 2);
        string_builder v32 = {0};
        builder_bytes(&v32, "", 0);
        builder_int(&v32, v30);
        builder_bytes(&v32, "", 0);
        String v31 = builder_finish(&v32);
        Outcome7 raised28 = native2(NULL, v31);
        if (__builtin_expect(raised28.failed, 0)) {
            v1 = convert_error8(raised28.as.error);
            goto catch20;
        }
        Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int v36 = (Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int){0};
        Unit v35 = {0};
         {
            Callable_int64_t_to_int64_t_b14e13d862 v38 = (Callable_int64_t_to_int64_t_b14e13d862){.environment=NULL, .invoke0=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve};
            Outcome6 raised30 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(NULL, v38, 12);
            if (__builtin_expect(raised30.failed, 0)) {
                v36 = convert_error10(raised30.as.error);
                goto catch29;
            }
            int64_t v40 = raised30.as.ok;
            string_builder v42 = {0};
            builder_bytes(&v42, "", 0);
            builder_int(&v42, v40);
            builder_bytes(&v42, "", 0);
            String v41 = builder_finish(&v42);
            Outcome7 raised31 = native2(NULL, v41);
            if (__builtin_expect(raised31.failed, 0)) {
                v36 = convert_error11(raised31.as.error);
                goto catch29;
            }
            Callable_int64_t_to_int64_t_b14e13d862 v46 = (Callable_int64_t_to_int64_t_b14e13d862){.environment=NULL, .invoke0=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve};
            Outcome6 raised32 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(NULL, v46, 6);
            if (__builtin_expect(raised32.failed, 0)) {
                v36 = convert_error10(raised32.as.error);
                goto catch29;
            }
            int64_t v48 = raised32.as.ok;
            string_builder v50 = {0};
            builder_bytes(&v50, "", 0);
            builder_int(&v50, v48);
            builder_bytes(&v50, "", 0);
            String v49 = builder_finish(&v50);
            Outcome7 raised33 = native2(NULL, v49);
            if (__builtin_expect(raised33.failed, 0)) {
                v36 = convert_error11(raised33.as.error);
                goto catch29;
            }
            v35 = raised33.as.ok;
            goto caught29;
        }
        catch29: ;
         {
            Unit v52 = {0};
            switch (v36.tag) {
                case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd:
                {
                    int64_t n = v36.as.v2;
                    string_builder v54 = {0};
                    builder_bytes(&v54, "", 0);
                    builder_int(&v54, n);
                    builder_bytes(&v54, " is odd", 7);
                    String v53 = builder_finish(&v54);
                    Outcome7 raised34 = native2(NULL, v53);
                    if (__builtin_expect(raised34.failed, 0)) {
                        v1 = convert_error8(raised34.as.error);
                        goto catch20;
                    }
                    v52 = raised34.as.ok;
                    break;
                }
                default:
                {
                    Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int v56 = v36;
                    Union_DivisionByZero_IoError_Tuple_String_String_String v57 = {0};
                    switch (v56.tag) {
                        case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero:
                        {
                            v57 = (Union_DivisionByZero_IoError_Tuple_String_String_String){.tag=Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero, .as.v0=(Unit){0}};
                            break;
                        }
                        case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError:
                        {
                            Tuple_String_String_String v59 = v56.as.v1;
                            v57 = (Union_DivisionByZero_IoError_Tuple_String_String_String){.tag=Union_DivisionByZero_IoError_Tuple_String_String_String_IoError, .as.v1=v59};
                            break;
                        }
                        default:
                        {
                            abort();
                            break;
                        }
                    }
                    Union_DivisionByZero_IoError_Tuple_String_String_String v61 = v57;
                    Union_DivisionByZero_IoError_Tuple_String_String_String v63 = v61;
                    v1 = convert_error12(v63);
                    goto catch20;
                    break;
                }
            }
            v35 = v52;
        }
        caught29: ;
        Unit v34 = v35;
        v0 = (Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0){.tag=Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Completed, .as.v0=v34};
        goto caught20;
    }
    catch20: ;
     {
        Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 v65 = {0};
        Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String error = share_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(v1);
        Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 v66 = (Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0){.tag=Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Failed, .as.v1=error};
        drop_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(v1);
        v65 = v66;
        v0 = v65;
    }
    caught20: ;
    return v0;
}
Outcome5 native0(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg1 == 0) {
        return (Outcome5){.failed=true, .as.error=(Union_DivisionByZero){.tag=Union_DivisionByZero_DivisionByZero, .as.v0=(Unit){0}}};
    }
    return (Outcome5){.as.ok = int_rem(arg0, arg1)};
}
Outcome5 native1(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg1 == 0) {
        return (Outcome5){.failed=true, .as.error=(Union_DivisionByZero){.tag=Union_DivisionByZero_DivisionByZero, .as.v0=(Unit){0}}};
    }
    return (Outcome5){.as.ok = int_div(arg0, arg1)};
}
Outcome7 native2(void *environment, String arg0) {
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
        return (Outcome7){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("print", 5), .item2=string_new("stdout", 6)}}};
    }
    return (Outcome7){.as.ok = (Unit){0}};
}
String *vector_at_Vector_String(Vector_String value, int64_t index) {
    if (index < 0 || (uint64_t)index >= value.length) {
        abort();
    }
    return &value.elements[(size_t)index];
}
Outcome8 native3(void *environment, int64_t arg0, Lens_Vector_String arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg0 < 0 || arg0 >= (int64_t)(*arg1.read).length) {
        return (Outcome8){.failed=true, .as.error=(Union_IndexOutOfBounds_Tuple_Int_Int){.tag=Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v0=(Tuple_Int_Int){.item0=arg0, .item1=(int64_t)(*arg1.read).length}}};
    }
    String *at = vector_at_Vector_String(*arg1.read, arg0);
    return (Outcome8){.as.ok = (Lens_String){.read=at}};
}
Callable_int64_t_to_int64_t_b14e13d862 share_Callable_int64_t_to_int64_t_b14e13d862(Callable_int64_t_to_int64_t_b14e13d862 value) {
    if (value.environment) {
        retain_context(value.environment);
    }
    return value;
}
Vector_String vector_push_Vector_String(Vector_String value, String item) {
    if (value.length == value.capacity) {
        if (value.capacity > SIZE_MAX / 2 / sizeof item) {
            laminar_out_of_memory("vector growth");
        }
        size_t capacity = value.capacity ? value.capacity * 2 : 4;
        String *elements = allocate_context(capacity * sizeof *elements);
        for (size_t i = 0; i < value.length; i++) {
            elements[i] = value.elements[i];
        }
        if (value.elements) {
            release_context(value.elements);
        }
        value.elements = elements;
        value.capacity = capacity;
    }
    value.elements[value.length++] = item;
    return value;
}
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error0(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, .as.v0 = from.as.v0};
    }
    abort();
}
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error1(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v1 = from.as.v0};
    }
    abort();
}
void vector_drop_Vector_String(Vector_String value) {
    if (value.elements && unique_context(value.elements)) {
        for (size_t i = 0; i < value.length; i++) {
            string_drop(value.elements[i]);
        }
    }
    if (value.elements) {
        release_context(value.elements);
    }
}
Unit restore0(void *opaque, Vector_String replacement) {
    Restore0 *ctx = opaque;
    (void)replacement;
    Vector_String open = replacement;
    Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String v2 = (Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){0};
    Unit v1 = (Unit){0};
    (void)v1;
    Vector_String v14 = (Vector_String){0};
    Vector_String v18 = (Vector_String){0};
     {
        int64_t v4 = 0;
        Backing_Vector_String *back1 = allocate_context(sizeof *back1);
        back1->read0 = open;
        Lens_Vector_String v6 = (Lens_Vector_String){.read=&back1->read0};
        Outcome8 raised8 = native3(NULL, v4, v6);
        if (__builtin_expect(raised8.failed, 0)) {
            Vector_String v7 = *v6.read;
            release_context(back1);
            v2 = convert_error0(raised8.as.error);
            v14 = v7;
            goto catch7;
        }
        Lens_String v5 = raised8.as.ok;
        String v8 = string_dup(*v5.read);
        String v9 = *v5.read;
        if (v5.restore) {
            v5.restore(v5.context, v9);
        }
        else {
        }
        Vector_String v10 = *v6.read;
        release_context(back1);
        string_builder v12 = {0};
        builder_bytes(&v12, "closing the log, ", 17);
        builder_string(&v12, v8);
        builder_bytes(&v12, "", 0);
        String v11 = builder_finish(&v12);
        Outcome7 raised9 = native2(NULL, v11);
        if (__builtin_expect(raised9.failed, 0)) {
            v2 = convert_error1(raised9.as.error);
            v14 = v10;
            goto catch7;
        }
        Unit v13 = raised9.as.ok;
        v1 = v13;
        v18 = v10;
        goto caught7;
    }
    catch7: ;
     {
        Unit v15 = (Unit){0};
        switch (v2.tag) {
            case Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError:
            {
                string_drop(v2.as.v1.item0);
                string_drop(v2.as.v1.item1);
                string_drop(v2.as.v1.item2);
                Unit v16 = (Unit){0};
                v15 = v16;
                break;
            }
            case Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds:
            {
                Unit v17 = (Unit){0};
                v15 = v17;
                break;
            }
        }
        v1 = v15;
        v18 = v14;
    }
    caught7: ;
    vector_drop_Vector_String(v18);
    release_context(ctx);
    return (Unit){0};
}
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error2(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){.tag = Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds, .as.v1 = from.as.v0};
    }
    abort();
}
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error3(Union_Empty_NotADigit_String from) {
    if (from.tag == Union_Empty_NotADigit_String_Empty) {
        return (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){.tag = Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_Empty_NotADigit_String_NotADigit) {
        return (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){.tag = Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit, .as.v2 = from.as.v1};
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
Union_Empty_NotADigit_String convert_error4(Union_Empty from) {
    if (from.tag == Union_Empty_Empty) {
        return (Union_Empty_NotADigit_String){.tag = Union_Empty_NotADigit_String_Empty, .as.v0 = from.as.v0};
    }
    abort();
}
List_Char char_list_List_Char(String value) {
    List_Char out = (List_Char){.tag=List_Char_nil, .as.v0=(Unit){0}};
    size_t length = value ? value->length : 0;
    uint32_t *points = length <= SIZE_MAX / sizeof *points ? malloc(length ? length * sizeof *points : 1) : NULL;
    if (!points) {
        laminar_out_of_memory("string to list conversion");
    }
    size_t count = 0;
    for (size_t i = 0; i < length;) {
        i += utf8_decode(value->bytes + i, length - i, &points[count++]);
    }
    while (count > 0) {
        Tuple_Char_List_Char *cell = allocate_context(sizeof *cell);
        *cell = (Tuple_Char_List_Char){points[--count], out};
        out = (List_Char){.tag=List_Char_cons, .as.v1=cell};
    }
    free(points);
    string_drop(value);
    return out;
}
Union_Empty_NotADigit_String convert_error5(Union_NotADigit_String from) {
    if (from.tag == Union_NotADigit_String_NotADigit) {
        return (Union_Empty_NotADigit_String){.tag = Union_Empty_NotADigit_String_NotADigit, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_Odd_Int convert_error6(Union_DivisionByZero from) {
    if (from.tag == Union_DivisionByZero_DivisionByZero) {
        return (Union_DivisionByZero_Odd_Int){.tag = Union_DivisionByZero_Odd_Int_DivisionByZero, .as.v0 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_Odd_Int convert_error7(Union_Odd_Int from) {
    if (from.tag == Union_Odd_Int_Odd) {
        return (Union_DivisionByZero_Odd_Int){.tag = Union_DivisionByZero_Odd_Int_Odd, .as.v1 = from.as.v0};
    }
    abort();
}
Callable_int64_t_to_int64_t_d9c99a8efb share_Callable_int64_t_to_int64_t_d9c99a8efb(Callable_int64_t_to_int64_t_d9c99a8efb value) {
    if (value.environment) {
        retain_context(value.environment);
    }
    return value;
}
List_Char share_List_Char(List_Char value) {
    (void)value;
    if (value.tag == List_Char_cons) {
        retain_context(value.as.v1);
    }
    return value;
}
Unit drop_List_Char(List_Char value) {
    (void)value;
    if (value.tag == List_Char_cons) {
        if (unique_context(value.as.v1)) {
            drop_List_Char((*value.as.v1).item1);
        }
        release_context(value.as.v1);
    }
    return (Unit){0};
}
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error8(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v2 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error9(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int convert_error10(Union_DivisionByZero_Odd_Int from) {
    if (from.tag == Union_DivisionByZero_Odd_Int_DivisionByZero) {
        return (Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int){.tag = Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_DivisionByZero_Odd_Int_Odd) {
        return (Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int){.tag = Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd, .as.v2 = from.as.v1};
    }
    abort();
}
Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int convert_error11(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int){.tag = Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error12(Union_DivisionByZero_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_DivisionByZero, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_IoError) {
        return (Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v2 = from.as.v1};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String share_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError) {
        value.as.v2 = (Tuple_String_String_String){string_share(value.as.v2.item0), string_share(value.as.v2.item1), string_share(value.as.v2.item2)};
    }
    return value;
}
Unit drop_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError) {
        string_drop(value.as.v2.item0);
        string_drop(value.as.v2.item1);
        string_drop(value.as.v2.item2);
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
laminar_string *string_dup(laminar_string *s) {
    return s ? string_new((const char *)s->bytes, s->length) : NULL;
}
_Bool string_same(laminar_string *a, laminar_string *b) {
    size_t n = a ? a->length : 0;
    return n == (b ? b->length : 0) && (!n || memcmp(a->bytes, b->bytes, n) == 0);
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
void builder_char(string_builder *b, uint32_t c) {
    char bytes[4];
    builder_bytes(b, bytes, utf8_encode(c, bytes));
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
int64_t int_mul(int64_t a, int64_t b) {
    return (int64_t)((uint64_t)a * (uint64_t)b);
}
int64_t int_div(int64_t a, int64_t b) {
    if (b == 0) {
        fflush(stdout);
        abort();
    }
    if (b == -1) {
        return (int64_t)(0u - (uint64_t)a);
    }
    return a / b;
}
int64_t int_rem(int64_t a, int64_t b) {
    if (b == 0) {
        fflush(stdout);
        abort();
    }
    if (b == -1) {
        return 0;
    }
    return a % b;
}
size_t utf8_encode(uint32_t c, char *out) {
    if (c < 0x80) {
        out[0] = (char)c;
        return 1;
    }
    size_t n = c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    for (size_t i = n - 1; i > 0; i--) {
        out[i] = (char)(0x80 | (c & 0x3F));
        c >>= 6;
    }
    out[0] = (char)((0xF00u >> n) | c);
    return n;
}
size_t utf8_decode(const unsigned char *in, size_t length, uint32_t *out) {
    unsigned char lead = in[0];
    if (lead < 0x80) {
        *out = lead;
        return 1;
    }
    size_t n = lead >= 0xF0 && lead <= 0xF4 ? 4 : lead >= 0xE0 && lead <= 0xEF ? 3 : lead >= 0xC2 && lead <= 0xDF ? 2 : 0;
    *out = 0xFFFD;
    if (n == 0 || n > length) {
        return 1;
    }
    uint32_t c = lead & (0x7Fu >> n);
    for (size_t i = 1; i < n; i++) {
        if ((in[i] & 0xC0) != 0x80) {
            return 1;
        }
        c = (c << 6) | (in[i] & 0x3F);
    }
    if ((n == 3 && c < 0x800) || (n == 4 && (c < 0x10000 || c > 0x10FFFF)) || (c >= 0xD800 && c <= 0xDFFF)) {
        return 1;
    }
    *out = c;
    return n;
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0(result0);
    putchar('\n');
    drop_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_DivisionByZero) {
        fputs("{\"kind\":\"variant\",\"name\":\"DivisionByZero\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds) {
        fputs("{\"kind\":\"variant\",\"name\":\"IndexOutOfBounds\",\"items\":[", stdout);
        putchar('[');
        print_int(value.as.v1.item0);
        putchar(',');
        print_int(value.as.v1.item1);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError) {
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
}
void print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Completed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[", stdout);
        fputs("null", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Failed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[", stdout);
        print_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(value.as.v1);
        fputs("]}", stdout);
    }
}
Unit drop_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Failed) {
        drop_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(value.as.v1);
    }
    return (Unit){0};
}
