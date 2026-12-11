#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <assert.h>
static int64_t adler(const int64_t *v, size_t n) {
    int64_t a = 1, b = 0;
    for (size_t i = 0; i < n; i++) {
        a = (a + v[i]) % 65521;
        b = (b + a) % 65521;
    }
    return b * 65536 + a;
}
static int64_t *encode(const int64_t *v, size_t n) {
    int64_t *s = calloc(n + 11, sizeof(*s));
    if (!s) exit(3);
    s[0] = 120;
    s[1] = 1;
    s[2] = 1;
    s[3] = (int64_t)n % 256;
    s[4] = (int64_t)n / 256;
    s[5] = (65535 - (int64_t)n) % 256;
    s[6] = (65535 - (int64_t)n) / 256;
    for (size_t i = 0; i < n; i++)
        s[i + 7] = v[i];
    int64_t d = adler(v, n);
    s[n + 7] = d / 16777216;
    s[n + 8] = d / 65536 % 256;
    s[n + 9] = d / 256 % 256;
    s[n + 10] = d % 256;
    return s;
}
static int64_t *decode(const int64_t *s, size_t len) {
    if (len < 11) return NULL;
    for (size_t i = 0; i < len; i++)
        if (s[i] < 0 || s[i] > 255) return NULL;
    size_t n = (size_t)(s[3] + s[4] * 256);
    int64_t complement = s[5] + s[6] * 256;
    if (s[0] != 120 || s[1] != 1 || s[2] != 1 || (int64_t)n + complement != 65535 || n + 11 != len)
        return NULL;
    int64_t *v = calloc(n + 1, sizeof(*v));
    if (!v) exit(3);
    for (size_t i = 0; i < n; i++)
        v[i] = s[i + 7];
    int64_t d = s[n + 7] * 16777216 + s[n + 8] * 65536 + s[n + 9] * 256 + s[n + 10];
    if (adler(v, n) != d) {
        free(v);
        return NULL;
    }
    return v;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b || n > 65535) return 2;
    int64_t *v = calloc(n + 1, sizeof(*v)), *s = NULL, total = 0;
    if (!v) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &v[i]) != 1 || v[i] < 0 || v[i] > 255) return 2;
    for (size_t r = 0; r < b; r++) {
        s = encode(v, n);
        int64_t *decoded = decode(s, n + 11);
        assert(decoded);
        for (size_t i = 0; i < n; i++)
            assert(decoded[i] == v[i]);
        free(decoded);
        int64_t d = 0;
        for (size_t i = 0; i < n + 11; i++)
            d = (d * 131 + s[i] + 3) % 1000000007;
        total = (total + d) % 1000000007;
        if (r + 1 < b) {
            free(s);
            s = NULL;
        }
    }
    printf("[[");
    for (size_t i = 0; i < n + 11; i++)
        printf("%s%" PRId64, i ? "," : "", s[i]);
    printf("],%" PRId64 "]\n", total);
    free(s);
    free(v);
    return 0;
}
