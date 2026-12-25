#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <string.h>
typedef struct {
    int64_t *cells, edits;
} State;
static int64_t *cells(void) {
    int64_t *cells = calloc(16, sizeof(*cells));
    if (!cells) exit(3);
    return cells;
}
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    State state = {cells(), 0};
    for (size_t i = 0; i < n; i++) {
        State next = {cells(), state.edits + 1};
        memcpy(next.cells, state.cells, 16 * sizeof(*next.cells));
        next.cells[v[i] % 16] = v[i];
        out[i] = state.cells[v[i] % 16] + next.cells[(v[i] + 1) % 16] + next.edits;
        free(state.cells);
        state = next;
    }
    free(state.cells);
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
