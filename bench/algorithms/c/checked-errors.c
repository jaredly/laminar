#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
/* noinline keeps the error crossing three real calls, as status codes. */
#define CALL static __attribute__((noinline))
typedef enum { OK, REJECTED, MISSING } Status;
CALL Status check(int64_t x, int64_t *out) {
    if (x % 5 == 0) {
        *out = x;
        return REJECTED;
    }
    if (x % 7 == 0) return MISSING;
    *out = x * 2;
    return OK;
}
CALL Status recover(int64_t x, int64_t *out) {
    Status status = check(x, out);
    if (status != MISSING) return status;
    *out = 7;
    return OK;
}
CALL Status nested(int64_t x, int64_t *out) {
    Status status = recover(x, out);
    if (status == OK) ++*out;
    return status;
}
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    for (size_t i = 0; i < n; i++)
        if (nested(v[i], &out[i]) == REJECTED) out[i] += 3;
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
