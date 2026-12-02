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
typedef struct Lens_Vector_Int Lens_Vector_Int;
typedef struct Tuple_Int_Int Tuple_Int_Int;
typedef struct Union_IndexOutOfBounds_Tuple_Int_Int Union_IndexOutOfBounds_Tuple_Int_Int;
typedef struct Unit Unit;
typedef struct Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float;
typedef struct Union_DivisionByZero_IntConversion_Float Union_DivisionByZero_IntConversion_Float;
typedef laminar_string *String;
typedef struct Tuple_String_String_String Tuple_String_String_String;
typedef struct Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445;
typedef struct Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int;
typedef struct Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de;
typedef struct Union_DivisionByZero Union_DivisionByZero;
typedef struct Union_InvalidArrayLength_ResourceLimit_Int_String Union_InvalidArrayLength_ResourceLimit_Int_String;
typedef struct Lens_int64_t Lens_int64_t;
typedef struct Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String;
typedef struct Union_IntConversion_Float Union_IntConversion_Float;
typedef struct Union_IoError_Tuple_String_String_String Union_IoError_Tuple_String_String_String;
typedef struct Tuple_Int_Int_Int Tuple_Int_Int_Int;
typedef struct Vector_Int Vector_Int;
typedef struct Outcome0 Outcome0;
typedef struct Outcome1 Outcome1;
typedef struct Outcome2 Outcome2;
typedef struct Outcome3 Outcome3;
typedef struct Outcome4 Outcome4;
typedef struct Outcome5 Outcome5;
typedef struct Outcome6 Outcome6;
typedef struct Outcome7 Outcome7;
typedef struct Outcome8 Outcome8;
typedef struct Outcome9 Outcome9;
typedef struct Outcome10 Outcome10;
typedef struct Outcome11 Outcome11;
typedef Unit (*Func_Vector_Int_to_Unit_5ec06d9cd1)(void *, Vector_Int);
typedef Unit (*Func_int64_t_to_Unit_637f1cdb92)(void *, int64_t);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Lens_Vector_Int { Vector_Int *read; Func_Vector_Int_to_Unit_5ec06d9cd1 restore; void *context; };
struct Tuple_Int_Int { int64_t item0; int64_t item1; };
enum { Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds = 0 };
struct Union_IndexOutOfBounds_Tuple_Int_Int { uint32_t tag; union { Tuple_Int_Int v0; } as; };
struct Unit { unsigned char inhabitant; };
enum { Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero = 0, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IndexOutOfBounds = 1, Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IntConversion = 2 };
struct Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float { uint32_t tag; union { Unit v0; Tuple_Int_Int v1; double v2; } as; };
enum { Union_DivisionByZero_IntConversion_Float_DivisionByZero = 0, Union_DivisionByZero_IntConversion_Float_IntConversion = 1 };
struct Union_DivisionByZero_IntConversion_Float { uint32_t tag; union { Unit v0; double v1; } as; };
struct Tuple_String_String_String { String item0; String item1; String item2; };
enum { Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_DivisionByZero = 0, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IndexOutOfBounds = 1, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IntConversion = 2, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_InvalidArrayLength = 3, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_InvalidByte = 4, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IoError = 5, Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_ResourceLimit = 6 };
struct Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 { uint32_t tag; union { Unit v0; Tuple_Int_Int v1; double v2; int64_t v3; Tuple_Int_Int v4; Tuple_String_String_String v5; String v6; } as; };
enum { Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_DivisionByZero = 0, Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds = 1 };
struct Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int { uint32_t tag; union { Unit v0; Tuple_Int_Int v1; } as; };
enum { Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Completed = 0, Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Failed = 1 };
struct Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de { uint32_t tag; union { Unit v0; Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 v1; } as; };
enum { Union_DivisionByZero_DivisionByZero = 0 };
struct Union_DivisionByZero { uint32_t tag; union { Unit v0; } as; };
enum { Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength = 0, Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit = 1 };
struct Union_InvalidArrayLength_ResourceLimit_Int_String { uint32_t tag; union { int64_t v0; String v1; } as; };
struct Lens_int64_t { int64_t *read; Func_int64_t_to_Unit_637f1cdb92 restore; void *context; };
enum { Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_InvalidByte = 0, Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError = 1 };
struct Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String { uint32_t tag; union { Tuple_Int_Int v0; Tuple_String_String_String v1; } as; };
enum { Union_IntConversion_Float_IntConversion = 0 };
struct Union_IntConversion_Float { uint32_t tag; union { double v0; } as; };
enum { Union_IoError_Tuple_String_String_String_IoError = 0 };
struct Union_IoError_Tuple_String_String_String { uint32_t tag; union { Tuple_String_String_String v0; } as; };
struct Tuple_Int_Int_Int { int64_t item0; int64_t item1; int64_t item2; };
struct Vector_Int { int64_t *elements; size_t length; size_t capacity; };
struct Outcome0 { bool failed; union { Unit ok; Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float error; } as; };
struct Outcome1 { bool failed; union { Unit ok; Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int error; } as; };
struct Outcome2 { bool failed; union { int64_t ok; Union_IntConversion_Float error; } as; };
struct Outcome3 { bool failed; union { int64_t ok; Union_DivisionByZero error; } as; };
struct Outcome4 { bool failed; union { double ok; Union_DivisionByZero error; } as; };
struct Outcome5 { bool failed; union { int64_t ok; Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float error; } as; };
struct Outcome6 { bool failed; union { Lens_int64_t ok; Union_IndexOutOfBounds_Tuple_Int_Int error; } as; };
struct Outcome7 { bool failed; union { Tuple_Int_Int_Int ok; Union_DivisionByZero_IntConversion_Float error; } as; };
struct Outcome8 { bool failed; union { Unit ok; Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 error; } as; };
struct Outcome9 { bool failed; union { Unit ok; Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String error; } as; };
struct Outcome10 { bool failed; union { Unit ok; Union_IoError_Tuple_String_String_String error; } as; };
struct Outcome11 { bool failed; union { Vector_Int ok; Union_InvalidArrayLength_ResourceLimit_Int_String error; } as; };
typedef struct { Vector_Int read0; } Backing_Vector_Int;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
void retain_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
laminar_string *string_share(laminar_string *s);
void builder_bytes(string_builder *b, const char *bytes, size_t length);
void builder_int(string_builder *b, int64_t x);
laminar_string *builder_finish(string_builder *b);
void print_string(laminar_string *s);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes(void *environment);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(void *environment);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes(void *environment);
Outcome7 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_shade(void *environment, int64_t n);
Outcome8 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_render(void *environment);
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(void *environment, int64_t at, int64_t n, int64_t count, Lens_Vector_Int bytes);
Outcome5 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paint(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes(void *environment);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(void *environment);
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_header(void *environment, Lens_Vector_Int bytes);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_escape(void *environment, double cr, double ci, double zr, double zi, int64_t n);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRows(void *environment, int64_t y, Lens_Vector_Int bytes);
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit(void *environment);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRow(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes);
Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de entry(void *environment);
Outcome3 native0(void *environment, int64_t arg0, int64_t arg1);
Outcome4 native1(void *environment, double arg0, double arg1);
Outcome3 native2(void *environment, int64_t arg0, int64_t arg1);
Outcome11 native3(void *environment, int64_t arg0, int64_t arg1);
Vector_Int vector_array_Vector_Int(int64_t length, int64_t init);
Outcome6 native4(void *environment, int64_t arg0, Lens_Vector_Int arg1);
int64_t *vector_at_Vector_Int(Vector_Int value, int64_t index);
Outcome9 native5(void *environment, String arg0, Vector_Int arg1);
void vector_drop_Vector_Int(Vector_Int value);
Outcome2 native6(void *environment, double arg0);
Outcome10 native7(void *environment, String arg0);
Union_DivisionByZero_IntConversion_Float convert_error0(Union_DivisionByZero from);
Union_DivisionByZero_IntConversion_Float convert_error1(Union_IntConversion_Float from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error2(Union_DivisionByZero from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error3(Union_InvalidArrayLength_ResourceLimit_Int_String from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error4(Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error5(Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error6(Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error7(Union_IoError_Tuple_String_String_String from);
Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int convert_error8(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int convert_error9(Union_DivisionByZero from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float convert_error10(Union_DivisionByZero from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float convert_error11(Union_DivisionByZero_IntConversion_Float from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float convert_error12(Union_IndexOutOfBounds_Tuple_Int_Int from);
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 share_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 value);
Unit drop_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 value);
void print_number(double x);
int64_t int_add(int64_t a, int64_t b);
int64_t int_sub(int64_t a, int64_t b);
int64_t int_mul(int64_t a, int64_t b);
int64_t int_div(int64_t a, int64_t b);
int64_t int_rem(int64_t a, int64_t b);
int64_t int_of_float(double value);
int64_t float_round(double value);
void print_int(int64_t value);
void print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de value);
void print_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 value);
Unit drop_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de value);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes(void *environment) {
    (void)environment;
    Outcome3 raised0 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes(NULL);
    if (__builtin_expect(raised0.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome3){.failed = true, .as.error = raised0.as.error};
    }
    int64_t v2 = raised0.as.ok;
    int64_t v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(NULL);
    return (Outcome3){.as.ok = int_mul(v2, v4)};
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(void *environment) {
    (void)environment;
    return 2020;
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes(void *environment) {
    (void)environment;
    return 54;
}
Outcome7 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_shade(void *environment, int64_t n) {
    (void)environment;
    int64_t v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit(NULL);
    Tuple_Int_Int_Int v6 = {0};
    if (n >= v4) {
        v6 = (Tuple_Int_Int_Int){0, 0, 0};
    }
    else {
        int64_t v18 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit(NULL);
        Outcome4 raised1 = native1(NULL, (double)(n), (double)(v18));
        if (__builtin_expect(raised1.failed, 0)) {
            return (Outcome7){.failed = true, .as.error = convert_error0(raised1.as.error)};
        }
        double t = raised1.as.ok;
        double u = 1 - t;
        Outcome2 raised2 = native6(NULL, 8.5 * u * u * u * t * 255);
        if (__builtin_expect(raised2.failed, 0)) {
            return (Outcome7){.failed = true, .as.error = convert_error1(raised2.as.error)};
        }
        int64_t v47 = raised2.as.ok;
        Outcome2 raised3 = native6(NULL, 15 * u * u * t * t * 255);
        if (__builtin_expect(raised3.failed, 0)) {
            return (Outcome7){.failed = true, .as.error = convert_error1(raised3.as.error)};
        }
        int64_t v69 = raised3.as.ok;
        Outcome2 raised4 = native6(NULL, 9 * u * t * t * t * 255);
        if (__builtin_expect(raised4.failed, 0)) {
            return (Outcome7){.failed = true, .as.error = convert_error1(raised4.as.error)};
        }
        int64_t v91 = raised4.as.ok;
        v6 = (Tuple_Int_Int_Int){v47, v69, v91};
    }
    return (Outcome7){.as.ok = v6};
}
Outcome8 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_render(void *environment) {
    (void)environment;
    int64_t v3 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes(NULL);
    Outcome3 raised5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes(NULL);
    if (__builtin_expect(raised5.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome8){.failed = true, .as.error = convert_error2(raised5.as.error)};
    }
    int64_t v5 = raised5.as.ok;
    Outcome11 raised6 = native3(NULL, int_add(v3, v5), 0);
    if (__builtin_expect(raised6.failed, 0)) {
        return (Outcome8){.failed = true, .as.error = convert_error3(raised6.as.error)};
    }
    Vector_Int bytes = raised6.as.ok;
    Backing_Vector_Int back0 = {0};
    back0.read0 = bytes;
    Lens_Vector_Int v12 = (Lens_Vector_Int){.read=&back0.read0};
    Outcome1 raised7 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_header(NULL, v12);
    if (__builtin_expect(raised7.failed, 0)) {
        vector_drop_Vector_Int(back0.read0);
        return (Outcome8){.failed = true, .as.error = convert_error4(raised7.as.error)};
    }
    Lens_Vector_Int v18 = (Lens_Vector_Int){.read=&back0.read0};
    Outcome0 raised8 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRows(NULL, 0, v18);
    if (__builtin_expect(raised8.failed, 0)) {
        vector_drop_Vector_Int(back0.read0);
        return (Outcome8){.failed = true, .as.error = convert_error5(raised8.as.error)};
    }
    String v21 = string_new("mandelbrot.bmp", 14);
    Vector_Int bytes_2 = back0.read0;
    Outcome9 raised9 = native5(NULL, v21, bytes_2);
    if (__builtin_expect(raised9.failed, 0)) {
        return (Outcome8){.failed = true, .as.error = convert_error6(raised9.as.error)};
    }
    int64_t v26 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(NULL);
    int64_t v28 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(NULL);
    string_builder v30 = {0};
    builder_bytes(&v30, "wrote mandelbrot.bmp, ", 22);
    builder_int(&v30, v26);
    builder_bytes(&v30, " x ", 3);
    builder_int(&v30, v28);
    builder_bytes(&v30, "", 0);
    String v29 = builder_finish(&v30);
    Outcome10 raised10 = native7(NULL, v29);
    if (__builtin_expect(raised10.failed, 0)) {
        return (Outcome8){.failed = true, .as.error = convert_error7(raised10.as.error)};
    }
    Unit v31 = raised10.as.ok;
    return (Outcome8){.as.ok = v31};
}
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(void *environment, int64_t at, int64_t n, int64_t count, Lens_Vector_Int bytes) {
    for (;;) {
        (void)environment;
        Unit v5 = {0};
        if (count == 0) {
            v5 = (Unit){0};
        }
        else {
            Lens_Vector_Int v12 = (Lens_Vector_Int){.read=bytes.read};
            Outcome6 raised11 = native4(NULL, at, v12);
            if (__builtin_expect(raised11.failed, 0)) {
                return (Outcome1){.failed = true, .as.error = convert_error8(raised11.as.error)};
            }
            Lens_int64_t v11 = raised11.as.ok;
            Outcome3 raised12 = native0(NULL, n, 256);
            if (__builtin_expect(raised12.failed, 0)) {
                int64_t v18 = *v11.read;
                if (v11.restore) {
                    v11.restore(v11.context, v18);
                }
                else {
                }
                return (Outcome1){.failed = true, .as.error = convert_error9(raised12.as.error)};
            }
            int64_t v17 = raised12.as.ok;
            if (v11.restore) {
                v11.restore(v11.context, v17);
            }
            else {
                *v11.read = v17;
            }
            Outcome3 raised13 = native0(NULL, n, 256);
            if (__builtin_expect(raised13.failed, 0)) {
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                return (Outcome1){.failed = true, .as.error = convert_error9(raised13.as.error)};
            }
            int64_t v37 = raised13.as.ok;
            Outcome3 raised14 = native2(NULL, int_sub(n, v37), 256);
            if (__builtin_expect(raised14.failed, 0)) {
                if (((Callable_Value_196fc0868a){0}).dispose) {
                    ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
                }
                return (Outcome1){.failed = true, .as.error = convert_error9(raised14.as.error)};
            }
            int64_t v40 = raised14.as.ok;
            int64_t next_at = int_add(at, 1);
            int64_t next_n = v40;
            int64_t next_count = int_sub(count, 1);
            at = next_at;
            n = next_n;
            count = next_count;
            continue;
        }
        return (Outcome1){.as.ok = v5};
    }
}
Outcome5 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paint(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes) {
    (void)environment;
    int64_t v10 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(NULL);
    Outcome4 raised16 = native1(NULL, 3, (double)(v10));
    if (__builtin_expect(raised16.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome5){.failed = true, .as.error = convert_error10(raised16.as.error)};
    }
    double v12 = raised16.as.ok;
    int64_t v27 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(NULL);
    Outcome4 raised17 = native1(NULL, 2.4, (double)(v27));
    if (__builtin_expect(raised17.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome5){.failed = true, .as.error = convert_error10(raised17.as.error)};
    }
    double v29 = raised17.as.ok;
    int64_t v41 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_escape(NULL, ((double)(x)) * v12 - 2.1, 1.2 - ((double)(y)) * v29, 0, 0, 0);
    Outcome7 raised18 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_shade(NULL, v41);
    if (__builtin_expect(raised18.failed, 0)) {
        return (Outcome5){.failed = true, .as.error = convert_error11(raised18.as.error)};
    }
    Tuple_Int_Int_Int v42 = raised18.as.ok;
    int64_t v47 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes(NULL);
    int64_t v52 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(NULL);
    Outcome3 raised19 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes(NULL);
    if (__builtin_expect(raised19.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome5){.failed = true, .as.error = convert_error10(raised19.as.error)};
    }
    int64_t v59 = raised19.as.ok;
    int64_t at = int_add(int_add(v47, int_mul(int_sub(int_sub(v52, 1), y), v59)), int_mul(x, 3));
    Lens_Vector_Int v73 = (Lens_Vector_Int){.read=bytes.read};
    Outcome6 raised20 = native4(NULL, at, v73);
    if (__builtin_expect(raised20.failed, 0)) {
        return (Outcome5){.failed = true, .as.error = convert_error12(raised20.as.error)};
    }
    Lens_int64_t v72 = raised20.as.ok;
    int64_t blue = v42.item0;
    if (v72.restore) {
        v72.restore(v72.context, blue);
    }
    else {
        *v72.read = blue;
    }
    Lens_Vector_Int v87 = (Lens_Vector_Int){.read=bytes.read};
    Outcome6 raised21 = native4(NULL, int_add(at, 1), v87);
    if (__builtin_expect(raised21.failed, 0)) {
        return (Outcome5){.failed = true, .as.error = convert_error12(raised21.as.error)};
    }
    Lens_int64_t v86 = raised21.as.ok;
    int64_t green = v42.item1;
    if (v86.restore) {
        v86.restore(v86.context, green);
    }
    else {
        *v86.read = green;
    }
    Lens_Vector_Int v101 = (Lens_Vector_Int){.read=bytes.read};
    Outcome6 raised22 = native4(NULL, int_add(at, 2), v101);
    if (__builtin_expect(raised22.failed, 0)) {
        return (Outcome5){.failed = true, .as.error = convert_error12(raised22.as.error)};
    }
    Lens_int64_t v100 = raised22.as.ok;
    int64_t red = v42.item2;
    int64_t v104 = *v100.read;
    if (v100.restore) {
        v100.restore(v100.context, red);
    }
    else {
        *v100.read = red;
    }
    return (Outcome5){.as.ok = v104};
}
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_rowBytes(void *environment) {
    (void)environment;
    int64_t v3 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(NULL);
    int64_t v12 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(NULL);
    Outcome3 raised23 = native0(NULL, int_mul(v12, 3), 4);
    if (__builtin_expect(raised23.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome3){.failed = true, .as.error = raised23.as.error};
    }
    int64_t v16 = raised23.as.ok;
    Outcome3 raised24 = native0(NULL, int_sub(4, v16), 4);
    if (__builtin_expect(raised24.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome3){.failed = true, .as.error = raised24.as.error};
    }
    int64_t v19 = raised24.as.ok;
    return (Outcome3){.as.ok = int_add(int_mul(v3, 3), v19)};
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(void *environment) {
    (void)environment;
    return 2050;
}
Outcome1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_header(void *environment, Lens_Vector_Int bytes) {
    (void)environment;
    Lens_Vector_Int v4 = (Lens_Vector_Int){.read=bytes.read};
    Outcome6 raised25 = native4(NULL, 0, v4);
    if (__builtin_expect(raised25.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = convert_error8(raised25.as.error)};
    }
    Lens_int64_t v3 = raised25.as.ok;
    int64_t v5 = 66;
    if (v3.restore) {
        v3.restore(v3.context, v5);
    }
    else {
        *v3.read = v5;
    }
    Lens_Vector_Int v13 = (Lens_Vector_Int){.read=bytes.read};
    Outcome6 raised26 = native4(NULL, 1, v13);
    if (__builtin_expect(raised26.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = convert_error8(raised26.as.error)};
    }
    Lens_int64_t v12 = raised26.as.ok;
    int64_t v14 = 77;
    if (v12.restore) {
        v12.restore(v12.context, v14);
    }
    else {
        *v12.read = v14;
    }
    int64_t v23 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes(NULL);
    Outcome3 raised27 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes(NULL);
    if (__builtin_expect(raised27.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome1){.failed = true, .as.error = convert_error9(raised27.as.error)};
    }
    int64_t v25 = raised27.as.ok;
    Outcome1 raised28 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 2, int_add(v23, v25), 4, bytes);
    if (__builtin_expect(raised28.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised28.as.error};
    }
    int64_t v34 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_headerBytes(NULL);
    Outcome1 raised29 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 10, v34, 4, bytes);
    if (__builtin_expect(raised29.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised29.as.error};
    }
    Outcome1 raised30 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 14, 40, 4, bytes);
    if (__builtin_expect(raised30.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised30.as.error};
    }
    int64_t v49 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(NULL);
    Outcome1 raised31 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 18, v49, 4, bytes);
    if (__builtin_expect(raised31.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised31.as.error};
    }
    int64_t v57 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(NULL);
    Outcome1 raised32 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 22, v57, 4, bytes);
    if (__builtin_expect(raised32.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised32.as.error};
    }
    Outcome1 raised33 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 26, 1, 2, bytes);
    if (__builtin_expect(raised33.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised33.as.error};
    }
    Outcome1 raised34 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 28, 24, 2, bytes);
    if (__builtin_expect(raised34.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised34.as.error};
    }
    Outcome3 raised35 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_pixelBytes(NULL);
    if (__builtin_expect(raised35.failed, 0)) {
        if (((Callable_Value_196fc0868a){0}).dispose) {
            ((Callable_Value_196fc0868a){0}).dispose(((Callable_Value_196fc0868a){0}).environment);
        }
        return (Outcome1){.failed = true, .as.error = convert_error9(raised35.as.error)};
    }
    int64_t v79 = raised35.as.ok;
    Outcome1 raised36 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 34, v79, 4, bytes);
    if (__builtin_expect(raised36.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised36.as.error};
    }
    Outcome1 raised37 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 38, 2835, 4, bytes);
    if (__builtin_expect(raised37.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised37.as.error};
    }
    Outcome1 raised38 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_putLE(NULL, 42, 2835, 4, bytes);
    if (__builtin_expect(raised38.failed, 0)) {
        return (Outcome1){.failed = true, .as.error = raised38.as.error};
    }
    Unit v95 = raised38.as.ok;
    return (Outcome1){.as.ok = v95};
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_escape(void *environment, double cr, double ci, double zr, double zi, int64_t n) {
    for (;;) {
        (void)environment;
        int64_t v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit(NULL);
        bool v6 = false;
        if (n >= v4) {
            v6 = true;
        }
        else {
            v6 = zr * zr + zi * zi > 4;
        }
        int64_t v25 = 0;
        if (v6) {
            v25 = n;
        }
        else {
            double next_zr = zr * zr - zi * zi + cr;
            double next_zi = 2 * zr * zi + ci;
            int64_t next_n = int_add(n, 1);
            zr = next_zr;
            zi = next_zi;
            n = next_n;
            continue;
        }
        return v25;
    }
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRows(void *environment, int64_t y, Lens_Vector_Int bytes) {
    for (;;) {
        (void)environment;
        int64_t v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_height(NULL);
        Unit v6 = {0};
        if (y >= v4) {
            v6 = (Unit){0};
        }
        else {
            Outcome0 raised39 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRow(NULL, 0, y, bytes);
            if (__builtin_expect(raised39.failed, 0)) {
                return (Outcome0){.failed = true, .as.error = raised39.as.error};
            }
            y = int_add(y, 1);
            continue;
        }
        return (Outcome0){.as.ok = v6};
    }
}
int64_t _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_limit(void *environment) {
    (void)environment;
    return 60;
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paintRow(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes) {
    for (;;) {
        (void)environment;
        int64_t v4 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_width(NULL);
        Unit v6 = {0};
        if (x >= v4) {
            v6 = (Unit){0};
        }
        else {
            Outcome5 raised41 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_paint(NULL, x, y, bytes);
            if (__builtin_expect(raised41.failed, 0)) {
                return (Outcome0){.failed = true, .as.error = raised41.as.error};
            }
            x = int_add(x, 1);
            continue;
        }
        return (Outcome0){.as.ok = v6};
    }
}
Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de entry(void *environment) {
    (void)environment;
    Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 v1 = (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){0};
    Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de v0 = {0};
     {
        Outcome8 raised44 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fmandelbrot_u25_2Elm_u40_render(NULL);
        if (__builtin_expect(raised44.failed, 0)) {
            v1 = raised44.as.error;
            goto catch43;
        }
        Unit v3 = raised44.as.ok;
        v0 = (Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de){.tag=Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Completed, .as.v0=v3};
        goto caught43;
    }
    catch43: ;
     {
        Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de v5 = {0};
        Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 error = share_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(v1);
        Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de v8 = (Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de){.tag=Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Failed, .as.v1=error};
        drop_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(v1);
        v5 = v8;
        v0 = v5;
    }
    caught43: ;
    return v0;
}
Outcome3 native0(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg1 == 0) {
        return (Outcome3){.failed=true, .as.error=(Union_DivisionByZero){.tag=Union_DivisionByZero_DivisionByZero, .as.v0=(Unit){0}}};
    }
    return (Outcome3){.as.ok = int_rem(arg0, arg1)};
}
Outcome4 native1(void *environment, double arg0, double arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    return (Outcome4){.as.ok = (arg0 / arg1)};
}
Outcome3 native2(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg1 == 0) {
        return (Outcome3){.failed=true, .as.error=(Union_DivisionByZero){.tag=Union_DivisionByZero_DivisionByZero, .as.v0=(Unit){0}}};
    }
    return (Outcome3){.as.ok = int_div(arg0, arg1)};
}
Vector_Int vector_array_Vector_Int(int64_t length, int64_t init) {
    if (length < 0 || (uint64_t)length > SIZE_MAX / sizeof init) {
        abort();
    }
    Vector_Int value = {0};
    if (length == 0) {
        return value;
    }
    value.length = value.capacity = (size_t)length;
    value.elements = allocate_context(value.length * sizeof *value.elements);
    for (size_t i = 0; i + 1 < value.length; i++) {
        value.elements[i] = init;
    }
    value.elements[value.length - 1] = init;
    return value;
}
Outcome11 native3(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg0 < 0) {
        return (Outcome11){.failed=true, .as.error=(Union_InvalidArrayLength_ResourceLimit_Int_String){.tag=Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength, .as.v0=arg0}};
    }
    if ((uint64_t)arg0 > 2147483647 || (uint64_t)arg0 > (2147483647 - 2 * sizeof(size_t)) / sizeof arg1) {
        return (Outcome11){.failed=true, .as.error=(Union_InvalidArrayLength_ResourceLimit_Int_String){.tag=Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit, .as.v1=string_new("array exceeds the supported collection size", 43)}};
    }
    return (Outcome11){.as.ok = vector_array_Vector_Int(arg0, arg1)};
}
int64_t *vector_at_Vector_Int(Vector_Int value, int64_t index) {
    if (index < 0 || (uint64_t)index >= value.length) {
        abort();
    }
    return &value.elements[(size_t)index];
}
Outcome6 native4(void *environment, int64_t arg0, Lens_Vector_Int arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg0 < 0 || arg0 >= (int64_t)(*arg1.read).length) {
        return (Outcome6){.failed=true, .as.error=(Union_IndexOutOfBounds_Tuple_Int_Int){.tag=Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v0=(Tuple_Int_Int){.item0=arg0, .item1=(int64_t)(*arg1.read).length}}};
    }
    int64_t *at = vector_at_Vector_Int(*arg1.read, arg0);
    return (Outcome6){.as.ok = (Lens_int64_t){.read=at}};
}
void vector_drop_Vector_Int(Vector_Int value) {
    if (value.elements) {
        release_context(value.elements);
    }
}
Outcome9 native5(void *environment, String arg0, Vector_Int arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    for (size_t index = 0; index < arg1.length; index++) {
        int64_t invalid = arg1.elements[index];
        if (invalid < 0 || invalid >= 256) {
            string_drop(arg0);
            vector_drop_Vector_Int(arg1);
            return (Outcome9){.failed=true, .as.error=(Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag=Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_InvalidByte, .as.v0=(Tuple_Int_Int){.item0=(int64_t)index, .item1=invalid}}};
        }
    }
    char path[4096];
    if (arg0 && (arg0->length >= sizeof path || memchr(arg0->bytes, 0, arg0->length))) {
        vector_drop_Vector_Int(arg1);
        return (Outcome9){.failed=true, .as.error=(Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag=Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v1=(Tuple_String_String_String){.item0=string_new("Invalid or unsupported path", 27), .item1=string_new("writeFile", 9), .item2=arg0}}};
    }
    size_t pathLength = arg0 ? arg0->length : 0;
    if (pathLength) memcpy(path, arg0->bytes, pathLength);
    path[pathLength] = 0;
    Vector_Int bytes = arg1;
    unsigned char *packed = bytes.length ? allocate_context(bytes.length) : NULL;
    for (size_t index = 0; index < bytes.length; index++) {
        packed[index] = (unsigned char)bytes.elements[index];
    }
    FILE *file = fopen(path, "wb");
    if (!file) {
        int savedError = errno ? errno : EIO;
        if (packed) {
            release_context(packed);
        }
        vector_drop_Vector_Int(arg1);
        return (Outcome9){.failed=true, .as.error=(Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag=Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v1=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("writeFile", 9), .item2=arg0}}};
    }
    size_t written = bytes.length ? fwrite(packed, 1, bytes.length, file) : 0;
    int savedError = written != bytes.length ? (errno ? errno : EIO) : 0;
    if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;
    if (packed) {
        release_context(packed);
    }
    vector_drop_Vector_Int(arg1);
    if (savedError) {
        return (Outcome9){.failed=true, .as.error=(Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String){.tag=Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError, .as.v1=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("writeFile", 9), .item2=arg0}}};
    }
    string_drop(arg0);
    return (Outcome9){.as.ok = (Unit){0}};
}
Outcome2 native6(void *environment, double arg0) {
    (void)environment;
    (void)arg0;
    if (!(arg0 >= -9223372036854775808.0 && arg0 < 9223372036854775808.0)) {
        return (Outcome2){.failed=true, .as.error=(Union_IntConversion_Float){.tag=Union_IntConversion_Float_IntConversion, .as.v0=arg0}};
    }
    return (Outcome2){.as.ok = float_round(arg0)};
}
Outcome10 native7(void *environment, String arg0) {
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
        return (Outcome10){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("print", 5), .item2=string_new("stdout", 6)}}};
    }
    return (Outcome10){.as.ok = (Unit){0}};
}
Union_DivisionByZero_IntConversion_Float convert_error0(Union_DivisionByZero from) {
    if (from.tag == Union_DivisionByZero_DivisionByZero) {
        return (Union_DivisionByZero_IntConversion_Float){.tag = Union_DivisionByZero_IntConversion_Float_DivisionByZero, .as.v0 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IntConversion_Float convert_error1(Union_IntConversion_Float from) {
    if (from.tag == Union_IntConversion_Float_IntConversion) {
        return (Union_DivisionByZero_IntConversion_Float){.tag = Union_DivisionByZero_IntConversion_Float_IntConversion, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error2(Union_DivisionByZero from) {
    if (from.tag == Union_DivisionByZero_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_DivisionByZero, .as.v0 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error3(Union_InvalidArrayLength_ResourceLimit_Int_String from) {
    if (from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_InvalidArrayLength) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_InvalidArrayLength, .as.v3 = from.as.v0};
    }
    if (from.tag == Union_InvalidArrayLength_ResourceLimit_Int_String_ResourceLimit) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_ResourceLimit, .as.v6 = from.as.v1};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error4(Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_DivisionByZero, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IndexOutOfBounds, .as.v1 = from.as.v1};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error5(Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float from) {
    if (from.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_DivisionByZero, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IndexOutOfBounds) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IndexOutOfBounds, .as.v1 = from.as.v1};
    }
    if (from.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IntConversion) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IntConversion, .as.v2 = from.as.v2};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error6(Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String from) {
    if (from.tag == Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_InvalidByte) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_InvalidByte, .as.v4 = from.as.v0};
    }
    if (from.tag == Union_InvalidByte_IoError_Tuple_Int_Int_Tuple_String_String_String_IoError) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IoError, .as.v5 = from.as.v1};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 convert_error7(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IoError, .as.v5 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int convert_error8(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int){.tag = Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int convert_error9(Union_DivisionByZero from) {
    if (from.tag == Union_DivisionByZero_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int){.tag = Union_DivisionByZero_IndexOutOfBounds_Tuple_Int_Int_DivisionByZero, .as.v0 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float convert_error10(Union_DivisionByZero from) {
    if (from.tag == Union_DivisionByZero_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero, .as.v0 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float convert_error11(Union_DivisionByZero_IntConversion_Float from) {
    if (from.tag == Union_DivisionByZero_IntConversion_Float_DivisionByZero) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_DivisionByZero, .as.v0 = from.as.v0};
    }
    if (from.tag == Union_DivisionByZero_IntConversion_Float_IntConversion) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IntConversion, .as.v2 = from.as.v1};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float convert_error12(Union_IndexOutOfBounds_Tuple_Int_Int from) {
    if (from.tag == Union_IndexOutOfBounds_Tuple_Int_Int_IndexOutOfBounds) {
        return (Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float){.tag = Union_DivisionByZero_IndexOutOfBounds_IntConversion_Tuple_Int_Int_Float_IndexOutOfBounds, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 share_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IoError) {
        value.as.v5 = (Tuple_String_String_String){string_share(value.as.v5.item0), string_share(value.as.v5.item1), string_share(value.as.v5.item2)};
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_ResourceLimit) {
        value.as.v6 = string_share(value.as.v6);
    }
    return value;
}
Unit drop_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IoError) {
        string_drop(value.as.v5.item0);
        string_drop(value.as.v5.item1);
        string_drop(value.as.v5.item2);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_ResourceLimit) {
        string_drop(value.as.v6);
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
int64_t int_of_float(double value) {
    if (!(value >= -9223372036854775808.0 && value < 9223372036854775808.0)) {
        fflush(stdout);
        abort();
    }
    return (int64_t)value;
}
int64_t float_round(double value) {
    double rounded = floor(value);
    if (value - rounded >= 0.5) {
        rounded += 1;
    }
    return int_of_float(rounded);
}
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
void print_number(double x) {
    if (isnan(x)) {
        fputs("{\"number\":\"NaN\"}", stdout);
    }
    else if (isinf(x)) {
        fputs(x < 0 ? "{\"number\":\"-Infinity\"}" : "{\"number\":\"Infinity\"}", stdout);
    }
    else if (x == 0 && signbit(x)) {
        fputs("{\"number\":\"-0\"}", stdout);
    }
    else {
        printf("%.17g", x);
    }
}
int main(void) {
    Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de(result0);
    putchar('\n');
    drop_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445 value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_DivisionByZero) {
        fputs("{\"kind\":\"variant\",\"name\":\"DivisionByZero\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IndexOutOfBounds) {
        fputs("{\"kind\":\"variant\",\"name\":\"IndexOutOfBounds\",\"items\":[", stdout);
        putchar('[');
        print_int(value.as.v1.item0);
        putchar(',');
        print_int(value.as.v1.item1);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IntConversion) {
        fputs("{\"kind\":\"variant\",\"name\":\"IntConversion\",\"items\":[", stdout);
        print_number(value.as.v2);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_InvalidArrayLength) {
        fputs("{\"kind\":\"variant\",\"name\":\"InvalidArrayLength\",\"items\":[", stdout);
        print_int(value.as.v3);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_InvalidByte) {
        fputs("{\"kind\":\"variant\",\"name\":\"InvalidByte\",\"items\":[", stdout);
        putchar('[');
        print_int(value.as.v4.item0);
        putchar(',');
        print_int(value.as.v4.item1);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_IoError) {
        fputs("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[", stdout);
        putchar('[');
        print_string(value.as.v5.item0);
        putchar(',');
        print_string(value.as.v5.item1);
        putchar(',');
        print_string(value.as.v5.item2);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445_ResourceLimit) {
        fputs("{\"kind\":\"variant\",\"name\":\"ResourceLimit\",\"items\":[", stdout);
        print_string(value.as.v6);
        fputs("]}", stdout);
    }
}
void print_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Completed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[", stdout);
        fputs("null", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Failed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[", stdout);
        print_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(value.as.v1);
        fputs("]}", stdout);
    }
}
Unit drop_Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de(Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Unit_Union_DivisionByZero_IndexOutOfBounds_IntC_5d912597de_Failed) {
        drop_Union_DivisionByZero_IndexOutOfBounds_IntConversion_InvalidArrayLength_3e33049445(value.as.v1);
    }
    return (Unit){0};
}
