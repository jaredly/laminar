#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *v = calloc(n + 1, sizeof(*v));
    if (!v) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &v[i]) != 1 || v[i] < 0 || v[i] > 255) return 2;
    int64_t digest = 1, total = 0;
    for (size_t r = 0; r < b; r++) {
        int64_t a = 1, z = 0;
        for (size_t i = 0; i < n; i++) {
            a = (a + v[i]) % 65521;
            z = (z + a) % 65521;
        }
        digest = z * 65536 + a;
        total = (total + digest) % 1000000007;
    }
    printf("[%" PRId64 ",%" PRId64 "]\n", digest, total);
    free(v);
    return 0;
}
