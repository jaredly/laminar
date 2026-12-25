#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
typedef enum { NUM, ADD, MUL, NEG } Kind;
typedef struct Expr {
    Kind kind;
    int64_t n;
    struct Expr *a, *b;
} Expr;
static Expr *make(Kind kind, int64_t n, Expr *a, Expr *b) {
    Expr *e = malloc(sizeof(*e));
    if (!e) exit(3);
    *e = (Expr){kind, n, a, b};
    return e;
}
static void drop(Expr *e) {
    if (!e) return;
    drop(e->a);
    drop(e->b);
    free(e);
}
static Expr *build(const int64_t *v, size_t width) {
    if (width < 2) return make(NUM, width ? v[0] % 10 : 0, NULL, NULL);
    size_t mid = width / 2;
    Expr *a = build(v, mid), *b = build(v + mid, width - mid);
    if (width % 3 == 0) return make(MUL, 0, a, b);
    Expr *sum = make(ADD, 0, a, b);
    return width % 3 == 1 ? sum : make(NEG, 0, sum, NULL);
}
static int zero(const Expr *e) { return e->kind == NUM && e->n == 0; }
static Expr *simplify(const Expr *e) {
    if (e->kind == NUM) return make(NUM, e->n, NULL, NULL);
    Expr *a = simplify(e->a);
    if (e->kind == NEG) {
        if (a->kind != NEG) return make(NEG, 0, a, NULL);
        Expr *inner = a->a;
        free(a);
        return inner;
    }
    Expr *b = simplify(e->b);
    if (e->kind == ADD && zero(a)) {
        drop(a);
        return b;
    }
    if (e->kind == ADD && zero(b)) {
        drop(b);
        return a;
    }
    if (e->kind == MUL && (zero(a) || zero(b))) {
        drop(a);
        drop(b);
        return make(NUM, 0, NULL, NULL);
    }
    return make(e->kind, 0, a, b);
}
static int64_t eval(const Expr *e) {
    switch (e->kind) {
    case NUM:
        return e->n;
    case NEG:
        return (1009 - eval(e->a)) % 1009;
    case ADD:
        return (eval(e->a) + eval(e->b)) % 1009;
    case MUL:
        return eval(e->a) * eval(e->b) % 1009;
    }
    exit(4);
}
static int64_t nodes(const Expr *e) { return e ? 1 + nodes(e->a) + nodes(e->b) : 0; }
static int64_t kernel(const int64_t *v, size_t n) {
    Expr *source = build(v, n), *e = simplify(source);
    int64_t result = (eval(e) * 4096 + nodes(e)) % 1000000007;
    drop(source);
    drop(e);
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
