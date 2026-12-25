#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
typedef struct Node {
    struct Node *next;
    int64_t value;
} Node;
typedef int64_t Map(int64_t, int64_t);
static Node *cons(int64_t value, Node *next) {
    Node *node = malloc(sizeof(*node));
    if (!node) exit(3);
    *node = (Node){next, value};
    return node;
}
static void drop(Node *xs) {
    while (xs) {
        Node *next = xs->next;
        free(xs);
        xs = next;
    }
}
static Node *map(const Node *xs, Map *f, int64_t captured) {
    Node *head = NULL, **end = &head;
    for (; xs; xs = xs->next, end = &(*end)->next)
        *end = cons(f(xs->value, captured), NULL);
    return head;
}
static Node *filter(const Node *xs, Map *keep) {
    Node *head = NULL, **end = &head;
    for (; xs; xs = xs->next)
        if (keep(xs->value, 0)) {
            *end = cons(xs->value, NULL);
            end = &(*end)->next;
        }
    return head;
}
static Node *reverse(const Node *xs) {
    Node *head = NULL;
    for (; xs; xs = xs->next)
        head = cons(xs->value, head);
    return head;
}
static int64_t fold(const Node *xs, Map *f) {
    int64_t acc = 0;
    for (; xs; xs = xs->next)
        acc = f(acc, xs->value);
    return acc;
}
static int64_t scale(int64_t x, int64_t offset) { return x * 3 + offset; }
static int64_t even(int64_t x, int64_t unused) {
    (void)unused;
    return x % 2 == 0;
}
static int64_t hash(int64_t h, int64_t x) { return (h * 131 + x) % 1000000007; }
static int64_t kernel(const int64_t *v, size_t n) {
    Node *xs = NULL;
    for (size_t i = n; i-- > 0;)
        xs = cons(v[i], xs);
    Node *mapped = map(xs, scale, (int64_t)(n % 7));
    Node *kept = filter(mapped, even);
    Node *reversed = reverse(kept);
    int64_t result = fold(reversed, hash);
    drop(xs);
    drop(mapped);
    drop(kept);
    drop(reversed);
    return result;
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
