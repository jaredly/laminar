// The program of `c-functions.test.ts` and `go-functions.test.ts`, whose hosts call its functions
// and give it theirs, and the same calls as Laminar code for the reference evaluator.
const TYPES = `    type State = {count: Int, log: List(String)}
    type View(s) = [Text(String), Column(List(View(s))), Button(String, (mut ~s) ={![]}> ())]
    type Shelf = {tools: List((Int) ={![]}> Int), top: Option((Int) ={![]}> Int)}
    type opaque Secret = {odd: (Int) ={[Bad(Int)], ![]}> Int, run: (Int) ={![]}> Int}
    alias Parts = (List(Int), String)
`;

/** What the host does for the program, and the same in Laminar. */
const HOSTED = `    // Calls the function for each number below the second argument.
    hosted each :: ((Int) ={![]}> String, Int) => String
    // Lends the function its own argument.
    hosted edit :: ((mut ~State) ={![]}> (), mut ~State) => ()
    // Gives a function of the host's that adds.
    hosted adding :: (Int) => (Int) ={![]}> Int
    // Holds a function until the next one, which it gives back.
    hosted swap :: ((Int) ={![]}> Int) => (Int) ={![]}> Int
    // What only a C or a Go host does: see the hosts.
    hosted fault :: ((Int) ={![]}> Int, Int) => Int
    hosted stop :: (Int) => Int
`;
const REFERENCE = `    each :: ((Int) ={![]}> String, Int) => String
    fn each(f, n) { if n == 0 { "" } else { "\${each(f, n - 1)}\${f(n - 1)}," } }
    edit :: ((mut ~State) ={![]}> (), mut ~State) => ()
    fn edit(f, mut ~s) {
        f(~s)
        f(~s)
    }
    adding :: (Int) => (Int) ={![]}> Int
    fn adding(n) { fn (x) { x + n } }
    swap :: ((Int) ={![]}> Int) => (Int) ={![]}> Int
    fn swap(f) { f }
`;

