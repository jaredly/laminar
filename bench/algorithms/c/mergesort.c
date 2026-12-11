#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
typedef struct {
    int64_t key, position;
} Item;
static void sort(Item *a, Item *scratch, size_t n) {
    for (size_t w = 1; w < n; w *= 2) {
        for (size_t start = 0; start < n; start += 2 * w) {
            size_t mid = start + w < n ? start + w : n, end = start + 2 * w < n ? start + 2 * w : n;
            size_t i = start, j = mid;
            for (size_t k = start; k < end; k++)
                scratch[k] = (i < mid && (j == end || a[i].key <= a[j].key)) ? a[i++] : a[j++];
            for (size_t k = start; k < end; k++)
                a[k] = scratch[k];
        }
    }
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || b == 0) return 2;
    int64_t *v = calloc(n + 1, sizeof(*v));
    if (!v) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &v[i]) != 1) return 2;
    int64_t total = 0;
    Item *a = NULL;
    for (size_t repeat = 0; repeat < b; repeat++) {
        a = calloc(n + 1, sizeof(*a));
        Item *s = calloc(n + 1, sizeof(*s));
        if (!a || !s) return 3;
        for (size_t i = 0; i < n; i++)
            a[i] = (Item){v[i], (int64_t)i};
        sort(a, s, n);
        free(s);
        int64_t d = 0;
        for (size_t i = 0; i < n; i++)
            d = (d * 131 + a[i].key * 17 + a[i].position) % 1000000007;
        total = (total + d) % 1000000007;
        if (repeat + 1 < b) {
            free(a);
            a = NULL;
        }
    }
    printf("[[");
    for (size_t i = 0; i < n; i++)
        printf("%s[%" PRId64 ",%" PRId64 "]", i ? "," : "", a[i].key, a[i].position);
    printf("],%" PRId64 "]\n", total);
    free(a);
    free(v);
    return 0;
}
