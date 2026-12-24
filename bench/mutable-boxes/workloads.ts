/** Every binding is `mut`, so each list/tree stays owned; scalar reads explicitly use dup. */
export function workload(
    kind: 'list' | 'tree',
    style: 'owned' | 'borrowed',
    size: number,
    rounds: number,
) {
    const list = `
fn build(mut i, mut n, mut acc) {
    if dup(~i) == dup(~n) { acc } else { build(dup(~i) + 1, n, [i, ...acc]) }
}
fn total(mut xs, mut acc) {
    match xs {
        [] -> acc
        mut [h, ...t] -> total(t, acc + h)
    }
}
fn incr(mut xs) {
    match xs {
        [] -> []
        mut [h, ...t] -> [h + 1, ...incr(t)]
    }
}
fn bump(mut ~xs) {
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
type Tree = [Leaf, Node(Int, Tree, Tree)]
fn build(mut d) {
    if dup(~d) == 0 { Tree.Leaf } else { Tree.Node(0, build(dup(~d) - 1), build(d - 1)) }
}
fn total(mut xs) {
    match xs {
        Tree.Leaf -> 0
        mut Tree.Node(h, l, r) -> h + total(l) + total(r)
    }
}
fn incr(mut xs) {
    match xs {
        Tree.Leaf -> Tree.Leaf
        mut Tree.Node(h, l, r) -> Tree.Node(h + 1, incr(l), r)
    }
}
fn bump(mut ~xs) {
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
fn updates(mut r, mut xs) {
    if dup(~r) == 0 { xs } else { updates(r - 1, incr(xs)) }
}
`
            : `
fn updates(mut r, mut ~xs) {
    if dup(~r) == 0 { () } else {
        bump(~xs)
        updates(r - 1, ~xs)
    }
}
`;
    const built = kind === 'list' ? `build(0, ${size}, [])` : `build(${size})`;
    const total = kind === 'list' ? 'total(xs, 0)' : 'total(xs)';
    const source = `${kind === 'list' ? list : tree}\n${update}\n{
    let mut xs = ${style === 'owned' ? `updates(${rounds}, ${built})` : built}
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
