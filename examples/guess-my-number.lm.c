#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
typedef struct laminar_string { size_t length; unsigned char bytes[]; } laminar_string;
typedef struct { unsigned char *bytes; size_t length; size_t capacity; } string_builder;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Tuple_Int_Int_Int Tuple_Int_Int_Int;
typedef struct Tuple_Tuple_Int_Int_Int_Int Tuple_Tuple_Int_Int_Int_Int;
typedef struct Unit Unit;
typedef struct Lens_int64_t Lens_int64_t;
typedef struct Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t;
typedef laminar_string *String;
typedef struct Union_Higher_Lower Union_Higher_Lower;
typedef Unit (*Func_Tuple_Int_Int_Int_to_Unit_2f5c149ff5)(void *, Tuple_Int_Int_Int);
typedef Unit (*Func_int64_t_to_Unit_637f1cdb92)(void *, int64_t);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Tuple_Int_Int_Int { int64_t item0; int64_t item1; int64_t item2; };
struct Tuple_Tuple_Int_Int_Int_Int { Tuple_Int_Int_Int item0; int64_t item1; };
struct Unit { unsigned char inhabitant; };
struct Lens_int64_t { int64_t *read; Func_int64_t_to_Unit_637f1cdb92 restore; void *context; };
struct Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t { Lens_int64_t item0; Lens_int64_t item1; Lens_int64_t item2; Func_Tuple_Int_Int_Int_to_Unit_2f5c149ff5 restore; void *context; };
enum { Union_Higher_Lower_Higher = 0, Union_Higher_Lower_Lower = 1 };
struct Union_Higher_Lower { uint32_t tag; union { Unit v0; Unit v1; } as; };
typedef struct { int64_t read0; int64_t read1; int64_t read2; } Backing_int64_t_int64_t_int64_t;
static size_t live_contexts = 0;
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
bool handleResponse(void *environment, String response, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t state);
Tuple_Tuple_Int_Int_Int_Int game(void *environment);
int64_t nextGuess(void *environment, Union_Higher_Lower direction, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess);
int64_t step(void *environment, int64_t steps, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess);
Tuple_Tuple_Int_Int_Int_Int entry(void *environment);
Unit host_print_Unit(String value);
Union_Higher_Lower share_Union_Higher_Lower(Union_Higher_Lower value);
Unit drop_Union_Higher_Lower(Union_Higher_Lower value);
String host_input_String(String value);
int64_t int_add(int64_t a, int64_t b);
int64_t int_div(int64_t a, int64_t b);
void print_int(int64_t value);
bool handleResponse(void *environment, String response, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t state) {
    (void)environment;
    String response_2 = string_share(response);
    bool v2 = false;
    int64_t v35 = 0;
    int64_t v36 = 0;
    int64_t v37 = 0;
    if (string_equals(response_2, "higher", 6)) {
        string_drop(response_2);
        Union_Higher_Lower v5 = (Union_Higher_Lower){.tag=Union_Higher_Lower_Higher, .as.v0=(Unit){0}};
        int64_t next = nextGuess(NULL, v5, state);
        int64_t last = *state.item2.read;
        v2 = false;
        v35 = last;
        v36 = *state.item1.read;
        v37 = next;
    }
    else if (string_equals(response_2, "lower", 5)) {
        string_drop(response_2);
        Union_Higher_Lower v18 = (Union_Higher_Lower){.tag=Union_Higher_Lower_Lower, .as.v1=(Unit){0}};
        int64_t next_2 = nextGuess(NULL, v18, state);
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
        host_print_Unit(v31);
        v2 = false;
        v35 = *state.item0.read;
        v36 = *state.item1.read;
        v37 = *state.item2.read;
    }
    string_drop(response);
    *state.item0.read = v35;
    *state.item1.read = v36;
    *state.item2.read = v37;
    return v2;
}
Tuple_Tuple_Int_Int_Int_Int game(void *environment) {
    (void)environment;
    Tuple_Int_Int_Int state = (Tuple_Int_Int_Int){0, 100, 50};
    Backing_int64_t_int64_t_int64_t back0 = {0};
    back0.read0 = state.item0;
    back0.read1 = state.item1;
    back0.read2 = state.item2;
    Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t v7 = (Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t){.item0=(Lens_int64_t){.read=&back0.read0}, .item1=(Lens_int64_t){.read=&back0.read1}, .item2=(Lens_int64_t){.read=&back0.read2}};
    int64_t steps = step(NULL, 0, v7);
    Tuple_Int_Int_Int state_2 = (Tuple_Int_Int_Int){back0.read0, back0.read1, back0.read2};
    return (Tuple_Tuple_Int_Int_Int_Int){state_2, steps};
}
int64_t nextGuess(void *environment, Union_Higher_Lower direction, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess) {
    (void)environment;
    Union_Higher_Lower direction_2 = share_Union_Higher_Lower(direction);
    int64_t v2 = 0;
    switch (direction_2.tag) {
        case Union_Higher_Lower_Higher:
        {
            int64_t max = *min_max_lastGuess.item1.read;
            int64_t lastGuess = *min_max_lastGuess.item2.read;
            v2 = int_div(int_add(int_add(max, lastGuess), 1), 2);
            break;
        }
        case Union_Higher_Lower_Lower:
        {
            int64_t lastGuess_2 = *min_max_lastGuess.item2.read;
            int64_t min = *min_max_lastGuess.item0.read;
            v2 = int_div(int_add(int_add(lastGuess_2, min), 1), 2);
            break;
        }
    }
    drop_Union_Higher_Lower(direction);
    return v2;
}
int64_t step(void *environment, int64_t steps, Scattered_Lens_int64_t_Lens_int64_t_Lens_int64_t min_max_lastGuess) {
    (void)environment;
    int64_t lastGuess = *min_max_lastGuess.item2.read;
    string_builder v4 = {0};
    builder_bytes(&v4, "My guess is ", 12);
    builder_int(&v4, lastGuess);
    builder_bytes(&v4, " (higher/lower/match): ", 23);
    String v3 = builder_finish(&v4);
    String input = host_input_String(v3);
    String input_2 = string_share(input);
    bool next = handleResponse(NULL, input_2, min_max_lastGuess);
    int64_t v16 = 0;
    if (next) {
        v16 = steps;
    }
    else {
        v16 = step(NULL, int_add(steps, 1), min_max_lastGuess);
    }
    int64_t v13 = v16;
    string_drop(input);
    return v13;
}
Tuple_Tuple_Int_Int_Int_Int entry(void *environment) {
    (void)environment;
    return game(NULL);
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
Union_Higher_Lower share_Union_Higher_Lower(Union_Higher_Lower value) {
    (void)value;
    return value;
}
Unit drop_Union_Higher_Lower(Union_Higher_Lower value) {
    (void)value;
    return (Unit){0};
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
    Tuple_Tuple_Int_Int_Int_Int result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    putchar('[');
    putchar('[');
    print_int(result0.item0.item0);
    putchar(',');
    print_int(result0.item0.item1);
    putchar(',');
    print_int(result0.item0.item2);
    putchar(']');
    putchar(',');
    print_int(result0.item1);
    putchar(']');
    putchar('\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
