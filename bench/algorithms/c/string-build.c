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
        if (scanf("%" SCNd64, &v[i]) != 1 || v[i] < 0 || v[i] > 1000) return 2;
    // At most four digits and a comma per value.
    size_t capacity = 5 * n + 1;
    char *text = calloc(capacity, 1);
    if (!text) return 3;
    int64_t digest = 0, total = 0;
    for (size_t r = 0; r < b; r++) {
        size_t length = 0;
        for (size_t i = 0; i < n; i++)
            length += (size_t)snprintf(text + length, capacity - length, "%" PRId64 ",", v[i]);
        digest = 0;
        for (size_t i = 0; i < length; i++)
            digest = (digest * 131 + (unsigned char)text[i] + 3) % 1000000007;
        total = (total + digest) % 1000000007;
    }
    printf("[%" PRId64 ",%" PRId64 "]\n", digest, total);
    free(text);
    free(v);
    return 0;
}