/** The program, without the entries that only a host calls. */
const PROGRAM = `text :: (List(String)) => String
fn text(xs) {
    match xs {
        [] -> ""
        [x, ...rest] -> "\${x};\${text(rest)}"
    }
}
total :: (List(Int)) => Int
fn total(xs) {
    match xs {
        [] -> 0
        [x, ...rest] -> x + total(rest)
    }
}
describe :: (Probe.State) => String
fn describe(s) { "\${s.count} \${text(s.log)}" }
start :: (Int) => mut Probe.State
fn start(n) { dup(Probe.State.{count: n, log: ["start"]}) }
note :: (mut ~Probe.State, String) => ()
fn note(mut ~s, line) {
    s.log := [dup(line), ...s.log]
    ()
}

// The program makes these handlers and never calls one.
view :: (Probe.State) => Probe.View(Probe.State)
fn view(s) {
    let seen = "saw \${s.count}"
    Column([
        Text(describe(s)),
        Button("add", fn (mut ~st) {
            st.count := st.count + 1
            ()
        }),
        Column([Button("log", fn (mut ~st) { note(~st, seen) })])
    ])
}

// It holds a string and a list, which each call reads.
greeter :: (String) => (Int) ={![]}> String
fn greeter(name) {
    let names = [name, "\${name}!"]
    fn (n) { "\${name}\${n}\${text(names)}" }
}
adder :: (Int) => (Int) ={![]}> Int
fn adder(n) { fn (x) { x + n } }
double :: (Int) => Int
fn double(x) { x * 2 }
plain :: () => (Int) ={![]}> Int
fn plain() { double }
apply :: ((Int) ={![]}> Int, Int) => Int
fn apply(f, n) { f(f(n)) + f(1) }
ignore :: ((Int) ={![]}> Int) => Int
fn ignore(f) { 7 }

// Calls of the host from functions that the host calls.
inside :: (String) => String
fn inside(name) {
    let greet = greeter(name)
    "\${Probe.each(greet, 3)}\${Probe.each(fn (n) { Probe.each(greet, n) }, 3)}\${greet(9)}"
}
edits :: (Int) => String
fn edits(n) {
    let mut s = start(n)
    let line = "by \${n}"
    Probe.edit(fn (mut ~st) {
        st.count := st.count * 2
        note(~st, line)
    }, ~s)
    describe(s)
}
adds :: (Int) => Int
fn adds(n) {
    let f = Probe.adding(n)
    let g = Probe.swap(f)
    apply(f, 1) + g(100)
}

put :: (mut ~Probe.Shelf, (Int) ={![]}> Int) => ()
fn put(mut ~shelf, f) {
    shelf.tools := [dup(f), ...shelf.tools]
    shelf.top := Some(dup(f))
    ()
}
empty :: () => mut Probe.Shelf
fn empty() { dup(Probe.Shelf.{tools: [], top: None}) }
through :: (List((Int) ={![]}> Int), Int) => Int
fn through(fs, n) {
    match fs {
        [] -> n
        [f, ...rest] -> through(rest, f(n))
    }
}
work :: (Probe.Shelf, Int) => Int
fn work(shelf, n) {
    let last = match shelf.top {
        None -> 0
        Some(f) -> f(n)
    }
    through(shelf.tools, n) * 1000 + last
}

ending :: (String) => mut once (Int) ={![]}> String
fn ending(name) {
    let mut names = [dup(name)]
    fn (n) {
        let mut mine = names
        mine := [dup("\${n}"), ...mine]
        "ends \${text(mine)}"
    }
}
finish :: (mut once (Int) ={![]}> String) => String
fn finish(mut f) { f(5) }
abandon :: (mut once (Int) ={![]}> String) => ()
fn abandon(mut f) { () }

merger :: (String) => (mut Probe.State, Probe.State) ={![]}> mut Probe.State
fn merger(name) {
    fn (mut into, from) {
        into.count := into.count + from.count
        note(~into, "\${name} \${text(from.log)}")
        into
    }
}
merge :: ((mut Probe.State, Probe.State) ={![]}> mut Probe.State, Int) => String
fn merge(f, n) {
    let from = start(n)
    let mut into = f(start(1), from)
    into.count := into.count + 1
    "\${describe(into)} \${describe(from)}"
}

pusher :: (Int) => (mut ~Probe.Parts, Int) ={![]}> Int
fn pusher(by) {
    fn (mut ~parts, n) {
        match ~parts {
            (xs, name) -> {
                xs := [dup(n), dup(by), ...xs]
                name := "\${dup(~name)}+"
                ()
            }
        }
        n + by
    }
}
// The two parts are variables of their own, one of them inside a record.
push :: ((mut ~Probe.Parts, Int) ={![]}> Int) => String
fn push(f) {
    let mut s = start(3)
    let mut xs = [1, 2]
    let mut name = "n"
    let made = f(~(xs, name), 4)
    let again = f(~(xs, name), made)
    "\${total(xs)} \${name} \${made} \${again}"
}

// Only the host makes one of these, so nothing in the program says how it takes its lens.
offer :: ((mut ~(String, Int)) ={![]}> ()) => String
fn offer(f) {
    let mut s = start(3)
    let mut name = "o"
    f(~(name, s.count))
    f(~(name, s.count))
    "\${name} \${describe(s)}"
}

twice :: () => ((Int) ={![]}> Int) ={![]}> (Int) ={![]}> Int
fn twice() { fn (f) { fn (x) { f(f(x)) } } }
over :: (((Int) ={![]}> Int) ={![]}> (Int) ={![]}> Int, Int) => Int
fn over(wrap, n) { wrap(adder(n))(1) + wrap(wrap(double))(1) }

// The only function of this type that the program has is a native one.
floating :: () => (Int) ={![]}> Float
fn floating() { Float.fromInt }
floats :: ((Int) ={![]}> Float, Int) => Float
fn floats(f, x) { f(x) * 2.0 }

hide :: (Int) => Probe.Secret
fn hide(n) { Probe.conceal(n) }
reveal :: (Probe.Secret, Int) => String
fn reveal(s, n) { Probe.uncover(s, n) }
`;

/** Functions that fault, which the evaluator has no host for. */
const HOST_ONLY = `stopper :: (Int) => (Int) ={![]}> Int
fn stopper(n) {
    let held = [n]
    fn (x) { Probe.stop(x) + total(held) + total(if x > 100 { upto(x, []) } else { [] }) }
}
upto :: (Int, List(Int)) => List(Int)
fn upto(n, xs) { if n == 0 { xs } else { upto(n - 1, [n, ...xs]) } }
faulting :: (Int, Int) => Int
fn faulting(n, how) { Probe.fault(stopper(n), how) + 1 }
crossing :: (mut ~Probe.State, (mut ~Probe.State) ={![]}> ()) => Int
fn crossing(mut ~s, f) {
    f(~s)
    dup(~s.count)
}
`;

const OPAQUE = `    conceal :: (Int) => Secret
    fn conceal(n) { Secret.{odd: fn (x) { if x == n { throw Bad(x) } else { x } }, run: fn (x) { x + n }} }
    uncover :: (Secret, Int) => String
    fn uncover(s, n) {
        let odd = try { s.odd(n) } catch { Bad(x) -> 0 - x }
        "\${s.run(n)} \${odd}"
    }
`;

