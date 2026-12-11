#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
static void swap(int64_t *v, size_t i, size_t j) {
    int64_t t = v[i];
    v[i] = v[j];
    v[j] = t;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *ops = calloc(n + 1, sizeof(*ops)), *out = NULL, total = 0;
    if (!ops) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &ops[i]) != 1) return 2;
    for (size_t r = 0; r < b; r++) {
        int64_t *v = calloc(n + 1, sizeof(*v));
        out = calloc(n + 1, sizeof(*out));
        size_t count = 0;
        if (!v || !out) return 3;
        for (size_t k = 0; k < n; k++) {
            if (ops[k] >= 0) {
                size_t i = count++;
                v[i] = ops[k];
                while (i) {
                    size_t p = (i - 1) / 2;
                    if (v[p] <= v[i]) break;
                    swap(v, i, p);
                    i = p;
                }
                out[k] = -2;
            } else if (!count)
                out[k] = -1;
            else {
                out[k] = v[0];
                count--;
                if (count) {
                    v[0] = v[count];
                    size_t i = 0;
                    while (2 * i + 1 < count) {
                        size_t j = 2 * i + 1;
                        if (j + 1 < count && v[j + 1] < v[j]) j++;
                        if (v[i] <= v[j]) break;
                        swap(v, i, j);
                        i = j;
                    }
                }
            }
        }
        int64_t d = 0;
        for (size_t i = 0; i < n; i++)
            d = (d * 131 + out[i] + 3) % 1000000007;
        total = (total + d) % 1000000007;
        free(v);
        if (r + 1 < b) {
            free(out);
            out = NULL;
        }
    }
    printf("[[");
    for (size_t i = 0; i < n; i++)
        printf("%s%" PRId64, i ? "," : "", out[i]);
    printf("],%" PRId64 "]\n", total);
    free(out);
    free(ops);
    return 0;
}
