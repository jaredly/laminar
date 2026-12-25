#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <math.h>
typedef struct {
    double x, y, vx, vy;
} Particle;
static Particle advance(Particle p) {
    double x = p.x + p.vx * 0.25, y = p.y + p.vy * 0.25;
    if (x < 0 || x > 1000)
        p.vx = -p.vx;
    else
        p.x = x;
    if (y < 0 || y > 1000)
        p.vy = -p.vy;
    else
        p.y = y;
    return p;
}
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    for (size_t i = 0; i < n; i++) {
        double x = (double)v[i];
        Particle p = {x, x * 0.5, (double)(v[i] % 7 - 3), (double)(v[i] % 5 - 2)};
        for (int step = 0; step < 16; step++)
            p = advance(p);
        out[i] = (int64_t)floor(p.x + p.y);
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
