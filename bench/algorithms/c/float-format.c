#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
/* The shortest of 15, 16 or 17 digits that reads back; %g drops trailing zeros. */
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    for (size_t i = 0; i < n; i++) {
        double x = (double)v[i] / 7.0;
        char text[40];
        for (int digits = 15; digits <= 17; digits++) {
            snprintf(text, sizeof(text), "%.*g", digits, x);
            if (strtod(text, NULL) == x) break;
        }
        int64_t h = 0;
        for (const char *p = text; *p; p++)
            h = (h * 31 + (unsigned char)*p) % 1000003;
        out[i] = h;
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
