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
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(void *environment, String text);
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(void *environment, String text);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(void *environment, String text);
int64_t closure(void *environment, int64_t n);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(void *environment, String text);
Lens_Vector_String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(void *environment, Vector_String lines);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(void *environment, String text, Lens_Vector_String out);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(void *environment, uint32_t c);
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(void *environment, String text);
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(void *environment, Callable_int64_t_to_int64_t_b14e13d862 f, int64_t x);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(void *environment, Callable_int64_t_to_int64_t_d9c99a8efb f, int64_t x);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(void *environment, List_Char chars, int64_t total);
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve(void *environment, int64_t n);
Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 entry(void *environment);
Outcome5 native0(void *environment, int64_t arg0, int64_t arg1);
Outcome8 native1(void *environment, int64_t arg0, Lens_Vector_String arg1);
String *vector_at_Vector_String(Vector_String value, int64_t index);
Outcome5 native2(void *environment, int64_t arg0, int64_t arg1);
Outcome7 native3(void *environment, String arg0);
_Bool equals_String(String left, String right);
Union_Empty_NotADigit_String convert_error0(Union_Empty from);
List_Char char_list_List_Char(String value);
Union_Empty_NotADigit_String convert_error1(Union_NotADigit_String from);
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error2(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error3(Union_IoError_Tuple_String_String_String from);
void vector_drop_Vector_String(Vector_String value);
Unit restore0(void *opaque, Vector_String replacement);
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error4(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error5(Union_Empty_NotADigit_String from);
Vector_String vector_push_Vector_String(Vector_String value, String item);
Callable_int64_t_to_int64_t_b14e13d862 share_Callable_int64_t_to_int64_t_b14e13d862(Callable_int64_t_to_int64_t_b14e13d862 value);
Callable_int64_t_to_int64_t_d9c99a8efb share_Callable_int64_t_to_int64_t_d9c99a8efb(Callable_int64_t_to_int64_t_d9c99a8efb value);
List_Char share_List_Char(List_Char value);
Unit drop_List_Char(List_Char value);
Union_DivisionByZero_Odd_Int convert_error6(Union_DivisionByZero from);
Union_DivisionByZero_Odd_Int convert_error7(Union_Odd_Int from);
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
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(void *environment, String text) {
    (void)environment;
    String text_2 = string_share(text);
    String v3 = string_new("", 0);
    bool v4 = equals_String(text_2, v3);
    int64_t v5 = 0;
    if (v4) {
        Union_Empty v6 = (Union_Empty){.tag=Union_Empty_Empty, .as.v0=(Unit){0}};
        Union_Empty v8 = v6;
        string_drop(text);
        return (Outcome1){.failed = true, .as.error = convert_error0(v8)};
    }
    else {
        String text_3 = string_share(text);
        List_Char v13 = char_list_List_Char(text_3);
        Outcome0 raised0 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(NULL, v13, 0);
        if (__builtin_expect(raised0.failed, 0)) {
            string_drop(text);
            return (Outcome1){.failed = true, .as.error = convert_error1(raised0.as.error)};
        }
        v5 = raised0.as.ok;
    }
    string_drop(text);
    return (Outcome1){.as.ok = v5};
}
String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(void *environment, String text) {
    (void)environment;
    Union_NotADigit_String v1 = (Union_NotADigit_String){0};
    String v0 = NULL;
     {
        String text_2 = string_share(text);
        Outcome0 raised2 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(NULL, text_2);
        if (__builtin_expect(raised2.failed, 0)) {
            v1 = raised2.as.error;
            goto catch1;
        }
        int64_t v5 = raised2.as.ok;
        string_builder v7 = {0};
        builder_bytes(&v7, "", 0);
        builder_int(&v7, v5);
        builder_bytes(&v7, "", 0);
        v0 = builder_finish(&v7);
        goto caught1;
    }
    catch1: ;
     {
        String v8 = NULL;
        switch (v1.tag) {
            case Union_NotADigit_String_NotADigit:
            {
                String c = string_share(v1.as.v0);
                string_builder v12 = {0};
                builder_bytes(&v12, "not a number: ", 14);
                builder_string(&v12, c);
                builder_bytes(&v12, "", 0);
                String v11 = builder_finish(&v12);
                string_drop(v1.as.v0);
                v8 = v11;
                break;
            }
        }
        v0 = v8;
    }
    caught1: ;
    string_drop(text);
    return v0;
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_numberOrZero(void *environment, String text) {
    (void)environment;
    Union_Empty_NotADigit_String v1 = (Union_Empty_NotADigit_String){0};
    int64_t v0 = 0;
     {
        String text_2 = string_share(text);
        Outcome1 raised4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(NULL, text_2);
        if (__builtin_expect(raised4.failed, 0)) {
            v1 = raised4.as.error;
            goto catch3;
        }
        v0 = raised4.as.ok;
        goto caught3;
    }
    catch3: ;
     {
        int64_t v6 = 0;
        switch (v1.tag) {
            case Union_Empty_NotADigit_String_Empty:
            {
                v6 = 0;
                break;
            }
            default:
            {
                Union_Empty_NotADigit_String v8 = v1;
                Union_NotADigit_String v9 = {0};
                switch (v8.tag) {
                    case Union_Empty_NotADigit_String_NotADigit:
                    {
                        String v10 = v8.as.v1;
                        v9 = (Union_NotADigit_String){.tag=Union_NotADigit_String_NotADigit, .as.v0=v10};
                        break;
                    }
                    default:
                    {
                        abort();
                        break;
                    }
                }
                Union_NotADigit_String v12 = v9;
                Union_NotADigit_String v14 = v12;
                string_drop(text);
                return (Outcome0){.failed = true, .as.error = v14};
                break;
            }
        }
        v0 = v6;
    }
    caught3: ;
    string_drop(text);
    return (Outcome0){.as.ok = v0};
}
int64_t closure(void *environment, int64_t n) {
    (void)environment;
    return int_mul(n, 3);
}
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(void *environment, String text) {
    (void)environment;
    Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String v1 = (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){0};
    String v0 = NULL;
     {
        String text_2 = string_share(text);
        Outcome4 raised6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(NULL, text_2);
        if (__builtin_expect(raised6.failed, 0)) {
            v1 = raised6.as.error;
            goto catch5;
        }
        v0 = raised6.as.ok;
        goto caught5;
    }
    catch5: ;
     {
        String v6 = NULL;
        switch (v1.tag) {
            case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty:
            {
                v6 = string_new("nothing to read", 15);
                break;
            }
            case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit:
            {
                String c = string_share(v1.as.v2);
                string_builder v11 = {0};
                builder_bytes(&v11, "stopped at '", 12);
                builder_string(&v11, c);
                builder_bytes(&v11, "'", 1);
                String v10 = builder_finish(&v11);
                string_drop(v1.as.v2);
                v6 = v10;
                break;
            }
            default:
            {
                Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String v12 = v1;
                Union_IndexOutOfBounds_Tuple_Int_Int v13 = {0};
                switch (v12.tag) {
                    case Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds:
                    {
                        Tuple_Int_Int v14 = v12.as.v1;
                        v13 = (Union_IndexOutOfBounds_Tuple_Int_Int){.tag=Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v0=v14};
                        break;
                    }
                    default:
                    {
                        abort();
                        break;
                    }
                }
                Union_IndexOutOfBounds_Tuple_Int_Int v16 = v13;
                Union_IndexOutOfBounds_Tuple_Int_Int v18 = v16;
                string_drop(text);
                return (Outcome3){.failed = true, .as.error = v18};
                break;
            }
        }
        v0 = v6;
    }
    caught5: ;
    string_drop(text);
    return (Outcome3){.as.ok = v0};
}
Lens_Vector_String _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(void *environment, Vector_String lines) {
    (void)environment;
    Restore0 *ctx = allocate_context(sizeof *ctx);
    ctx->focus = lines;
    Lens_Vector_String v22 = (Lens_Vector_String){.read=&ctx->focus};
    v22.restore = restore0;
    v22.context = ctx;
    return v22;
}
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(void *environment, String text, Lens_Vector_String out) {
    (void)environment;
    Lens_Vector_String v4 = (Lens_Vector_String){.read=out.read};
    Outcome8 raised10 = native1(NULL, 0, v4);
    if (__builtin_expect(raised10.failed, 0)) {
        string_drop(text);
        return (Outcome2){.failed = true, .as.error = convert_error4(raised10.as.error)};
    }
    Lens_String v3 = raised10.as.ok;
    String text_2 = string_share(text);
    string_builder v8 = {0};
    builder_bytes(&v8, "reading '", 9);
    builder_string(&v8, text_2);
    builder_bytes(&v8, "'", 1);
    String v7 = builder_finish(&v8);
    String v9 = *v3.read;
    if (v3.restore) {
        v3.restore(v3.context, v7);
    }
    else {
        *v3.read = v7;
    }
    string_drop(v9);
    String text_3 = string_share(text);
    Outcome1 raised11 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_number(NULL, text_3);
    if (__builtin_expect(raised11.failed, 0)) {
        string_drop(text);
        return (Outcome2){.failed = true, .as.error = convert_error5(raised11.as.error)};
    }
    int64_t n = raised11.as.ok;
    Lens_Vector_String v20 = (Lens_Vector_String){.read=out.read};
    Outcome8 raised12 = native1(NULL, 0, v20);
    if (__builtin_expect(raised12.failed, 0)) {
        string_drop(text);
        return (Outcome2){.failed = true, .as.error = convert_error4(raised12.as.error)};
    }
    Lens_String v19 = raised12.as.ok;
    string_builder v24 = {0};
    builder_bytes(&v24, "read ", 5);
    builder_int(&v24, n);
    builder_bytes(&v24, "", 0);
    String v23 = builder_finish(&v24);
    String v25 = *v19.read;
    if (v19.restore) {
        v19.restore(v19.context, v23);
    }
    else {
        *v19.read = v23;
    }
    string_drop(v25);
    Unit v28 = {0};
    string_drop(text);
    return (Outcome2){.as.ok = v28};
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(void *environment, uint32_t c) {
    (void)environment;
    int64_t v2 = 0;
    if (c == '0') {
        v2 = 0;
    }
    else if (c == '1') {
        v2 = 1;
    }
    else if (c == '2') {
        v2 = 2;
    }
    else if (c == '3') {
        v2 = 3;
    }
    else if (c == '4') {
        v2 = 4;
    }
    else if (c == '5') {
        v2 = 5;
    }
    else if (c == '6') {
        v2 = 6;
    }
    else if (c == '7') {
        v2 = 7;
    }
    else if (c == '8') {
        v2 = 8;
    }
    else if (c == '9') {
        v2 = 9;
    }
    else {
        string_builder v16 = {0};
        builder_bytes(&v16, "", 0);
        builder_char(&v16, c);
        builder_bytes(&v16, "", 0);
        String v15 = builder_finish(&v16);
        Union_NotADigit_String v17 = (Union_NotADigit_String){.tag=Union_NotADigit_String_NotADigit, .as.v0=v15};
        Union_NotADigit_String v19 = v17;
        return (Outcome0){.failed = true, .as.error = v19};
    }
    return (Outcome0){.as.ok = v2};
}
Outcome4 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_session(void *environment, String text) {
    (void)environment;
    Vector_String v3 = {0};
    String v4 = string_new("nothing yet", 11);
    Vector_String v5 = vector_push_Vector_String(v3, v4);
    Lens_Vector_String v6 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_log(NULL, v5);
    String text_2 = string_share(text);
    Lens_Vector_String v13 = (Lens_Vector_String){.read=v6.read};
    Outcome2 raised13 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_record(NULL, text_2, v13);
    if (__builtin_expect(raised13.failed, 0)) {
        Vector_String v14 = *v6.read;
        if (v6.restore) {
            v6.restore(v6.context, v14);
        }
        else {
        }
        string_drop(text);
        return (Outcome4){.failed = true, .as.error = raised13.as.error};
    }
    String v16 = string_new("done", 4);
    Vector_String v17 = *v6.read;
    if (v6.restore) {
        v6.restore(v6.context, v17);
    }
    else {
    }
    string_drop(text);
    return (Outcome4){.as.ok = v16};
}
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(void *environment, Callable_int64_t_to_int64_t_b14e13d862 f, int64_t x) {
    (void)environment;
    Callable_int64_t_to_int64_t_b14e13d862 f_2 = share_Callable_int64_t_to_int64_t_b14e13d862(f);
    Outcome6 raised14 = f_2.invoke0(f_2.environment, x);
    if (__builtin_expect(raised14.failed, 0)) {
        if (f.dispose) {
            f.dispose(f.environment);
        }
        return (Outcome6){.failed = true, .as.error = raised14.as.error};
    }
    int64_t first = raised14.as.ok;
    Callable_int64_t_to_int64_t_b14e13d862 f_3 = share_Callable_int64_t_to_int64_t_b14e13d862(f);
    Outcome6 raised15 = f_3.invoke0(f_3.environment, first);
    if (__builtin_expect(raised15.failed, 0)) {
        if (f.dispose) {
            f.dispose(f.environment);
        }
        return (Outcome6){.failed = true, .as.error = raised15.as.error};
    }
    int64_t v9 = raised15.as.ok;
    if (f.dispose) {
        f.dispose(f.environment);
    }
    return (Outcome6){.as.ok = v9};
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(void *environment, Callable_int64_t_to_int64_t_d9c99a8efb f, int64_t x) {
    (void)environment;
    Callable_int64_t_to_int64_t_d9c99a8efb f_2 = share_Callable_int64_t_to_int64_t_d9c99a8efb(f);
    int64_t first = f_2.invoke0(f_2.environment, x);
    Callable_int64_t_to_int64_t_d9c99a8efb f_3 = share_Callable_int64_t_to_int64_t_d9c99a8efb(f);
    int64_t v9 = f_3.invoke0(f_3.environment, first);
    if (f.dispose) {
        f.dispose(f.environment);
    }
    return v9;
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(void *environment, List_Char chars, int64_t total) {
    (void)environment;
    List_Char chars_2 = share_List_Char(chars);
    int64_t v2 = 0;
    switch (chars_2.tag) {
        case List_Char_nil:
        {
            v2 = int_mul(total, 1);
            break;
        }
        case List_Char_cons:
        {
            Tuple_Char_List_Char v8 = (unique_context(chars_2.as.v1) ? *chars_2.as.v1 : (Tuple_Char_List_Char){(*chars_2.as.v1).item0, share_List_Char((*chars_2.as.v1).item1)});
            release_context(chars_2.as.v1);
            List_Char rest = share_List_Char(v8.item1);
            uint32_t c = v8.item0;
            Outcome0 raised16 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digit(NULL, c);
            if (__builtin_expect(raised16.failed, 0)) {
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                drop_List_Char(rest);
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                drop_List_Char(v8.item1);
                drop_List_Char(chars);
                return (Outcome0){.failed = true, .as.error = raised16.as.error};
            }
            int64_t v21 = raised16.as.ok;
            Outcome0 raised17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_digits(NULL, rest, int_add(int_mul(total, 10), v21));
            if (__builtin_expect(raised17.failed, 0)) {
                drop_List_Char(v8.item1);
                drop_List_Char(chars);
                return (Outcome0){.failed = true, .as.error = raised17.as.error};
            }
            int64_t v23 = raised17.as.ok;
            drop_List_Char(v8.item1);
            v2 = v23;
            break;
        }
    }
    drop_List_Char(chars);
    return (Outcome0){.as.ok = v2};
}
Outcome6 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve(void *environment, int64_t n) {
    (void)environment;
    Outcome5 raised18 = native2(NULL, n, 2);
    if (__builtin_expect(raised18.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome6){.failed = true, .as.error = convert_error6(raised18.as.error)};
    }
    int64_t v5 = raised18.as.ok;
    int64_t v8 = 0;
    if (v5 != 0) {
        Union_Odd_Int v14 = (Union_Odd_Int){.tag=Union_Odd_Int_Odd, .as.v0=int_mul(n, 1)};
        Union_Odd_Int v16 = v14;
        return (Outcome6){.failed = true, .as.error = convert_error7(v16)};
    }
    else {
        Outcome5 raised19 = native0(NULL, n, 2);
        if (__builtin_expect(raised19.failed, 0)) {
            return (Outcome6){.failed = true, .as.error = convert_error6(raised19.as.error)};
        }
        v8 = raised19.as.ok;
    }
    return (Outcome6){.as.ok = v8};
}
Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 entry(void *environment) {
    (void)environment;
    Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String v1 = (Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){0};
    Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 v0 = {0};
     {
        String v4 = string_new("42", 2);
        String v5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(NULL, v4);
        Outcome7 raised21 = native3(NULL, v5);
        if (__builtin_expect(raised21.failed, 0)) {
            v1 = convert_error8(raised21.as.error);
            goto catch20;
        }
        String v10 = string_new("", 0);
        String v11 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(NULL, v10);
        Outcome7 raised22 = native3(NULL, v11);
        if (__builtin_expect(raised22.failed, 0)) {
            v1 = convert_error8(raised22.as.error);
            goto catch20;
        }
        String v16 = string_new("4x2", 3);
        String v17 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_describe(NULL, v16);
        Outcome7 raised23 = native3(NULL, v17);
        if (__builtin_expect(raised23.failed, 0)) {
            v1 = convert_error8(raised23.as.error);
            goto catch20;
        }
        String v22 = string_new("7", 1);
        Outcome3 raised24 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(NULL, v22);
        if (__builtin_expect(raised24.failed, 0)) {
            if (((Callable_Value_196fc0868a){0}).dispose) {
                ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
            }
            v1 = convert_error9(raised24.as.error);
            goto catch20;
        }
        String v23 = raised24.as.ok;
        Outcome7 raised25 = native3(NULL, v23);
        if (__builtin_expect(raised25.failed, 0)) {
            v1 = convert_error8(raised25.as.error);
            goto catch20;
        }
        String v28 = string_new("seven", 5);
        Outcome3 raised26 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_attempt(NULL, v28);
        if (__builtin_expect(raised26.failed, 0)) {
            if (((Callable_Value_196fc0868a){0}).dispose) {
                ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
            }
            v1 = convert_error9(raised26.as.error);
            goto catch20;
        }
        String v29 = raised26.as.ok;
        Outcome7 raised27 = native3(NULL, v29);
        if (__builtin_expect(raised27.failed, 0)) {
            v1 = convert_error8(raised27.as.error);
            goto catch20;
        }
        Callable_int64_t_to_int64_t_d9c99a8efb v34 = (Callable_int64_t_to_int64_t_d9c99a8efb){.environment=NULL, .invoke0=closure};
        int64_t v36 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function_2(NULL, v34, 2);
        string_builder v38 = {0};
        builder_bytes(&v38, "", 0);
        builder_int(&v38, v36);
        builder_bytes(&v38, "", 0);
        String v37 = builder_finish(&v38);
        Outcome7 raised28 = native3(NULL, v37);
        if (__builtin_expect(raised28.failed, 0)) {
            v1 = convert_error8(raised28.as.error);
            goto catch20;
        }
        Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int v42 = (Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int){0};
        Unit v41 = {0};
         {
            Callable_int64_t_to_int64_t_b14e13d862 v45 = (Callable_int64_t_to_int64_t_b14e13d862){.environment=NULL, .invoke0=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve};
            Outcome6 raised30 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(NULL, v45, 12);
            if (__builtin_expect(raised30.failed, 0)) {
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                v42 = convert_error10(raised30.as.error);
                goto catch29;
            }
            int64_t v47 = raised30.as.ok;
            string_builder v49 = {0};
            builder_bytes(&v49, "", 0);
            builder_int(&v49, v47);
            builder_bytes(&v49, "", 0);
            String v48 = builder_finish(&v49);
            Outcome7 raised31 = native3(NULL, v48);
            if (__builtin_expect(raised31.failed, 0)) {
                v42 = convert_error11(raised31.as.error);
                goto catch29;
            }
            Callable_int64_t_to_int64_t_b14e13d862 v54 = (Callable_int64_t_to_int64_t_b14e13d862){.environment=NULL, .invoke0=_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_halve};
            Outcome6 raised32 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Ferrors_u25_2Elm_u40_twice_function(NULL, v54, 6);
            if (__builtin_expect(raised32.failed, 0)) {
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                v42 = convert_error10(raised32.as.error);
                goto catch29;
            }
            int64_t v56 = raised32.as.ok;
            string_builder v58 = {0};
            builder_bytes(&v58, "", 0);
            builder_int(&v58, v56);
            builder_bytes(&v58, "", 0);
            String v57 = builder_finish(&v58);
            Outcome7 raised33 = native3(NULL, v57);
            if (__builtin_expect(raised33.failed, 0)) {
                v42 = convert_error11(raised33.as.error);
                goto catch29;
            }
            v41 = raised33.as.ok;
            goto caught29;
        }
        catch29: ;
         {
            Unit v60 = {0};
            switch (v42.tag) {
                case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_Odd:
                {
                    int64_t n = v42.as.v2;
                    string_builder v65 = {0};
                    builder_bytes(&v65, "", 0);
                    builder_int(&v65, n);
                    builder_bytes(&v65, " is odd", 7);
                    String v64 = builder_finish(&v65);
                    Outcome7 raised34 = native3(NULL, v64);
                    if (__builtin_expect(raised34.failed, 0)) {
                        v1 = convert_error8(raised34.as.error);
                        goto catch20;
                    }
                    v60 = raised34.as.ok;
                    break;
                }
                default:
                {
                    Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int v67 = v42;
                    Union_DivisionByZero_IoError_Tuple_String_String_String v68 = {0};
                    switch (v67.tag) {
                        case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_DivisionByZero:
                        {
                            v68 = (Union_DivisionByZero_IoError_Tuple_String_String_String){.tag=Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero, .as.v0=(Unit){0}};
                            break;
                        }
                        case Union_DivisionByZero_IoError_Odd_Tuple_String_String_String_Int_IoError:
                        {
                            Tuple_String_String_String v70 = v67.as.v1;
                            v68 = (Union_DivisionByZero_IoError_Tuple_String_String_String){.tag=Union_DivisionByZero_IoError_Tuple_String_String_String_IoError, .as.v1=v70};
                            break;
                        }
                        default:
                        {
                            abort();
                            break;
                        }
                    }
                    Union_DivisionByZero_IoError_Tuple_String_String_String v72 = v68;
                    Union_DivisionByZero_IoError_Tuple_String_String_String v74 = v72;
                    v1 = convert_error12(v74);
                    goto catch20;
                    break;
                }
            }
            v41 = v60;
        }
        caught29: ;
        Unit v40 = v41;
        v0 = (Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0){.tag=Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Completed, .as.v0=v40};
        goto caught20;
    }
    catch20: ;
     {
        Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 v76 = {0};
        Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String error = share_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(v1);
        Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0 v79 = (Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0){.tag=Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IoEr_7fc60c86f0_Failed, .as.v1=error};
        drop_Union_DivisionByZero_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String(v1);
        v76 = v79;
        v0 = v76;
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
    return (Outcome5){.as.ok = int_div(arg0, arg1)};
}
String *vector_at_Vector_String(Vector_String value, int64_t index) {
    if (index < 0 || (uint64_t)index >= value.length) {
        abort();
    }
    return &value.elements[(size_t)index];
}
Outcome8 native1(void *environment, int64_t arg0, Lens_Vector_String arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg0 < 0 || arg0 >= (int64_t)(*arg1.read).length) {
        return (Outcome8){.failed=true, .as.error=(Union_IndexOutOfBounds_Tuple_Int_Int){.tag=Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v0=(Tuple_Int_Int){.item0=arg0, .item1=(int64_t)(*arg1.read).length}}};
    }
    String *at = vector_at_Vector_String(*arg1.read, arg0);
    return (Outcome8){.as.ok = (Lens_String){.read=at}};
}
Outcome5 native2(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg1 == 0) {
        return (Outcome5){.failed=true, .as.error=(Union_DivisionByZero){.tag=Union_DivisionByZero_DivisionByZero, .as.v0=(Unit){0}}};
    }
    return (Outcome5){.as.ok = int_rem(arg0, arg1)};
}
Outcome7 native3(void *environment, String arg0) {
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
_Bool equals_String(String left, String right) {
    (void)left;
    (void)right;
    _Bool same = string_same(left, right);
    string_drop(left);
    string_drop(right);
    return same;
}
Union_Empty_NotADigit_String convert_error0(Union_Empty from) {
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
Union_Empty_NotADigit_String convert_error1(Union_NotADigit_String from) {
    if (from.tag == Union_NotADigit_String_NotADigit) {
        return (Union_Empty_NotADigit_String){.tag = Union_Empty_NotADigit_String_NotADigit, .as.v1 = from.as.v0};
    }
    abort();
}
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error2(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag = Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds, .as.v0 = from.as.v0};
    }
    abort();
}
Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String convert_error3(Union_IoError_Tuple_String_String_String from) {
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
    Vector_String v17 = (Vector_String){0};
    Vector_String v21 = (Vector_String){0};
     {
        int64_t v6 = 0;
        Backing_Vector_String *back1 = allocate_context(sizeof *back1);
        back1->read0 = open;
        Lens_Vector_String v8 = (Lens_Vector_String){.read=&back1->read0};
        Outcome8 raised8 = native1(NULL, v6, v8);
        if (__builtin_expect(raised8.failed, 0)) {
            Vector_String v9 = *v8.read;
            release_context(back1);
            if (((Callable_Value_196fc0868a){0}).dispose) {
                ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
            }
            v2 = convert_error2(raised8.as.error);
            v17 = v9;
            goto catch7;
        }
        Lens_String v7 = raised8.as.ok;
        String v11 = string_dup(*v7.read);
        String v12 = *v7.read;
        if (v7.restore) {
            v7.restore(v7.context, v12);
        }
        else {
        }
        Vector_String v13 = *v8.read;
        release_context(back1);
        string_builder v15 = {0};
        builder_bytes(&v15, "closing the log, ", 17);
        builder_string(&v15, v11);
        builder_bytes(&v15, "", 0);
        String v14 = builder_finish(&v15);
        Outcome7 raised9 = native3(NULL, v14);
        if (__builtin_expect(raised9.failed, 0)) {
            v2 = convert_error3(raised9.as.error);
            v17 = v13;
            goto catch7;
        }
        Unit v16 = raised9.as.ok;
        v1 = v16;
        v21 = v13;
        goto caught7;
    }
    catch7: ;
     {
        Unit v18 = (Unit){0};
        switch (v2.tag) {
            case Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError:
            {
                string_drop(v2.as.v1.item0);
                string_drop(v2.as.v1.item1);
                string_drop(v2.as.v1.item2);
                Unit v19 = (Unit){0};
                v18 = v19;
                break;
            }
            case Union_IndexOutOfBounds_IoError_Tuple_Int_Int_Tuple_String_String_String_IndexOutOfBounds:
            {
                Unit v20 = (Unit){0};
                v18 = v20;
                break;
            }
        }
        v1 = v18;
        v21 = v17;
    }
    caught7: ;
    vector_drop_Vector_String(v21);
    release_context(ctx);
    return (Unit){0};
}
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error4(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){.tag = Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_IndexOutOfBounds, .as.v1 = from.as.v0};
    }
    abort();
}
Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String convert_error5(Union_Empty_NotADigit_String from) {
    if (from.tag == Union_Empty_NotADigit_String_Empty) {
        return (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){.tag = Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_Empty, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_Empty_NotADigit_String_NotADigit) {
        return (Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String){.tag = Union_Empty_IndexOutOfBounds_NotADigit_Tuple_Int_Int_String_NotADigit, .as.v2 = from.as.v1};
    }
    abort();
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
Callable_int64_t_to_int64_t_b14e13d862 share_Callable_int64_t_to_int64_t_b14e13d862(Callable_int64_t_to_int64_t_b14e13d862 value) {
    if (value.environment) {
        retain_context(value.environment);
    }
    return value;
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
