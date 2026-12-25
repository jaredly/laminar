type List<T> = { value: T; next: List<T> } | null;
type Cell<T> = { value: T; next: List<T> };
function map<T, U>(xs: List<T>, f: (value: T) => U): List<U> {
    const start = { next: null as List<U> };
    let end: { next: List<U> } = start;
    for (; xs; xs = xs.next) {
        const cell: Cell<U> = { value: f(xs.value), next: null };
        end.next = cell;
        end = cell;
    }
    return start.next;
}
function filter<T>(xs: List<T>, keep: (value: T) => boolean): List<T> {
    const start = { next: null as List<T> };
    let end: { next: List<T> } = start;
    for (; xs; xs = xs.next)
        if (keep(xs.value)) {
            const cell: Cell<T> = { value: xs.value, next: null };
            end.next = cell;
            end = cell;
        }
    return start.next;
}
function reverse<T>(xs: List<T>): List<T> {
    let out: List<T> = null;
    for (; xs; xs = xs.next) out = { value: xs.value, next: out };
    return out;
}
function fold<T, A>(xs: List<T>, acc: A, f: (acc: A, value: T) => A): A {
    for (; xs; xs = xs.next) acc = f(acc, xs.value);
    return acc;
}
export function kernel(input: ArrayLike<number>) {
    const offset = input.length % 7;
    let xs: List<number> = null;
    for (let i = input.length - 1; i >= 0; i--) xs = { value: input[i], next: xs };
    const kept = filter(
        map(xs, (x) => x * 3 + offset),
        (x) => x % 2 === 0,
    );
    return fold(reverse(kept), 0, (h, x) => (h * 131 + x) % 1000000007);
}
