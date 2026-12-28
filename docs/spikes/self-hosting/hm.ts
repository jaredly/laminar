type E =
    | { k: 'lit'; v: number }
    | { k: 'var'; v: number }
    | { k: 'lam'; b: E }
    | { k: 'app' | 'add'; l: E; r: E };
type T = { k: 'int' } | { k: 'v'; n: number } | { k: 'fn'; a: T; b: T };
type Env = { t: T; next: Env } | null;
const INT: T = { k: 'int' };
const gen = (d: number, s: number): E =>
    d === 0
        ? s % 3 === 0
            ? { k: 'lit', v: s }
            : { k: 'var', v: s % 2 }
        : s % 4 === 0
          ? {
                k: 'app',
                l: { k: 'lam', b: gen(d - 1, (s * 7 + 1) % 1009) },
                r: gen(d - 1, (s * 5 + 3) % 1009),
            }
          : { k: 'add', l: gen(d - 1, (s * 3 + 1) % 1009), r: gen(d - 1, (s * 11 + 5) % 1009) };
let S: (T | undefined)[] = [],
    next = 0;
const nth = (e: Env, n: number): T => {
    for (;;) {
        if (!e) return INT;
        if (n === 0) return e.t;
        e = e.next;
        n--;
    }
};
const res = (t: T): T => {
    while (t.k === 'v') {
        const x = S[t.n];
        if (!x) return t;
        t = x;
    }
    return t;
};
const occ = (n: number, t0: T): boolean => {
    const t = res(t0);
    return t.k === 'int' ? false : t.k === 'v' ? t.n === n : occ(n, t.a) || occ(n, t.b);
};
const bind = (n: number, t: T) => {
    if (occ(n, t)) throw new Error('occurs');
    S[n] = t;
};
const uni = (a: T, b: T): void => {
    const x = res(a),
        y = res(b);
    if (x.k === 'int' && y.k === 'int') return;
    if (x.k === 'v') {
        if (y.k === 'v' && y.n === x.n) return;
        return bind(x.n, y);
    }
    if (y.k === 'v') return bind(y.n, x);
    if (x.k === 'fn' && y.k === 'fn') {
        uni(x.a, y.a);
        uni(x.b, y.b);
        return;
    }
    throw new Error('mismatch');
};
const inf = (e: E, env: Env): T => {
    switch (e.k) {
        case 'lit':
            return INT;
        case 'var':
            return nth(env, e.v);
        case 'lam': {
            const a: T = { k: 'v', n: next++ };
            return { k: 'fn', a, b: inf(e.b, { t: a, next: env }) };
        }
        case 'app': {
            const f = inf(e.l, env),
                x = inf(e.r, env);
            const r: T = { k: 'v', n: next++ };
            uni(f, { k: 'fn', a: x, b: r });
            return r;
        }
        case 'add':
            uni(inf(e.l, env), INT);
            uni(inf(e.r, env), INT);
            return INT;
    }
};
const show = (t0: T): number => {
    const t = res(t0);
    return t.k === 'int' ? 1 : t.k === 'v' ? 2 + t.n : (show(t.a) * 31 + show(t.b)) % 1000007;
};
let acc = 0;
for (let n = Number(process.argv[2]); n >= 1; n--) {
    const e = gen(16, n);
    S = new Array(200000).fill(undefined);
    next = 0;
    const t = inf(e, null);
    acc = (acc * 31 + show(t) + next) % 1000007;
}
console.log(acc);
