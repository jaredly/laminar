#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <assert.h>
typedef struct {
    int64_t key, left, right, height;
} Node;
static int64_t h(Node *v, int64_t i) { return i < 0 ? 0 : v[i].height; }
static void update(Node *v, int64_t i) {
    int64_t a = h(v, v[i].left), b = h(v, v[i].right);
    v[i].height = 1 + (a > b ? a : b);
}
static int64_t rl(Node *v, int64_t i) {
    int64_t j = v[i].right;
    v[i].right = v[j].left;
    v[j].left = i;
    update(v, i);
    update(v, j);
    return j;
}
static int64_t rr(Node *v, int64_t i) {
    int64_t j = v[i].left;
    v[i].left = v[j].right;
    v[j].right = i;
    update(v, i);
    update(v, j);
    return j;
}
static int64_t balance(Node *v, int64_t i) {
    update(v, i);
    int64_t l = v[i].left, r = v[i].right, d = h(v, l) - h(v, r);
    if (d > 1) {
        if (h(v, v[l].left) < h(v, v[l].right)) v[i].left = rl(v, l);
        return rr(v, i);
    }
    if (d < -1) {
        if (h(v, v[r].right) < h(v, v[r].left)) v[i].right = rr(v, r);
        return rl(v, i);
    }
    return i;
}
static int64_t insert(Node *v, int64_t i, int64_t k, int64_t *next) {
    if (i < 0) {
        int64_t at = (*next)++;
        v[at] = (Node){k, -1, -1, 1};
        return at;
    }
    if (k == v[i].key) return i;
    if (k < v[i].key)
        v[i].left = insert(v, v[i].left, k, next);
    else
        v[i].right = insert(v, v[i].right, k, next);
    return balance(v, i);
}
static int64_t removeKey(Node *v, int64_t i, int64_t k) {
    if (i < 0) return -1;
    if (k < v[i].key)
        v[i].left = removeKey(v, v[i].left, k);
    else if (k > v[i].key)
        v[i].right = removeKey(v, v[i].right, k);
    else {
        int64_t l = v[i].left, r = v[i].right;
        if (l < 0) return r;
        if (r < 0) return l;
        int64_t j = r;
        while (v[j].left >= 0)
            j = v[j].left;
        v[i].key = v[j].key;
        v[i].right = removeKey(v, r, v[j].key);
    }
    return balance(v, i);
}
static int contains(Node *v, int64_t i, int64_t k) {
    while (i >= 0) {
        if (k == v[i].key) return 1;
        i = k < v[i].key ? v[i].left : v[i].right;
    }
    return 0;
}
static int64_t audit(Node *v, int64_t i, int64_t low, int64_t high, size_t depth, size_t n) {
    assert(depth <= n);
    if (i < 0) return 0;
    assert((size_t)i < n);
    assert(v[i].key > low && v[i].key < high);
    int64_t a = audit(v, v[i].left, low, v[i].key, depth + 1, n),
            b = audit(v, v[i].right, v[i].key, high, depth + 1, n);
    assert(a - b <= 1 && b - a <= 1);
    int64_t ht = 1 + (a > b ? a : b);
    assert(v[i].height == ht);
    return ht;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *ops = calloc(n + 1, sizeof(*ops)), *out = NULL, total = 0;
    if (!ops) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &ops[i]) != 1) return 2;
    for (size_t r = 0; r < b; r++) {
        Node *v = calloc(n + 1, sizeof(*v));
        out = calloc(n + 1, sizeof(*out));
        int64_t root = -1, next = 0;
        if (!v || !out) return 3;
        for (size_t i = 0; i < n; i++) {
            int64_t k = ops[i] / 3 % 97;
            out[i] = contains(v, root, k);
            if (ops[i] % 3 == 0)
                root = insert(v, root, k, &next);
            else if (ops[i] % 3 == 2)
                root = removeKey(v, root, k);
            (void)audit(v, root, -1, 97, 0, n);
        }
        int64_t d = 0;
        for (size_t i = 0; i < n; i++)
            d = (d * 131 + out[i] + 3) % 1000000007;
        total = (total + d) % 1000000007;
        free(v);
        if (r + 1 < b) {
            free(out);
            out = NULL;
        }
    }
    printf("[[");
    for (size_t i = 0; i < n; i++)
        printf("%s%" PRId64, i ? "," : "", out[i]);
    printf("],%" PRId64 "]\n", total);
    free(out);
    free(ops);
    return 0;
}
