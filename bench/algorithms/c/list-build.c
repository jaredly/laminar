#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
struct node {
    int64_t value;
    struct node *next;
};
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *v = calloc(n + 1, sizeof(*v));
    if (!v) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &v[i]) != 1 || v[i] < 0 || v[i] > 1000) return 2;
    int64_t digest = 0, total = 0;
    for (size_t r = 0; r < b; r++) {
        struct node *head = NULL;
        for (size_t i = 0; i < n; i++) {
            struct node *p = malloc(sizeof *p);
            if (!p) return 3;
            p->value = v[i];
            p->next = head;
            head = p;
        }
        digest = 0;
        for (struct node *p = head; p; p = p->next)
            digest = (digest * 131 + p->value + 3) % 1000000007;
        while (head) {
            struct node *next = head->next;
            free(head);
            head = next;
        }
        total = (total + digest) % 1000000007;
    }
    printf("[%" PRId64 ",%" PRId64 "]\n", digest, total);
    free(v);
    return 0;
}
