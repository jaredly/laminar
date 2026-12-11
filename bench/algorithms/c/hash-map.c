#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
typedef struct {
    int64_t status, key, value;
} Slot;
typedef struct {
    Slot *slots;
    size_t capacity, count;
} Map;
static size_t find(Map *m, int64_t key) {
    size_t i = (size_t)(key * 17) % m->capacity, tomb = m->capacity;
    for (size_t step = 0; step < m->capacity; step++, i = (i + 1) % m->capacity) {
        Slot s = m->slots[i];
        if (!s.status) return tomb < m->capacity ? tomb : i;
        if (s.status == 1 && s.key == key) return i;
        if (s.status == 2 && tomb == m->capacity) tomb = i;
    }
    return tomb;
}
static void grow(Map *m) {
    Map next = {calloc(m->capacity * 2, sizeof(Slot)), m->capacity * 2, m->count};
    if (!next.slots) exit(3);
    for (size_t i = 0; i < m->capacity; i++)
        if (m->slots[i].status == 1) next.slots[find(&next, m->slots[i].key)] = m->slots[i];
    free(m->slots);
    *m = next;
}
static int64_t operate(Map *m, int64_t code) {
    int64_t op = code % 3, key = code / 3 % 23, value = code / 69;
    if (op == 0 && m->count * 2 >= m->capacity) grow(m);
    size_t at = find(m, key);
    int present = at < m->capacity && m->slots[at].status == 1;
    if (op == 0) {
        if (at == m->capacity) exit(4);
        if (!present) m->count++;
        m->slots[at] = (Slot){1, key, value};
        return value;
    }
    if (!present) return -1;
    int64_t old = m->slots[at].value;
    if (op == 2) {
        m->slots[at] = (Slot){2, 0, 0};
        m->count--;
    }
    return old;
}
int main(void) {
    size_t n, b;
    if (scanf("%zu%zu", &n, &b) != 2 || !b) return 2;
    int64_t *ops = calloc(n + 1, sizeof(*ops)), *out = NULL, total = 0;
    if (!ops) return 3;
    for (size_t i = 0; i < n; i++)
        if (scanf("%" SCNd64, &ops[i]) != 1) return 2;
    for (size_t r = 0; r < b; r++) {
        Map m = {calloc(8, sizeof(Slot)), 8, 0};
        out = calloc(n + 1, sizeof(*out));
        if (!m.slots || !out) return 3;
        for (size_t i = 0; i < n; i++)
            out[i] = operate(&m, ops[i]);
        int64_t d = 0;
        for (size_t i = 0; i < n; i++)
            d = (d * 131 + out[i] + 3) % 1000000007;
        total = (total + d) % 1000000007;
        free(m.slots);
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
