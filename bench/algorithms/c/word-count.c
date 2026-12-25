#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <string.h>
typedef struct Entry {
    struct Entry *next;
    int64_t count;
    char word[];
} Entry;
static void kernel(const int64_t *v, size_t n, int64_t *out) {
    Entry *head = NULL;
    for (size_t i = 0; i < n; i++) {
        char word[32];
        size_t size = (size_t)snprintf(word, sizeof(word), "item-%" PRId64, v[i] % 32) + 1;
        Entry **at = &head;
        while (*at && strcmp((*at)->word, word) != 0)
            at = &(*at)->next;
        if (!*at) {
            *at = malloc(sizeof(Entry) + size);
            if (!*at) exit(3);
            (*at)->next = NULL;
            (*at)->count = 0;
            memcpy((*at)->word, word, size);
        }
        out[i] = ++(*at)->count;
    }
    while (head) {
        Entry *next = head->next;
        free(head);
        head = next;
    }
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
