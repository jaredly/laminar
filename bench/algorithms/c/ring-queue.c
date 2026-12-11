#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
typedef struct {
    int64_t *buf;
    size_t head, count, capacity;
} Queue;
static void push(Queue *q, int64_t value) {
    if (q->count == q->capacity) {
        size_t cap = q->capacity * 2;
        int64_t *next = calloc(cap, sizeof(*next));
        if (!next) exit(3);
        for (size_t i = 0; i < q->count; i++)
            next[i] = q->buf[(q->head + i) % q->capacity];
        free(q->buf);
        q->buf = next;
        q->head = 0;
        q->capacity = cap;
    }
    q->buf[(q->head + q->count) % q->capacity] = value;
    q->count++;
}
static int64_t pop(Queue *q) {
    if (!q->count) return -1;
    int64_t v = q->buf[q->head];
    q->head = (q->head + 1) % q->capacity;
    q->count--;
    return v;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || b == 0) return 2;
    int64_t *ops = calloc(n + 1, sizeof(*ops)), *out = NULL, total = 0;
    if (!ops) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &ops[i]) != 1) return 2;
    for (size_t repeat = 0; repeat < b; repeat++) {
        Queue q = {calloc(2, sizeof(int64_t)), 0, 0, 2};
        out = calloc(n + 1, sizeof(*out));
        if (!q.buf || !out) return 3;
        for (size_t i = 0; i < n; i++)
            out[i] = ops[i] < 0 ? pop(&q) : (push(&q, ops[i]), -2);
        int64_t d = 0;
        for (size_t i = 0; i < n; i++)
            d = (d * 131 + out[i] + 3) % 1000000007;
        total = (total + d) % 1000000007;
        free(q.buf);
        if (repeat + 1 < b) {
            free(out);
            out = NULL;
        }
    }
    printf("[[");
    for (size_t i = 0; i < n; i++)
        printf("%s%" PRId64, i ? "," : "", out[i]);
    printf("],%" PRId64 "]\n", total);
    free(ops);
    free(out);
    return 0;
}
