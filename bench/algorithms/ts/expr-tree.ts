type Expr =
    | { kind: 'num'; n: number }
    | { kind: 'neg'; a: Expr }
    | { kind: 'add' | 'mul'; a: Expr; b: Expr };
function build(input: ArrayLike<number>, lo: number, hi: number): Expr {
    const width = hi - lo;
    if (width === 0) return { kind: 'num', n: 0 };
    if (width === 1) return { kind: 'num', n: input[lo] % 10 };
    const mid = lo + (width >> 1);
    const a = build(input, lo, mid);
    const b = build(input, mid, hi);
    if (width % 3 === 0) return { kind: 'mul', a, b };
    const sum: Expr = { kind: 'add', a, b };
    return width % 3 === 1 ? sum : { kind: 'neg', a: sum };
}
const zero = (e: Expr) => e.kind === 'num' && e.n === 0;
function simplify(e: Expr): Expr {
    if (e.kind === 'num') return { kind: 'num', n: e.n };
    const a = simplify(e.a);
    if (e.kind === 'neg') return a.kind === 'neg' ? a.a : { kind: 'neg', a };
    const b = simplify(e.b);
    if (e.kind === 'add') return zero(a) ? b : zero(b) ? a : { kind: 'add', a, b };
    return zero(a) || zero(b) ? { kind: 'num', n: 0 } : { kind: 'mul', a, b };
}
function evaluate(e: Expr): number {
    switch (e.kind) {
        case 'num':
            return e.n;
        case 'neg':
            return (1009 - evaluate(e.a)) % 1009;
        case 'add':
            return (evaluate(e.a) + evaluate(e.b)) % 1009;
        case 'mul':
            return (evaluate(e.a) * evaluate(e.b)) % 1009;
    }
}
function nodes(e: Expr): number {
    if (e.kind === 'num') return 1;
    return 1 + nodes(e.a) + (e.kind === 'neg' ? 0 : nodes(e.b));
}
export function kernel(input: ArrayLike<number>) {
    const e = simplify(build(input, 0, input.length));
    return (evaluate(e) * 4096 + nodes(e)) % 1000000007;
}
