#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    int64_t **grid = calloc(n + 1, sizeof(*grid));
    if (!grid) exit(3);
    for (size_t i = 0; i <= n; i++)
        if (!(grid[i] = calloc(17, sizeof(**grid)))) exit(3);
    for (size_t i = 0; i < n; i++) {
        for (int64_t j = 0; j < 16; j++) {
            int64_t up = grid[i][j + 1], left = grid[i + 1][j];
            grid[i + 1][j + 1] = v[i] % 4 == (j * 7 + j / 3) % 4 ? grid[i][j] + 1
                                 : up > left                     ? up
                                                                 : left;
        }
        out[i] = grid[i + 1][16];
    }
    for (size_t i = 0; i <= n; i++)
        free(grid[i]);
    free(grid);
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
