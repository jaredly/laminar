// Laminar sources for the pointer-lens measurements of docs/done/ts-pointer-lenses-plan.md.
// Shared by test/ts/pointer-lenses.test.ts (small sizes, checked against the reference evaluator)
// and test/ts/measure-pointer-lenses.ts (the plan's sizes, measured and not asserted).

/** Builds `items` on-items, toggles the middle one `toggles` times through a walk over `mut ~List(Item)`, and counts the items that are on. */
export const toggleMiddleSource = (
    items: number,
    toggles: number,
): string => `alias Item = {on: Bool}
fn build(i, mut acc) {
    if i <= 0 { acc } else { build(i - 1, [{on: false}, ...acc]) }
}
fn walk(mut ~xs, i) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            if i == 0 {
                item.on := not dup(~item.on)
                ()
            } else {
                walk(~rest, i - 1)
            }
        }
    }
}
fn repeat(mut ~xs, n) {
    if n <= 0 { () } else {
        walk(~xs, ${Math.floor(items / 2)})
        repeat(~xs, n - 1)
    }
}
fn countOn(~xs, acc) {
    match ~xs {
        [] -> acc
        [item, ...rest] -> countOn(~rest, if dup(~item.on) { acc + 1 } else { acc })
    }
}
{
    let mut xs = build(${items}, [])
    repeat(~xs, ${toggles})
    countOn(~xs, 0)
}
`;

/** The same toggles as `toggleMiddleSource`, made by rebuilding the list from shared values. */
export const rebuildMiddleSource = (
    items: number,
    toggles: number,
): string => `alias Item = {on: Bool}
fn build(i, mut acc) {
    if i <= 0 { acc } else { build(i - 1, [{on: false}, ...acc]) }
}
fn walk(xs, i) {
    match xs {
        [] -> []
        [item, ...rest] -> {
            if i == 0 { [{on: not item.on}, ...rest] } else { [item, ...walk(rest, i - 1)] }
        }
    }
}
fn repeat(xs, n) {
    if n <= 0 { xs } else { repeat(walk(xs, ${Math.floor(items / 2)}), n - 1) }
}
fn countOn(xs, acc) {
    match xs {
        [] -> acc
        [item, ...rest] -> countOn(rest, if item.on { acc + 1 } else { acc })
    }
}
{
    let xs = build(${items}, [])
    countOn(repeat(xs, ${toggles}), 0)
}
`;

/** Builds `items` on-items and reads them through a read-only `~List(Item)` `passes` times, summing the items that are on. */
export const readItemsSource = (items: number, passes: number): string => `alias Item = {on: Bool}
fn build(i, mut acc) {
    if i <= 0 { acc } else { build(i - 1, [{on: true}, ...acc]) }
}
fn countOn(~xs, acc) {
    match ~xs {
        [] -> acc
        [item, ...rest] -> countOn(~rest, if dup(~item.on) { acc + 1 } else { acc })
    }
}
fn readPasses(n, ~xs, acc) {
    if n <= 0 { acc } else { readPasses(n - 1, ~xs, acc + countOn(~xs, 0)) }
}
{
    let xs = build(${items}, [])
    readPasses(${passes}, ~xs, 0)
}
`;

/** Copies the list before each toggle. Returns counts for the original and final copy. */
export const copyThenToggleSource = (items: number, toggles: number): string => {
    const source = toggleMiddleSource(items, toggles);
    const main = `{
    let mut xs = build(${items}, [])
    repeat(~xs, ${toggles})
    countOn(~xs, 0)
}`;
    if (!source.includes(main)) throw Error('Missing toggle program entry');
    return source.replace(
        main,
        `fn copyToggle(xs: List(Item), n) {
    if n <= 0 { xs } else {
        let mut copied = dup(~xs)
        walk(~copied, ${Math.floor(items / 2)})
        copyToggle(copied, n - 1)
    }
}
{
    let xs = build(${items}, [])
    let copied = copyToggle(xs, ${toggles})
    (countOn(~xs, 0), countOn(~copied, 0))
}`,
    );
};
