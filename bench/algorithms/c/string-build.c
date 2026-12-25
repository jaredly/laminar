#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <string.h>
static int64_t kernel(const int64_t *v, size_t n) {
    size_t length = 0, capacity = 16;
    char *text = malloc(capacity);
    if (!text) exit(3);
    for (size_t i = 0; i < n; i++) {
        char part[24];
        size_t size = (size_t)snprintf(part, sizeof(part), "%" PRId64 ",", v[i]);
        if (length + size > capacity) {
            while (length + size > capacity)
                capacity *= 2;
            char *grown = realloc(text, capacity);
            if (!grown) exit(3);
            text = grown;
        }
        memcpy(text + length, part, size);
        length += size;
    }
    int64_t h = 0;
    for (size_t i = 0; i < length; i++)
        h = (h * 131 + (unsigned char)text[i]) % 1000000007;
    free(text);
    return h;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *v = calloc(n + 1, sizeof(*v)), total = 0;
    if (!v) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &v[i]) != 1) return 2;
    int64_t result = 0;
    for (size_t r = 0; r < b; r++) {
        result = kernel(v, n);
        total = (total + result) % 1000000007;
    }
    printf("[%" PRId64 ",%" PRId64 "]\n", result, total);
    free(v);
    return 0;
}
