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
typedef laminar_string *String;
typedef struct Tuple_String_String_String Tuple_String_String_String;
typedef struct Union_DivisionByZero_IoError_Tuple_String_String_String Union_DivisionByZero_IoError_Tuple_String_String_String;
typedef struct Tuple_Int_Int_Int Tuple_Int_Int_Int;
typedef struct Tuple_Tuple_Int_Int_Int_Int Tuple_Tuple_Int_Int_Int_Int;
typedef struct Lens_int64_t Lens_int64_t;
typedef struct Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t;
typedef struct Union_DivisionByZero Union_DivisionByZero;
typedef struct Union_IoError_Tuple_String_String_String Union_IoError_Tuple_String_String_String;
typedef struct Union_Higher_Lower Union_Higher_Lower;
typedef struct Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415;
typedef struct Outcome0 Outcome0;
typedef struct Outcome1 Outcome1;
typedef struct Outcome2 Outcome2;
typedef struct Outcome3 Outcome3;
typedef struct Outcome4 Outcome4;
typedef struct Outcome5 Outcome5;
typedef Unit (*Func_Tuple_Int_Int_Int_to_Unit_2f5c149ff5)(void *, Tuple_Int_Int_Int);
typedef Unit (*Func_int64_t_to_Unit_637f1cdb92)(void *, int64_t);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Unit { unsigned char inhabitant; };
struct Tuple_String_String_String { String item0; String item1; String item2; };
enum { Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero = 0, Union_DivisionByZero_IoError_Tuple_String_String_String_IoError = 1 };
struct Union_DivisionByZero_IoError_Tuple_String_String_String { uint32_t tag; union { Unit v0; Tuple_String_String_String v1; } as; };
struct Tuple_Int_Int_Int { int64_t item0; int64_t item1; int64_t item2; };
struct Tuple_Tuple_Int_Int_Int_Int { Tuple_Int_Int_Int item0; int64_t item1; };
struct Lens_int64_t { int64_t *read; Func_int64_t_to_Unit_637f1cdb92 restore; void *context; };
struct Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t { Lens_int64_t item0; Lens_int64_t item1; Lens_int64_t item2; Func_Tuple_Int_Int_Int_to_Unit_2f5c149ff5 restore; void *context; };
enum { Union_DivisionByZero_DivisionByZero = 0 };
struct Union_DivisionByZero { uint32_t tag; union { Unit v0; } as; };
enum { Union_IoError_Tuple_String_String_String_IoError = 0 };
struct Union_IoError_Tuple_String_String_String { uint32_t tag; union { Tuple_String_String_String v0; } as; };
enum { Union_Higher_Lower_Higher = 0, Union_Higher_Lower_Lower = 1 };
struct Union_Higher_Lower { uint32_t tag; union { Unit v0; Unit v1; } as; };
enum { Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Completed = 0, Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Failed = 1 };
struct Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 { uint32_t tag; union { Tuple_Tuple_Int_Int_Int_Int v0; Union_DivisionByZero_IoError_Tuple_String_String_String v1; } as; };
struct Outcome0 { bool failed; union { Tuple_Tuple_Int_Int_Int_Int ok; Union_DivisionByZero_IoError_Tuple_String_String_String error; } as; };
struct Outcome1 { bool failed; union { String ok; Union_IoError_Tuple_String_String_String error; } as; };
struct Outcome2 { bool failed; union { int64_t ok; Union_DivisionByZero error; } as; };
struct Outcome3 { bool failed; union { bool ok; Union_DivisionByZero_IoError_Tuple_String_String_String error; } as; };
struct Outcome4 { bool failed; union { Unit ok; Union_IoError_Tuple_String_String_String error; } as; };
struct Outcome5 { bool failed; union { int64_t ok; Union_DivisionByZero_IoError_Tuple_String_String_String error; } as; };
typedef struct { int64_t read0; int64_t read1; int64_t read2; } Backing_int64_t_int64_t_int64_t;
static size_t live_contexts = 0;
void laminar_out_of_memory(const char *operation);
void *allocate_context(size_t size);
void release_context(void *context);
void retain_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
laminar_string *string_share(laminar_string *s);
_Bool string_equals(laminar_string *s, const char *bytes, size_t length);
void builder_bytes(string_builder *b, const char *bytes, size_t length);
void builder_int(string_builder *b, int64_t x);
laminar_string *builder_finish(string_builder *b);
void print_string(laminar_string *s);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(void *environment, Union_Higher_Lower direction, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess);
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_handleResponse(void *environment, String response, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t state);
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_game(void *environment);
Outcome5 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_step(void *environment, int64_t steps, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess);
Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 entry(void *environment);
Outcome4 native0(void *environment, String arg0);
Outcome2 native1(void *environment, int64_t arg0, int64_t arg1);
Outcome1 native2(void *environment, String arg0);
Union_Higher_Lower share_Union_Higher_Lower(Union_Higher_Lower value);
Unit drop_Union_Higher_Lower(Union_Higher_Lower value);
Union_DivisionByZero_IoError_Tuple_String_String_String convert_error0(Union_DivisionByZero from);
Union_DivisionByZero_IoError_Tuple_String_String_String convert_error1(Union_IoError_Tuple_String_String_String from);
Union_DivisionByZero_IoError_Tuple_String_String_String share_Union_DivisionByZero_IoError_Tuple_String_String_String(Union_DivisionByZero_IoError_Tuple_String_String_String value);
Unit drop_Union_DivisionByZero_IoError_Tuple_String_String_String(Union_DivisionByZero_IoError_Tuple_String_String_String value);
int64_t int_add(int64_t a, int64_t b);
int64_t int_div(int64_t a, int64_t b);
void print_int(int64_t value);
void print_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415(Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 value);
void print_Union_DivisionByZero_IoError_Tuple_String_String_String(Union_DivisionByZero_IoError_Tuple_String_String_String value);
Unit drop_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415(Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 value);
Outcome2 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(void *environment, Union_Higher_Lower direction, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess) {
    (void)environment;
    Union_Higher_Lower direction_2 = share_Union_Higher_Lower(direction);
    int64_t v2 = 0;
    switch (direction_2.tag) {
        case Union_Higher_Lower_Higher:
        {
            int64_t max = *min_max_lastGuess.item1.read;
            int64_t lastGuess = *min_max_lastGuess.item2.read;
            Outcome2 raised0 = native1(NULL, int_add(int_add(max, lastGuess), 1), 2);
            if (__builtin_expect(raised0.failed, 0)) {
                drop_Union_Higher_Lower(direction);
                return (Outcome2){.failed = true, .as.error = raised0.as.error};
            }
            v2 = raised0.as.ok;
            break;
        }
        case Union_Higher_Lower_Lower:
        {
            int64_t lastGuess_2 = *min_max_lastGuess.item2.read;
            int64_t min = *min_max_lastGuess.item0.read;
            Outcome2 raised1 = native1(NULL, int_add(int_add(lastGuess_2, min), 1), 2);
            if (__builtin_expect(raised1.failed, 0)) {
                drop_Union_Higher_Lower(direction);
                return (Outcome2){.failed = true, .as.error = raised1.as.error};
            }
            v2 = raised1.as.ok;
            break;
        }
    }
    drop_Union_Higher_Lower(direction);
    return (Outcome2){.as.ok = v2};
}
Outcome3 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_handleResponse(void *environment, String response, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t state) {
    (void)environment;
    String response_2 = string_share(response);
    bool v2 = false;
    int64_t v35 = 0;
    int64_t v36 = 0;
    int64_t v37 = 0;
    if (string_equals(response_2, "higher", 6)) {
        string_drop(response_2);
        Union_Higher_Lower v5 = (Union_Higher_Lower){.tag=Union_Higher_Lower_Higher, .as.v0=(Unit){0}};
        Outcome2 raised2 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(NULL, v5, state);
        if (__builtin_expect(raised2.failed, 0)) {
            string_drop(response);
            return (Outcome3){.failed = true, .as.error = convert_error0(raised2.as.error)};
        }
        int64_t next = raised2.as.ok;
        int64_t last = *state.item2.read;
        v2 = false;
        v35 = last;
        v36 = *state.item1.read;
        v37 = next;
    }
    else if (string_equals(response_2, "lower", 5)) {
        string_drop(response_2);
        Union_Higher_Lower v18 = (Union_Higher_Lower){.tag=Union_Higher_Lower_Lower, .as.v1=(Unit){0}};
        Outcome2 raised3 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(NULL, v18, state);
        if (__builtin_expect(raised3.failed, 0)) {
            string_drop(response);
            return (Outcome3){.failed = true, .as.error = convert_error0(raised3.as.error)};
        }
        int64_t next_2 = raised3.as.ok;
        int64_t last_2 = *state.item2.read;
        v2 = false;
        v35 = *state.item0.read;
        v36 = last_2;
        v37 = next_2;
    }
    else if (string_equals(response_2, "match", 5)) {
        string_drop(response_2);
        v2 = true;
        v35 = *state.item0.read;
        v36 = *state.item1.read;
        v37 = *state.item2.read;
    }
    else {
        string_drop(response_2);
        String v31 = string_new("I'm sorry, I didn't understand that. Please say 'higher', 'lower', or 'match'", 77);
        Outcome4 raised4 = native0(NULL, v31);
        if (__builtin_expect(raised4.failed, 0)) {
            string_drop(response);
            return (Outcome3){.failed = true, .as.error = convert_error1(raised4.as.error)};
        }
        v2 = false;
        v35 = *state.item0.read;
        v36 = *state.item1.read;
        v37 = *state.item2.read;
    }
    string_drop(response);
    *state.item0.read = v35;
    *state.item1.read = v36;
    *state.item2.read = v37;
    return (Outcome3){.as.ok = v2};
}
Outcome0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_game(void *environment) {
    (void)environment;
    Tuple_Int_Int_Int state = (Tuple_Int_Int_Int){0, 100, 50};
    Backing_int64_t_int64_t_int64_t back0 = {0};
    back0.read0 = state.item0;
    back0.read1 = state.item1;
    back0.read2 = state.item2;
    Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t v7 = (Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t){.item0=(Lens_int64_t){.read=&back0.read0}, .item1=(Lens_int64_t){.read=&back0.read1}, .item2=(Lens_int64_t){.read=&back0.read2}};
    Outcome5 raised5 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_step(NULL, 0, v7);
    if (__builtin_expect(raised5.failed, 0)) {
        return (Outcome0){.failed = true, .as.error = raised5.as.error};
    }
    int64_t steps = raised5.as.ok;
    Tuple_Int_Int_Int state_2 = (Tuple_Int_Int_Int){back0.read0, back0.read1, back0.read2};
    Tuple_Tuple_Int_Int_Int_Int v11 = (Tuple_Tuple_Int_Int_Int_Int){state_2, steps};
    return (Outcome0){.as.ok = v11};
}
Outcome5 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_step(void *environment, int64_t steps, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess) {
    (void)environment;
    int64_t lastGuess = *min_max_lastGuess.item2.read;
    string_builder v4 = {0};
    builder_bytes(&v4, "My guess is ", 12);
    builder_int(&v4, lastGuess);
    builder_bytes(&v4, " (higher/lower/match): ", 23);
    String v3 = builder_finish(&v4);
    Outcome1 raised6 = native2(NULL, v3);
    if (__builtin_expect(raised6.failed, 0)) {
        return (Outcome5){.failed = true, .as.error = convert_error1(raised6.as.error)};
    }
    String input = raised6.as.ok;
    String input_2 = string_share(input);
    Outcome3 raised7 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_handleResponse(NULL, input_2, min_max_lastGuess);
    if (__builtin_expect(raised7.failed, 0)) {
        string_drop(input);
        return (Outcome5){.failed = true, .as.error = raised7.as.error};
    }
    bool next = raised7.as.ok;
    int64_t v16 = 0;
    if (next) {
        v16 = steps;
    }
    else {
        Outcome5 raised8 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_step(NULL, int_add(steps, 1), min_max_lastGuess);
        if (__builtin_expect(raised8.failed, 0)) {
            string_drop(input);
            return (Outcome5){.failed = true, .as.error = raised8.as.error};
        }
        v16 = raised8.as.ok;
    }
    int64_t v13 = v16;
    string_drop(input);
    return (Outcome5){.as.ok = v13};
}
Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 entry(void *environment) {
    (void)environment;
    Union_DivisionByZero_IoError_Tuple_String_String_String v1 = (Union_DivisionByZero_IoError_Tuple_String_String_String){0};
    Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 v0 = {0};
     {
        Outcome0 raised10 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_game(NULL);
        if (__builtin_expect(raised10.failed, 0)) {
            v1 = raised10.as.error;
            goto catch9;
        }
        Tuple_Tuple_Int_Int_Int_Int v3 = raised10.as.ok;
        v0 = (Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415){.tag=Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Completed, .as.v0=v3};
        goto caught9;
    }
    catch9: ;
     {
        Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 v5 = {0};
        Union_DivisionByZero_IoError_Tuple_String_String_String error = share_Union_DivisionByZero_IoError_Tuple_String_String_String(v1);
        Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 v8 = (Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415){.tag=Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Failed, .as.v1=error};
        drop_Union_DivisionByZero_IoError_Tuple_String_String_String(v1);
        v5 = v8;
        v0 = v5;
    }
    caught9: ;
    return v0;
}
Outcome4 native0(void *environment, String arg0) {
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
        return (Outcome4){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("print", 5), .item2=string_new("stdout", 6)}}};
    }
    return (Outcome4){.as.ok = (Unit){0}};
}
Outcome2 native1(void *environment, int64_t arg0, int64_t arg1) {
    (void)environment;
    (void)arg0;
    (void)arg1;
    if (arg1 == 0) {
        return (Outcome2){.failed=true, .as.error=(Union_DivisionByZero){.tag=Union_DivisionByZero_DivisionByZero, .as.v0=(Unit){0}}};
    }
    return (Outcome2){.as.ok = int_div(arg0, arg1)};
}
Outcome1 native2(void *environment, String arg0) {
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
        return (Outcome1){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("getInput", 8), .item2=string_new("stdout", 6)}}};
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
        return (Outcome1){.failed=true, .as.error=(Union_IoError_Tuple_String_String_String){.tag=Union_IoError_Tuple_String_String_String_IoError, .as.v0=(Tuple_String_String_String){.item0=string_new(strerror(savedError), strlen(strerror(savedError))), .item1=string_new("getInput", 8), .item2=string_new("stdin", 5)}}};
    }
    return (Outcome1){.as.ok = builder_finish(&line)};
}
Union_Higher_Lower share_Union_Higher_Lower(Union_Higher_Lower value) {
    (void)value;
    return value;
}
Unit drop_Union_Higher_Lower(Union_Higher_Lower value) {
    (void)value;
    return (Unit){0};
}
Union_DivisionByZero_IoError_Tuple_String_String_String convert_error0(Union_DivisionByZero from) {
    if (from.tag == Union_DivisionByZero_DivisionByZero) {
        return (Union_DivisionByZero_IoError_Tuple_String_String_String){.tag = Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero, .as.v0 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IoError_Tuple_String_String_String convert_error1(Union_IoError_Tuple_String_String_String from) {
    if (from.tag == Union_IoError_Tuple_String_String_String_IoError) {
        return (Union_DivisionByZero_IoError_Tuple_String_String_String){.tag = Union_DivisionByZero_IoError_Tuple_String_String_String_IoError, .as.v1 = from.as.v0};
    }
    abort();
}
Union_DivisionByZero_IoError_Tuple_String_String_String share_Union_DivisionByZero_IoError_Tuple_String_String_String(Union_DivisionByZero_IoError_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_IoError) {
        value.as.v1 = (Tuple_String_String_String){string_share(value.as.v1.item0), string_share(value.as.v1.item1), string_share(value.as.v1.item2)};
    }
    return value;
}
Unit drop_Union_DivisionByZero_IoError_Tuple_String_String_String(Union_DivisionByZero_IoError_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_IoError) {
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
void print_int(int64_t value) {
    printf("%lld", (long long)value);
}
int main(void) {
    Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    print_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415(result0);
    putchar('\n');
    drop_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415(result0);
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
void print_Union_DivisionByZero_IoError_Tuple_String_String_String(Union_DivisionByZero_IoError_Tuple_String_String_String value) {
    (void)value;
    if (value.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero) {
        fputs("{\"kind\":\"variant\",\"name\":\"DivisionByZero\",\"items\":[", stdout);
        fputs("]}", stdout);
    }
    else if (value.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_IoError) {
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
void print_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415(Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Completed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[", stdout);
        putchar('[');
        putchar('[');
        print_int(value.as.v0.item0.item0);
        putchar(',');
        print_int(value.as.v0.item0.item1);
        putchar(',');
        print_int(value.as.v0.item0.item2);
        putchar(']');
        putchar(',');
        print_int(value.as.v0.item1);
        putchar(']');
        fputs("]}", stdout);
    }
    else if (value.tag == Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Failed) {
        fputs("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[", stdout);
        print_Union_DivisionByZero_IoError_Tuple_String_String_String(value.as.v1);
        fputs("]}", stdout);
    }
}
Unit drop_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415(Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415 value) {
    (void)value;
    if (value.tag == Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_f8e803b415_Failed) {
        drop_Union_DivisionByZero_IoError_Tuple_String_String_String(value.as.v1);
    }
    return (Unit){0};
}
