/** Caller demands select concrete endpoint contracts before variants are interned. */
export const demandSamples = [
    {
        name: 'demand callable ordinary exchange',
        source: 'fn exchange(mut new, mut ~x) {x := new}\n{let mut v = 3\n let mut f = fn () v\n let mut w = 7\n let mut old = exchange(fn () w, ~f)\n (old(), f())}',
        expected: [3, 7],
    },
    {
        name: 'demand callable projected result',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut p = (fn () 3, 4)\n let mut v = (7, 8)\n let mut old = first(~p) := fn () {let mut (a, b) = v\n a + b}\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 15, 4],
    },
    {
        name: 'demand callable scattered parameter',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut f = fn () 3\n let mut n = 4\n let mut old = first(~(f, n)) := fn () 7\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable nested forwarding',
        source: 'fn first(mut ~(x, y)) ~x\nfn relay(mut ~p) ~first(~p)\n{let mut p = (fn () 3, 4)\n let mut old = relay(~p) := fn () 7\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable distinct replacement variants',
        source: `fn make(mut v) {fn () v}
fn finish(mut ~x) ~{{lens finalFocus <- x\nx := finalFocus\n{let mut installed = x := fn () 9
 installed()
 ()}}}
{let mut f = make(3)
 let mut g = make(4)
 let mut old = finish(~f) := fn () 7
 let mut other = finish(~g) := fn () 8
 (old(), other(), f(), g())}`,
        expected: [3, 4, 9, 9],
    },
    {
        name: 'demand callable factory replacement',
        source: 'fn make(mut v) {fn () v}\nfn first(mut ~(x, y)) ~x\n{let mut p = (make(3), 4)\n let mut old = first(~p) := make(7)\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable unused extracted and replacement',
        source: 'fn exchange(mut new, mut ~x) {x := new}\n{let mut v = 3\n let mut f = fn () v\n let mut w = 7\n let mut old = exchange(fn () w, ~f)\n 9}',
        expected: 9,
    },
    {
        name: 'demand callable branch replacement',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut p = (fn () 3, 4)\n let mut w = 5\n let mut old = first(~p) := match true {true -> fn () 7\n false -> fn () w}\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable scope replacement',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut p = (fn () 3, 4)\n let mut old = first(~p) := {let mut w = 5\n fn () w}\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 5, 4],
    },
    {
        name: 'demand callable replacement from focus call',
        source: 'fn first(mut ~(x, y)) ~x\nfn ex(mut new, mut ~x) {x := new}\n{let mut p = (fn () 3, 4)\n let mut f = fn () 1\n let mut old = first(~p) := ex(fn () 9, ~f)\n let mut (g, n) = p\n (old(), g(), n, f())}',
        expected: [3, 1, 4, 9],
    },
    {
        name: 'demand callable persistent result alias',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut p = (fn () 3, 4)\n let mut r = {let l = ~first(~p)\n let mut old = l := fn () 7\n old()}\n let mut (f, n) = p\n (r, f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable unused result alias',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut p = (fn () 3, 4)\n {let l = ~first(~p)\n ()}\n let mut (f, n) = p\n (f(), n)}',
        expected: [3, 4],
    },
    {
        name: 'demand callable setup effect before result',
        source: 'fn pre(mut ~x) ~{let mut old = x := fn () 5\n x}\n{let mut f = fn () 3\n let mut old = pre(~f) := fn () 7\n (old(), f())}',
        expected: [5, 7],
    },
    {
        name: 'demand callable private result backing',
        source: 'fn temp() ~{lens v <- fn () 1\n v}\n{let mut old = temp() := fn () 8\n old()}',
        expected: 1,
    },
    {
        name: 'demand callable private captured backing',
        source: 'fn temp(mut n) ~{lens v <- fn () n\n v}\n{let mut old = temp(5) := fn () 8\n old()}',
        expected: 5,
    },
    {
        name: 'demand callable private redirect',
        source: 'fn redirect(mut ~dst) ~{lens v <- fn () 0\n {let mut old = dst := v\n ()}}\n{let mut f = fn () 3\n let mut old = redirect(~f) := fn () 7\n (old(), f())}',
        expected: [0, 7],
    },
    {
        name: 'demand callable private redirect alias',
        source: 'fn redirect(mut ~dst) ~{lens v <- fn () 0\n {let mut old = dst := v\n ()}}\n{let mut f = fn () 3\n let mut r = {let l = ~redirect(~f)\n let mut o = l := fn () 7\n o()}\n (r, f())}',
        expected: [0, 7],
    },
    {
        name: 'demand callable result consumed by focus call',
        source: 'fn first(mut ~(x, y)) ~x\nfn ex(mut new, mut ~x) {x := new}\n{let mut p = (fn () 3, 4)\n let mut old = ex(fn () 7, ~first(~p))\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable result forwarded into returning call',
        source: 'fn first(mut ~(x, y)) ~x\nfn id(mut ~x) ~x\n{let mut p = (fn () 3, 4)\n let mut old = id(~first(~p)) := fn () 7\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable joined alias replacement',
        source: 'fn first(mut ~(x, y)) ~x\n{let mut p = (fn () 3, 4)\n let mut w = 5\n {let l = ~first(~p)\n match true {true -> {let mut o = l := fn () 7\n ()}\n false -> {let mut o = l := fn () w\n ()}}}\n let mut (f, n) = p\n (f(), n)}',
        expected: [7, 4],
    },
    {
        name: 'demand callable forwarded private result',
        source: 'fn temp() ~{lens v <- fn () 1\n v}\nfn relay() ~temp()\n{let mut old = relay() := fn () 8\n old()}',
        expected: 1,
    },
    {
        name: 'demand callable closure callee',
        source: '{let mut k = fn () 2\n let mut first = fn (mut ~(x, y)) ~{{lens finalFocus <- x\nx := finalFocus\n{let mut i = k()\n ()}}}\n let mut p = (fn () 3, 4)\n let mut old = first(~p) := fn () 7\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable recursive exchange',
        source: 'fn ex(mut k, mut new, mut ~x) {match k {0 -> x := new\n mut j -> ex(j - 1, new, ~x)}}\n{let mut f = fn () 3\n let mut old = ex(2, fn () 7, ~f)\n (old(), f())}',
        expected: [3, 7],
    },
    {
        name: 'demand callable recursive scattered descent',
        source: 'fn ex(mut k, mut new, mut ~(x, y)) {match k {0 -> x := new\n mut j -> ex(j - 1, new, ~(x, y))}}\n{let mut p = (fn () 3, 4)\n let mut old = ex(3, fn () 7, ~p)\n let mut (f, n) = p\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'demand callable recursive data result',
        source: 'fn ex(mut k, mut new, mut ~x) {match k {0 -> {let mut o = x := new\n 1}\n mut j -> 1 + ex(j - 1, new, ~x)}}\n{let mut f = fn () 3\n let mut n = ex(2, fn () 7, ~f)\n (n, f())}',
        expected: [3, 7],
    },
    {
        name: 'demand callable recursive changing input',
        source: 'fn ex(mut k, mut ~x) {match k {0 -> x := fn () 1\n mut j -> {let mut o = x := fn () 9\n ex(j - 1, ~x)}}}\n{let mut f = fn () 3\n let mut old = ex(2, ~f)\n (old(), f())}',
        expected: [9, 1],
    },
    {
        name: 'demand callable dispatch common contract',
        source: 'fn ex1(mut new, mut ~x) {x := new}\nfn ex2(mut new, mut ~x) {x := new}\n{let mut f = fn () 3\n let mut e = match true {true -> ex1\n false -> ex2}\n let mut old = e(fn () 7, ~f)\n (old(), f())}',
        expected: [3, 7],
    },
    {
        name: 'demand callable dispatch closure alternative',
        source: 'fn ex1(mut new, mut ~x) {x := new}\n{let mut f = fn () 3\n let mut k = 5\n let mut e = match false {true -> ex1\n false -> fn (mut new, mut ~x) {let mut z = k\n x := new}}\n let mut old = e(fn () 7, ~f)\n (old(), f())}',
        expected: [3, 7],
    },
    {
        name: 'demand callable dispatch joined contract',
        source: 'fn ex1(mut new, mut ~x) {x := new}\nfn ex2(mut new, mut ~x) {let mut o = x := fn () 9\n new}\n{let mut f = fn () 3\n let mut e = match true {true -> ex1\n false -> ex2}\n let mut old = e(fn () 7, ~f)\n (old(), f())}',
        expected: [3, 7],
    },
    {
        name: 'demand callable dispatch joined contract other arm',
        source: 'fn ex1(mut new, mut ~x) {x := new}\nfn ex2(mut new, mut ~x) {let mut o = x := fn () 9\n new}\n{let mut f = fn () 3\n let mut e = match false {true -> ex1\n false -> ex2}\n let mut old = e(fn () 7, ~f)\n (old(), f())}',
        expected: [7, 9],
    },
    {
        name: 'demand callable dispatch joined captured contract',
        source: 'fn ex1(mut new, mut ~x) {x := new}\nfn ex2(mut new, mut ~x) {let mut o = x := fn () 9\n new}\n{let mut f = fn () 3\n let mut k = 40\n let mut e = match false {true -> ex1\n false -> ex2}\n let mut old = e(fn () k, ~f)\n (old(), f())}',
        expected: [40, 9],
    },
    {
        name: 'demand callable dispatch joined aggregate contract',
        source: 'fn ex1(mut new, mut ~x) {x := new}\nfn ex2(mut new, mut ~x) {let mut o = x := (fn () 9, 1)\n new}\n{let mut f = (fn () 3, 0)\n let mut e = match false {true -> ex1\n false -> ex2}\n let mut old = e((fn () 7, 2), ~f)\n let mut (g, n) = f\n let mut (h, m) = old\n (h(), m, g(), n)}',
        expected: [7, 2, 9, 1],
    },
    {
        name: 'demand callable dispatch converts entry tables',
        source: 'fn ex1(mut new, mut ~x) {x := new}\nfn ex2(mut new, mut ~x) {let mut o = x := fn (mut h) {let mut r = h()\n r + 100}\n new}\n{let mut f = fn (mut h) {let mut r = h()\n r + 10}\n let mut e = match true {true -> ex1\n false -> ex2}\n let mut old = e(fn (mut h) {let mut r = h()\n r + 1000}, ~f)\n (old(fn () 2), f(fn () 1))}',
        expected: [12, 1001],
    },
];
