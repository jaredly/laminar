/** Pure mode keeps every list/tree owned; scalar reads explicitly use dup. */
export function workload(
    kind: 'list' | 'tree',
    style: 'owned' | 'borrowed',
    size: number,
    rounds: number,
) {
    const list = `
fn build(i, n, acc) {
    if dup(~i) == dup(~n) then acc else build(dup(~i) + 1, n, [i, ...acc])
}
fn total(xs, acc) {
    match xs {
        [] -> acc
        [h, ...t] -> total(t, acc + h)
    }
}
fn incr(xs) {
    match xs {
        [] -> []
        [h, ...t] -> [h + 1, ...incr(t)]
    }
}
fn bump(~xs) {
    match ~xs {
        [] -> ()
        [h, ...t] -> {
            h := h + 1
            bump(~t)
        }
    }
}
`;
    const tree = `
type Tree := [Leaf, Node(Int, Tree, Tree)]
fn build(d) {
    if dup(~d) == 0 then Tree.Leaf else Tree.Node(0, build(dup(~d) - 1), build(d - 1))
}
fn total(xs) {
    match xs {
        Tree.Leaf -> 0
        Tree.Node(h, l, r) -> h + total(l) + total(r)
    }
}
fn incr(xs) {
    match xs {
        Tree.Leaf -> Tree.Leaf
        Tree.Node(h, l, r) -> Tree.Node(h + 1, incr(l), r)
    }
}
fn bump(~xs) {
    match ~xs {
        Tree.Leaf -> ()
        Tree.Node(h, l, r) -> {
            h := h + 1
            bump(~l)
        }
    }
}
`;
    const update =
        style === 'owned'
            ? `
fn updates(r, xs) {
    if dup(~r) == 0 then xs else updates(r - 1, incr(xs))
}
`
            : `
fn updates(r, ~xs) {
    if dup(~r) == 0 then () else {
        bump(~xs)
        updates(r - 1, ~xs)
    }
}
`;
    const built = kind === 'list' ? `build(0, ${size}, [])` : `build(${size})`;
    const total = kind === 'list' ? 'total(xs, 0)' : 'total(xs)';
    const source = `// laminar: pure\n${kind === 'list' ? list : tree}\n${update}\n{
    let xs = ${style === 'owned' ? `updates(${rounds}, ${built})` : built}
    ${style === 'borrowed' ? `updates(${rounds}, ~xs)` : ''}
    ${total}
}
`;
    return {
        source,
        expected: kind === 'list' ? (size * (size - 1)) / 2 + rounds * size : rounds * size,
        nodes: kind === 'list' ? size : 2 ** size - 1,
        visits: size * rounds,
    };
}