const module = (body: string) => `type Probe = {}\nimpl Probe {\n${TYPES}${body}${OPAQUE}}\n`;
export const PROBE = module(HOSTED);
export const APP = `import pf.Probe\n${PROGRAM}${HOST_ONLY}`;
// One file has nobody to hide a type from.
export const DEFINITIONS = module(REFERENCE).replace('type opaque', 'type') + PROGRAM;

/** What each scenario of a host prints, as the evaluator makes it. */
export const SCENARIOS: Readonly<Record<string, string>> = {
    after: `{
    let greet = greeter("a")
    "\${greet(0)} \${greet(1)} \${greet(2)} \${adder(5)(6)} \${plain()(4)}"
}`,
    given: `{
    let f = fn (x) { x + 10 }
    "\${apply(f, 1)} \${ignore(f)} \${apply(adder(3), 1)}"
}`,
    inside: 'inside("i")',
    edits: 'edits(3)',
    adds: '"${adds(4)}"',
    tree: `{
    let mut s = start(0)
    s.count := s.count + 1
    note(~s, "saw 0")
    s.count := s.count + 1
    note(~s, "saw 1")
    describe(s)
}`,
    shelf: `{
    let mut shelf = empty()
    put(~shelf, adder(2))
    put(~shelf, fn (x) { x * 10 })
    put(~shelf, double)
    "\${work(shelf, 3)}"
}`,
    once: `{
    let mut host = "host"
    let mut one = ending("one")
    let first = one(3)
    "\${first} \${finish(ending("two"))} \${finish(fn (n) {
        let mut mine = host
        "\${mine} \${n}"
    })}"
}`,
    merges: `{
    let mut s = merger("m")(start(2), start(3))
    "\${describe(s)} \${merge(merger("p"), 4)} \${merge(fn (mut into, from) { into.count := into.count * 10
        into }, 5)}"
}`,
    parts: `{
    let mut parts = ([1], "x")
    let made = pusher(2)(~parts, 5)
    let (xs, name) = parts
    "\${made} \${total(xs)} \${name} \${push(pusher(1))} \${push(fn (mut ~p, n) { match ~p { (ys, _) -> { ys := [dup(n), ...ys]
        () } }
        n * 2 })}"
}`,
    offers: `{
    offer(fn (mut ~p) {
        match ~p {
            (name, n) -> {
                name := "\${dup(~name)}!"
                n := n * 2
                ()
            }
        }
    })
}`,
    higher: `{
    let wrap = twice()
    "\${wrap(adder(10))(1)} \${over(wrap, 3)} \${over(fn (f) { adder(f(0)) }, 3)}"
}`,
    natives: '"${floating()(2)} ${floats(Float.fromInt, 3)} ${floats(fn (x) { 4.25 }, 3)}"',
    hidden: '"${reveal(hide(3), 3)} ${reveal(hide(3), 4)}"',
};

export const EXPORTS = [
    ...['describe', 'start', 'view', 'greeter', 'adder', 'plain', 'apply', 'ignore'],
    ...['inside', 'edits', 'adds', 'put', 'empty', 'work', 'ending', 'finish', 'abandon'],
    ...['merger', 'merge', 'pusher', 'push', 'offer', 'twice', 'over', 'floating', 'floats'],
    ...['hide', 'reveal', 'stopper', 'faulting', 'crossing'],
];

/** An opaque type that holds a function which could not cross, of a type that reads like another. */
export const HIDING = {
    app: `import pf.Probe
give :: () => Probe.Box
fn give() { Probe.box() }
take :: ((Int) ={![]}> Int, mut once (mut List(Int), mut ~Int) ={![]}> mut List(Int)) => Int
fn take(f, mut g) { f(1) }`,
    exports: ['give', 'take'],
    module: [
        'Probe',
        `type Probe = {}
impl Probe {
    type opaque Box = [Box((Int) ={[Bad], ![]}> Int, Int)]
    box :: () => Box
    fn box() { Box(fn (x) { if x == 0 { throw Bad } else { x } }, 1) }
}
`,
    ],
} as const;

/** Programs whose functions cannot cross, and why. */
export const REFUSED = {
    'a function that waits': {
        app: 'f :: ((Int) ={!Async}> Int) => Int\nfn f(g) { 0 }',
        exports: ['f'],
        code: 'boundary/async-function',
    },
    'a function that throws': {
        app: 'f :: ((Int) ={[Bad], ![]}> Int) => Int\nfn f(g) { 0 }',
        exports: ['f'],
        code: 'boundary/function-throws',
    },
    'a function that is called exactly once': {
        app: 'f :: (mut linear (Int) ={![]}> Int) => Int\nfn f(mut g) { g(1) }',
        exports: ['f'],
        code: 'boundary/function-linear',
    },
    'a function that does not say what it performs': {
        app: 'f :: ((Int) => Int) => Int\nfn f(g) { 0 }',
        exports: ['f'],
        code: 'boundary/function-effects',
    },
} as const;
