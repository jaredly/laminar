#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
typedef struct {
    int64_t (*call)(int64_t x, int64_t captured);
    int64_t captured;
} Closure;
typedef struct {
    int64_t slope, base;
} Line;
static const int64_t weights[] = {3, 1, 4, 1, 5, 9, 2, 6};
static int64_t add(int64_t x, int64_t captured) { return x + captured; }
static int64_t twice(int64_t x, int64_t unused) {
    (void)unused;
    return x * 2;
}
static int64_t rate(int64_t x, int64_t n) { return x * 11 + n; }
static int64_t line_at(Line line, int64_t x) { return line.slope * x + line.base; }
static int64_t square_at(int64_t k, int64_t x) { return x * x + k; }
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    Closure chain[] = {{add, (int64_t)n}, {twice, 0}, {add, 13}};
    Closure injected = {rate, (int64_t)n};
    for (size_t i = 0; i < n; i++) {
        int64_t x = v[i], y = x;
        for (size_t f = 0; f < 3; f++)
            y = chain[f].call(y, chain[f].captured);
        Line line = {3, 2};
        int64_t curves =
            line_at(line, x) + line_at(line, x + 1) + square_at(5, x) + square_at(5, x + 1);
        out[i] = (y * weights[x % 8] + curves + injected.call(x, injected.captured)) % 1009;
    }
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *v = calloc(n + 1, sizeof(*v)), total = 0;
    if (!v) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &v[i]) != 1) return 2;
    int64_t *out = NULL;
    for (size_t r = 0; r < b; r++) {
        free(out);
        out = calloc(n + 1, sizeof(*out));
        if (!out) return 3;
        kernel(v, n, out);
        int64_t d = 0;
        for (size_t i = 0; i < n; i++)
            d = (d * 131 + out[i] + 3) % 1000000007;
        total = (total + d) % 1000000007;
    }
    printf("[[");
    for (size_t i = 0; i < n; i++)
        printf("%s%" PRId64, i ? "," : "", out[i]);
    printf("],%" PRId64 "]\n", total);
    free(out);
    free(v);
    return 0;
}
