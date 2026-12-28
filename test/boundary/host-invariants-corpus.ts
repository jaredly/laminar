// The program behind `host-invariants.test.ts`, and the same steps as Laminar code for the reference
// evaluator. Each scenario follows one or more rules of `docs/host-invariants.md`.

/** Code that the C and Go hosts call directly, and the reference scenarios call too. */
export const DEFINITIONS = `type Tree = [Leaf, Node(Tree, Int, Tree)]
type State = {cells: Vector(Int), count: Int, items: List(Int), name: String, tree: Tree}

made :: (Int) => State
fn made(n) {
    {cells: [:dup(n), dup(n + 1):], count: n, items: [n, n + 1, n + 2], name: "s\${n}", tree: Node(Leaf, n, Node(Leaf, n + 1, Leaf))}
}

fresh :: (Int) => mut State
fn fresh(n) { dup(made(n)) }

sameState :: (State) => State
fn sameState(s) { s }

total :: (List(Int)) => Int
fn total(xs) {
    match xs {
        [] -> 0
        [h, ...t] -> h + total(t)
    }
}

sum :: (Tree) => Int
fn sum(tree) {
    match tree {
        Leaf -> 0
        Node(left, n, right) -> sum(left) + n + sum(right)
    }
}

show :: (State) => String
fn show(s) { "\${s.count} \${total(s.items)} \${s.name} \${sum(s.tree)}" }

const table = [1, 2, 3]
constant :: () => List(Int)
fn constant() { table }

bumpList :: (mut ~List(Int)) => ()
fn bumpList(mut ~xs) {
    match ~xs {
        [] -> ()
        [h, ...t] -> {
            h := h + 1
            bumpList(~t)
        }
    }
}

bumpTree :: (mut ~Tree) => ()
fn bumpTree(mut ~tree) {
    match ~tree {
        Leaf -> ()
        Node(left, n, right) -> {
            n := n + 1
            bumpTree(~left)
            bumpTree(~right)
        }
    }
}

step :: (mut ~State, Int) => ()
fn step(mut ~s, by) {
    s.count := s.count + by
    bumpList(~s.items)
    bumpTree(~s.tree)
}

renew :: (mut ~State, Int) => ()
fn renew(mut ~s, n) {
    s := fresh(n)
    ()
}

stop :: (mut ~State, Int) ={[Stop(Int)]}> ()
fn stop(mut ~s, by) {
    step(~s, by)
    throw Stop(by)
}

prepend :: (mut State, Int) => mut State
fn prepend(mut s, n) {
    s.items := [dup(n), ...s.items]
    s
}

rest :: (mut List(Int)) => mut List(Int)
fn rest(mut xs) {
    match xs {
        mut [] -> []
        mut [_, ...t] -> t
    }
}

once :: (Int) => mut once () ={![]}> String
fn once(n) {
    let mut s = fresh(n)
    fn () { show(s) }
}

adder :: (State) => (Int) ={![]}> Int
fn adder(s) { fn (n) { n + total(s.items) } }

runOnce :: (mut once () ={![]}> String) => String
fn runOnce(mut f) { f() }

runAdder :: ((Int) ={![]}> Int, Int) => Int
fn runAdder(f, n) { f(n) }
`;

/** Each scenario, as a block that gives what the hosts print for it. */
export const SCENARIOS: Readonly<Record<string, string>> = {
    // One hold for each kept copy: a shared result, kept twice, outlives the first of its holders.
    holds: `{
        let a = made(3)
        let b = sameState(a)
        "\${show(a)}, \${show(b)}"
    }`,
    // An owned argument is given away, and an owned result comes back.
    gives: `{
        let mut s = fresh(3)
        let mut longer = prepend(s, 10)
        show(longer)
    }`,
    // The host's own copy keeps what a lent value no longer has.
    writes: `{
        let before = made(3)
        let mut s = dup(before)
        s.count := 100
        step(~s, 5)
        step(~s, 5)
        "\${show(before)}, \${show(s)}"
    }`,
    // A shared result may be one of the program's constants, which are never the host's to write.
    constants: `{
        let mut xs = dup(constant())
        bumpList(~xs)
        "\${total(constant())} \${total(xs)}"
    }`,
    replaces: `{
        let mut s = fresh(3)
        renew(~s, 20)
        step(~s, 1)
        show(s)
    }`,
    // A declared error ends the call as a result does: what was written stays, and is whole.
    throws: `{
        let mut s = fresh(3)
        let by = try { stop(~s, 5)
          0 } catch { Stop(n) -> n }
        step(~s, 1)
        "\${by} \${show(s)}"
    }`,
    // Two instances, whose values never meet.
    instances: `{
        "\${show(made(1))}, \${show(made(2))}"
    }`,
    // After a fault the host still reads what it held apart from what it lent.
    faults: `{
        let kept = made(3)
        show(kept)
    }`,
    // Copied out before the instance was destroyed.
    ends: `{
        let s = made(6)
        s.name
    }`,
    functions: `{
        let s = made(3)
        let f = adder(s)
        let mut g = once(4)
        "\${f(1)} \${f(2)} \${g()}"
    }`,
};

/** A hosted operation, which the scenario of a failed instance has report a fault. */
export const PROBE = `type Probe = {}
impl Probe {
    hosted check :: (Int) => ()
}
`;

/** The module that the hosts are built against. Its one entry keeps every definition compiled. */
export const APP = `import pf.Probe

${DEFINITIONS}
fault :: (mut ~State, Int) => ()
fn fault(mut ~s, by) {
    step(~s, by)
    Probe.check(by)
    renew(~s, by)
}

keepAll :: (Int) => String
fn keepAll(n) {
    let a = sameState(made(n))
    let mut s = dup(a)
    fault(~s, n)
    let by = try { stop(~s, n)
      0 } catch { Stop(m) -> m }
    let mut longer = prepend(s, by)
    let f = adder(a)
    let mut xs = rest(dup(constant()))
    bumpList(~xs)
    "\${show(a)} \${show(longer)} \${runAdder(f, 1)} \${runAdder(f, 2)} \${runOnce(once(n))} \${total(xs)} \${total(constant())}"
}
main :: () => Int
fn main() { 0 }
`;
