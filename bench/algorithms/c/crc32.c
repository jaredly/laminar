#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
static uint32_t crcBits(uint32_t h) {
    for (int k = 0; k < 8; k++)
        h = (h >> 1) ^ (UINT32_C(0xedb88320) & (UINT32_C(0) - (h & 1)));
    return h;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    uint8_t *v = calloc(n + 1, sizeof(*v));
    if (!v) return 3;
    for (size_t i = 0; i < n; i++) {
        int64_t x;
        if (scanf("%" SCNd64, &x) != 1 || x < 0 || x > 255) return 2;
        v[i] = (uint8_t)x;
    }
    uint32_t digest = 0;
    int64_t total = 0;
    for (size_t r = 0; r < b; r++) {
        uint32_t h = UINT32_C(0xffffffff);
        for (size_t i = 0; i < n; i++)
            h = crcBits(h ^ v[i]);
        digest = ~h;
        total = (total + digest) % 1000000007;
    }
    printf("[%" PRIu32 ",%" PRId64 "]\n", digest, total);
    free(v);
    return 0;
}
