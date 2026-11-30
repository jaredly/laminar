#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
typedef struct laminar_string { size_t length; unsigned char bytes[]; } laminar_string;
typedef struct { unsigned char *bytes; size_t length; size_t capacity; } string_builder;
typedef struct Callable_Value_196fc0868a Callable_Value_196fc0868a;
typedef struct Lens_Vector_Int Lens_Vector_Int;
typedef struct Unit Unit;
typedef laminar_string *String;
typedef struct Tuple_Int_Int_Int Tuple_Int_Int_Int;
typedef struct Vector_Int Vector_Int;
typedef Unit (*Func_Vector_Int_to_Unit_5ec06d9cd1)(void *, Vector_Int);
typedef Unit (*Func_to_Unit_67b7c9ce73)(void *);
struct Callable_Value_196fc0868a { void *environment; Func_to_Unit_67b7c9ce73 dispose; };
struct Lens_Vector_Int { Vector_Int *read; Func_Vector_Int_to_Unit_5ec06d9cd1 restore; void *context; };
struct Unit { unsigned char inhabitant; };
struct Tuple_Int_Int_Int { int64_t item0; int64_t item1; int64_t item2; };
struct Vector_Int { int64_t *elements; size_t length; size_t capacity; };
typedef struct { Vector_Int read0; } Backing_Vector_Int;
static size_t live_contexts = 0;
void *allocate_context(size_t size);
void release_context(void *context);
laminar_string *string_new(const char *bytes, size_t length);
void string_drop(laminar_string *s);
void builder_bytes(string_builder *b, const char *bytes, size_t length);
void builder_int(string_builder *b, int64_t x);
laminar_string *builder_finish(string_builder *b);
Unit putLE(void *environment, int64_t at, int64_t n, int64_t count, Lens_Vector_Int bytes);
Unit render(void *environment);
Unit header(void *environment, Lens_Vector_Int bytes);
int64_t escape(void *environment, double cr, double ci, double zr, double zi, int64_t n);
Tuple_Int_Int_Int shade(void *environment, int64_t n);
Unit paintRows(void *environment, int64_t y, Lens_Vector_Int bytes);
int64_t rowBytes(void *environment);
int64_t paint(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes);
int64_t width(void *environment);
int64_t height(void *environment);
int64_t headerBytes(void *environment);
int64_t limit(void *environment);
Unit paintRow(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes);
int64_t pixelBytes(void *environment);
Unit entry(void *environment);
int64_t *vector_at_Vector_Int(Vector_Int value, int64_t index);
Vector_Int vector_array_Vector_Int(int64_t length, int64_t init);
Unit vector_writefile_Vector_Int(String path, Vector_Int value);
void vector_drop_Vector_Int(Vector_Int value);
Unit host_print_Unit(String value);
int64_t int_add(int64_t a, int64_t b);
int64_t int_sub(int64_t a, int64_t b);
int64_t int_mul(int64_t a, int64_t b);
int64_t int_div(int64_t a, int64_t b);
int64_t int_rem(int64_t a, int64_t b);
int64_t int_of_float(double value);
int64_t float_round(double value);
Unit putLE(void *environment, int64_t at, int64_t n, int64_t count, Lens_Vector_Int bytes) {
    for (;;) {
        (void)environment;
        Unit v5 = {0};
        if (count == 0) {
            v5 = (Unit){0};
        }
        else {
            int64_t *v12 = vector_at_Vector_Int(*bytes.read, at);
            int64_t v17 = int_rem(n, 256);
            *v12 = v17;
            int64_t v35 = int_rem(n, 256);
            int64_t v38 = int_div(int_sub(n, v35), 256);
            int64_t next_at = int_add(at, 1);
            int64_t next_n = v38;
            int64_t next_count = int_sub(count, 1);
            at = next_at;
            n = next_n;
            count = next_count;
            continue;
        }
        return v5;
    }
}
Unit render(void *environment) {
    (void)environment;
    int64_t v3 = headerBytes(NULL);
    int64_t v5 = pixelBytes(NULL);
    Vector_Int bytes = vector_array_Vector_Int(int_add(v3, v5), 0);
    Backing_Vector_Int back0 = {0};
    back0.read0 = bytes;
    Lens_Vector_Int v12 = (Lens_Vector_Int){.read=&back0.read0};
    header(NULL, v12);
    Lens_Vector_Int v18 = (Lens_Vector_Int){.read=&back0.read0};
    paintRows(NULL, 0, v18);
    String v21 = string_new("mandelbrot.bmp", 14);
    Vector_Int bytes_2 = back0.read0;
    vector_writefile_Vector_Int(v21, bytes_2);
    int64_t v26 = width(NULL);
    int64_t v28 = height(NULL);
    string_builder v30 = {0};
    builder_bytes(&v30, "wrote mandelbrot.bmp, ", 22);
    builder_int(&v30, v26);
    builder_bytes(&v30, " x ", 3);
    builder_int(&v30, v28);
    builder_bytes(&v30, "", 0);
    String v29 = builder_finish(&v30);
    return host_print_Unit(v29);
}
Unit header(void *environment, Lens_Vector_Int bytes) {
    (void)environment;
    int64_t *v4 = vector_at_Vector_Int(*bytes.read, 0);
    *v4 = 66;
    int64_t *v12 = vector_at_Vector_Int(*bytes.read, 1);
    *v12 = 77;
    int64_t v21 = headerBytes(NULL);
    int64_t v23 = pixelBytes(NULL);
    putLE(NULL, 2, int_add(v21, v23), 4, bytes);
    int64_t v32 = headerBytes(NULL);
    putLE(NULL, 10, v32, 4, bytes);
    putLE(NULL, 14, 40, 4, bytes);
    int64_t v47 = width(NULL);
    putLE(NULL, 18, v47, 4, bytes);
    int64_t v55 = height(NULL);
    putLE(NULL, 22, v55, 4, bytes);
    putLE(NULL, 26, 1, 2, bytes);
    putLE(NULL, 28, 24, 2, bytes);
    int64_t v77 = pixelBytes(NULL);
    putLE(NULL, 34, v77, 4, bytes);
    putLE(NULL, 38, 2835, 4, bytes);
    return putLE(NULL, 42, 2835, 4, bytes);
}
int64_t escape(void *environment, double cr, double ci, double zr, double zi, int64_t n) {
    for (;;) {
        (void)environment;
        int64_t v4 = limit(NULL);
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
Tuple_Int_Int_Int shade(void *environment, int64_t n) {
    (void)environment;
    int64_t v4 = limit(NULL);
    Tuple_Int_Int_Int v6 = {0};
    if (n >= v4) {
        v6 = (Tuple_Int_Int_Int){0, 0, 0};
    }
    else {
        int64_t v18 = limit(NULL);
        double t = ((double)(n)) / ((double)(v18));
        double u = 1 - t;
        int64_t v47 = float_round(8.5 * u * u * u * t * 255);
        int64_t v69 = float_round(15 * u * u * t * t * 255);
        int64_t v91 = float_round(9 * u * t * t * t * 255);
        v6 = (Tuple_Int_Int_Int){v47, v69, v91};
    }
    return v6;
}
Unit paintRows(void *environment, int64_t y, Lens_Vector_Int bytes) {
    for (;;) {
        (void)environment;
        int64_t v4 = height(NULL);
        Unit v6 = {0};
        if (y >= v4) {
            v6 = (Unit){0};
        }
        else {
            paintRow(NULL, 0, y, bytes);
            y = int_add(y, 1);
            continue;
        }
        return v6;
    }
}
int64_t rowBytes(void *environment) {
    (void)environment;
    int64_t v3 = width(NULL);
    int64_t v12 = width(NULL);
    int64_t v16 = int_rem(int_mul(v12, 3), 4);
    int64_t v19 = int_rem(int_sub(4, v16), 4);
    return int_add(int_mul(v3, 3), v19);
}
int64_t paint(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes) {
    (void)environment;
    int64_t v10 = width(NULL);
    int64_t v27 = height(NULL);
    int64_t v41 = escape(NULL, ((double)(x)) * (3 / ((double)(v10))) - 2.1, 1.2 - ((double)(y)) * (2.4 / ((double)(v27))), 0, 0, 0);
    Tuple_Int_Int_Int v42 = shade(NULL, v41);
    int64_t v47 = headerBytes(NULL);
    int64_t v52 = height(NULL);
    int64_t v59 = rowBytes(NULL);
    int64_t at = int_add(int_add(v47, int_mul(int_sub(int_sub(v52, 1), y), v59)), int_mul(x, 3));
    int64_t *v73 = vector_at_Vector_Int(*bytes.read, at);
    int64_t blue = v42.item0;
    *v73 = blue;
    int64_t *v86 = vector_at_Vector_Int(*bytes.read, int_add(at, 1));
    int64_t green = v42.item1;
    *v86 = green;
    int64_t *v99 = vector_at_Vector_Int(*bytes.read, int_add(at, 2));
    int64_t red = v42.item2;
    int64_t v102 = (*v99);
    *v99 = red;
    return v102;
}
int64_t width(void *environment) {
    (void)environment;
    return 150;
}
int64_t height(void *environment) {
    (void)environment;
    return 120;
}
int64_t headerBytes(void *environment) {
    (void)environment;
    return 54;
}
int64_t limit(void *environment) {
    (void)environment;
    return 60;
}
Unit paintRow(void *environment, int64_t x, int64_t y, Lens_Vector_Int bytes) {
    for (;;) {
        (void)environment;
        int64_t v4 = width(NULL);
        Unit v6 = {0};
        if (x >= v4) {
            v6 = (Unit){0};
        }
        else {
            paint(NULL, x, y, bytes);
            x = int_add(x, 1);
            continue;
        }
        return v6;
    }
}
int64_t pixelBytes(void *environment) {
    (void)environment;
    int64_t v2 = rowBytes(NULL);
    int64_t v4 = height(NULL);
    return int_mul(v2, v4);
}
Unit entry(void *environment) {
    (void)environment;
    return render(NULL);
}
int64_t *vector_at_Vector_Int(Vector_Int value, int64_t index) {
    if (index < 0 || (uint64_t)index >= value.length) {
        abort();
    }
    return &value.elements[(size_t)index];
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
void vector_drop_Vector_Int(Vector_Int value) {
    if (value.elements) {
        release_context(value.elements);
    }
}
Unit vector_writefile_Vector_Int(String path, Vector_Int value) {
    char name[4096];
    if (!path || path->length >= sizeof name) {
        abort();
    }
    memcpy(name, path->bytes, path->length);
    name[path->length] = 0;
    unsigned char *packed = malloc(value.length ? value.length : 1);
    if (!packed) {
        abort();
    }
    for (size_t i = 0; i < value.length; i++) {
        int64_t byte = value.elements[i];
        if (byte < 0 || byte >= 256) {
            abort();
        }
        packed[i] = (unsigned char)byte;
    }
    FILE *file = fopen(name, "wb");
    if (!file) {
        abort();
    }
    size_t written = fwrite(packed, 1, value.length, file);
    if (fclose(file) != 0 || written != value.length) {
        abort();
    }
    free(packed);
    string_drop(path);
    vector_drop_Vector_Int(value);
    return (Unit){0};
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
int main(void) {
    Unit result0 = entry(NULL);
    (void)result0;
    putchar('\x1e');
    fputs("null", stdout);
    putchar('\n');
    if (live_contexts != 0) {
        abort();
    }
    return 0;
}
