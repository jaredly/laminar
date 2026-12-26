/**
 * Programs that start tasks with `async`, for every target that runs them
 * (docs/plans/async-plan.md). Their output is the same whichever order tasks run in, as Go runs
 * them in parallel: what two tasks print is ordered by a channel, or by one waiting for the
 * other. Those in `orderedSamples` are not, and pin the order in which a scheduler that runs one
 * task at a time does things.
 */
const prelude = `// Test logging is best effort. Missing output fails the host-side expectation.
fn say(text) { try { print(text) } catch { IoError(_) -> () } }
// Holds something that has to be closed.
fn open(mut name: String) ~{
    lens held <- name
    say("close \${held}")
}
// Never sent on or received from by anyone else.
fn forever() { let silent = chanNew()
    let mut n = chanRecv(silent)
    n + 1 }
`;

export type AsyncSample = {
    name: string;
    source: string;
    expected: unknown;
    output: string;
};

type Case = [name: string, source: string, expected: unknown, output?: string[]];
const samples = (cases: Case[]): AsyncSample[] =>
    cases.map(([name, source, expected, output = []]) => ({
        name,
        source: prelude + source,
        expected,
        output: output.map((line) => `${line}\n`).join(''),
    }));

/** A task that opens `x`, says when it is ready, and is then stopped in one of these waits. */
const stopped = (wait: string) => `fn job(ready, other) {
    let x = ~open("x")
    chanSend(ready, 1)
    ${wait}
    say("not reached")
}
`;
const waits: [string, string][] = [
    ['while sleeping', 'sleep(100000)'],
    ['while sending', 'chanSend(other, 1)'],
    ['while receiving', 'let mut n = chanRecv(other)\n    let _ = n + 1'],
    [
        'while waiting for a task of its own',
        'let _ = { let t = ~async forever()\n Task.await(~t) }',
    ],
];
/**
 * A task that `give`s something linear while it is cancelled. Nothing can say when it has been, as who
 * cancels it waits, so `take` only gives it time. The output is the same if that was not enough.
 */
const linearSend = (give: string) => `type linear Job = Int
fn send(c, mut v) { chanSend(c, v) }
fn give(ready, jobs) { let x = ~open("x")
    chanSend(ready, 1)
    ${give}
    say("sent")
    let _ = forever()
    say("not reached") }
fn take(jobs, go) { let _ = chanRecv(go) + 1
    sleep(5)
    let mut job = chanRecv(jobs)
    match job { mut Job.(n) -> n } }
{ let ready = chanNew()
    let jobs = chanNew()
    let go = chanNew()
    let t = ~async give(ready, jobs)
    let taker = ~async take(jobs, go)
    let _ = chanRecv(ready) + 1
    chanSend(go, 1)
    Task.cancel(~t)
    say("after")
    Task.await(~taker) }`;
/** The two ways to stop a task. */
const ends: [string, (start: string, between?: string) => string][] = [
    [
        'Task.cancel',
        (start, between = '') =>
            `{ ${start}\n${between}\n Task.cancel(~t)\n say("after")\n sleep(1)\n 1 }`,
    ],
    [
        'leaving scope',
        (start, between = '') =>
            `{ { ${start}\n${between}\n if false { Task.cancel(~t) } else { () } }\n say("after")\n sleep(1)\n 1 }`,
    ],
];

export const asyncSamples: AsyncSample[] = [
    ...samples([
        [
            'results',
            'fn f(n) { sleep(1)\n n + 1 }\n{ let a = ~async f(1)\n let b = ~async f(2)\n (Task.await(~b), Task.await(~a)) }',
            [3, 2],
        ],
        [
            'a call that does not wait',
            'fn f(n) { n * 2 }\n{ let a = ~async f(4)\n Task.await(~a) }',
            8,
        ],
        [
            'a task awaited where it is started',
            'fn f(n) { sleep(1)\n n + 1 }\nTask.await(~async f(1))',
            2,
        ],
        [
            'errors, which merge',
            `fn f(n) { sleep(1)\n if n == 0 { throw Zero } else { n } }
fn g(n) { sleep(2)\n if n == 0 { throw Nil(7) } else { n } }
fn both(a, b) { let left = ~async f(a)\n let right = ~async g(b)\n (Task.await(~left), Task.await(~right)) }
fn code(a, b) { let r = (try both(a, b))\n match r { Ok((x, y)) -> x * 10 + y\n Err(Zero) -> 100\n Err(Nil(n)) -> n } }
(code(1, 2), code(0, 1), code(1, 0), code(0, 0))`,
            [12, 100, 7, 100],
        ],
        [
            'the callee and the arguments are evaluated by the caller, in order',
            `fn part(n) { say("part \${n}")\n if n == 3 { throw Three } else { n } }
fn pick() { say("pick")\n fn (a, b) { a * 10 + b } }
fn run(a, b) { let t = ~async (pick())(part(a), part(b))\n say("started")\n Task.await(~t) }
{ let first = run(1, 2)\n (first, try { run(3, 4) } catch { Three -> 0 }) }`,
            [12, 0],
            ['pick', 'part 1', 'part 2', 'started', 'pick', 'part 3'],
        ],
        [
            'a method call',
            'type Point = {x: Int}\nimpl Point { fn plus(p: Point, n) { sleep(1)\n p.x + n } }\n{ let p = Point.{x: 3}\n let t = ~async p.plus(4)\n let u = ~async Point.plus(p, 5)\n Task.await(~t) * 10 + Task.await(~u) }',
            78,
        ],
        [
            'a result the holder may change, made of what the task only read',
            'fn same(v) { sleep(1)\n v }\n{ let v = [:1, 2:]\n let t = ~async same(v)\n let mut w = Task.await(~t)\n w[0] := 9\n (dup(~v[0]), dup(~w[0])) }',
            [1, 9],
        ],
        [
            'an argument that moves',
            'fn grow(mut v) { sleep(1)\n v[0] := 5\n v }\n{ let mut v = [:1, 2:]\n let t = ~async grow(v)\n let mut w = Task.await(~t)\n dup(~w[0]) }',
            5,
        ],
        [
            'an owned lens moves in, and ends with the task',
            'fn use(own ~x) { sleep(1)\n say("use ${dup(~x)}") }\n{ let x = ~open("x")\n let t = ~async use(~x)\n Task.await(~t)\n say("after")\n 1 }',
            1,
            ['use x', 'close x', 'after'],
        ],
        [
            'an owned lens made for the call is made by the caller',
            'fn use(own ~x) { sleep(1)\n say("use ${dup(~x)}") }\nfn make(mut n) ~{ let _ = say("make")\n open(n) }\n{ let t = ~async use(~make("x"))\n say("started")\n Task.await(~t)\n 1 }',
            1,
            ['make', 'started', 'use x', 'close x'],
        ],
        [
            'a function that starts a task and hands it on',
            'fn f(n) { sleep(1)\n n + 1 }\nfn start(n) ~{ async f(n) }\n{ let t = ~start(6)\n Task.await(~t) }',
            7,
        ],
        [
            'a generic function that starts what waits and what does not',
            'fn start(g) ~{ async g() }\n{ let a = ~start(fn () { sleep(1)\n 1 })\n let b = ~start(fn () { 2 })\n let c = ~start(fn () { sleep(1)\n throw Boom })\n (Task.await(~a), Task.await(~b), try { Task.await(~c) } catch { Boom -> 3 }) }',
            [1, 2, 3],
        ],
        [
            'a pair of tasks, which end together',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
fn stop(own ~pair) { () }\n{ stop(~(async hold("a"), async hold("b")))\n say("after")\n 1 }`,
            1,
            ['close b', 'close a', 'after'],
        ],
        [
            'a dependency, as it is where the task starts',
            'fn f() { sleep(1)\n #add(1) }\n{ inject add = fn (n) { n + 10 }\n let t = ~async f()\n inject add = fn (n) { n + 20 }\n Task.await(~t) * 100 + f() }',
            1121,
        ],

        [
            'an error cancels the other task before it goes on',
            `fn fail() { sleep(1)\n throw Boom }
fn hold() { let x = ~open("x")\n forever() }
fn both() { let left = ~async fail()\n let right = ~async hold()\n (Task.await(~left), Task.await(~right)) }
{ let r = (try both())\n match r { Ok(_) -> 0\n Err(Boom) -> { say("caught")\n 1 } } }`,
            1,
            ['close x', 'caught'],
        ],
        [
            'leaving two tasks cancels the newest first, one at a time',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
{ { let a = ~async hold("a")\n let b = ~async hold("b")\n let c = ~async hold("c")\n if false { Task.cancel(~a)\n Task.cancel(~b)\n Task.cancel(~c) } else { () } }\n say("after")\n 1 }`,
            1,
            ['close c', 'close b', 'close a', 'after'],
        ],
        [
            'what a task holds is closed in reverse',
            `fn hold() { let a = ~open("a")\n let b = ~open("b")\n forever() }
{ let t = ~async hold()\n Task.cancel(~t)\n 1 }`,
            1,
            ['close b', 'close a'],
        ],
        [
            'nested tasks end from the inside, the one that is awaited first',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
fn outer(ready) { let x = ~open("outer")\n let a = ~async hold("first")\n let b = ~async hold("second")\n chanSend(ready, 1)\n Task.await(~a) + Task.await(~b) }
{ let ready = chanNew()\n let t = ~async outer(ready)\n let _ = chanRecv(ready) + 1\n Task.cancel(~t)\n say("after")\n 1 }`,
            1,
            ['close first', 'close second', 'close outer', 'after'],
        ],
        [
            'a cleanup that waits is waited for',
            `fn slow(mut name: String) ~{\n lens held <- name\n say("closing \${dup(~held)}")\n sleep(5)\n say("closed \${held}")\n }
fn hold() { let x = ~slow("x")\n forever() }
{ let t = ~async hold()\n Task.cancel(~t)\n say("after")\n 1 }`,
            1,
            ['closing x', 'closed x', 'after'],
        ],
        [
            'a cleanup that is under way is not cancelled, and what waits after it is',
            `fn slow(inside, go) ~{\n lens held <- 1\n chanSend(inside, dup(~held))\n let mut n = chanRecv(go)\n say("closed \${n}")\n }
fn hold(inside, go) { { let x = ~slow(inside, go)\n () }\n say("between")\n let _ = forever()\n say("not reached") }
fn later(go) { sleep(5)\n chanSend(go, 7) }
{ let inside = chanNew()\n let go = chanNew()
 let t = ~async hold(inside, go)\n let _ = chanRecv(inside) + 1
 let helper = ~async later(go)\n Task.cancel(~t)\n Task.await(~helper)\n say("after")\n 1 }`,
            1,
            ['closed 7', 'between', 'after'],
        ],
        [
            'a cleanup may start tasks of its own, which are not cancelled with it',
            `fn f(n) { sleep(1)\n n + 1 }
fn slow() ~{\n lens held <- 1\n let t = ~async f(held)\n say("cleaned \${Task.await(~t)}")\n }
fn hold() { let x = ~slow()\n forever() }
{ let t = ~async hold()\n Task.cancel(~t)\n 1 }`,
            1,
            ['cleaned 2'],
        ],
        [
            'neither a catch-all nor a short `try` stops a cancel',
            `fn first(ready) { try { chanSend(ready, 1)\n forever() } catch { _ -> 0 }\n say("not reached") }
fn second(ready) { let r = (try { chanSend(ready, 1)\n forever() })\n say("not reached") }
{ let ready = chanNew()\n let a = ~async first(ready)\n let b = ~async second(ready)\n let _ = chanRecv(ready) + chanRecv(ready)\n Task.cancel(~a)\n Task.cancel(~b)\n say("after")\n 1 }`,
            1,
            ['after'],
        ],
        [
            'a task that only computes is not interrupted',
            `fn count(n, sum) { if n == 0 { sum } else { count(n - 1, sum + n) } }
fn work() { say("sum \${count(1000, 0)}") }
{ let t = ~async work()\n Task.cancel(~t)\n say("after")\n 1 }`,
            1,
            ['sum 500500', 'after'],
        ],
        [
            'a result or an error that nobody took is dropped',
            `fn give(done, n) { chanSend(done, 1)\n if n == 0 { throw Boom } else { [:n + 0:] } }
{ let done = chanNew()\n let a = ~async give(done, 0)\n let b = ~async give(done, 1)\n let _ = chanRecv(done) + chanRecv(done)\n Task.cancel(~a)\n Task.cancel(~b)\n 1 }`,
            1,
        ],
        [
            'an owned lens given to a task that is cancelled before it waits',
            'fn use(own ~x) { let _ = forever()\n say("not reached") }\n{ let x = ~open("x")\n let t = ~async use(~x)\n Task.cancel(~t)\n say("after")\n 1 }',
            1,
            ['close x', 'after'],
        ],
        [
            'each task keeps its own dependencies while others run, and when one is cancelled',
            `fn hold(ready) { inject who = fn () { "task" }\n say(#who())\n chanSend(ready, 1)\n forever() }
fn other(go) { inject who = fn () { "other" }\n let _ = chanRecv(go) + 1\n say(#who()) }
{ let ready = chanNew()\n let go = chanNew()\n inject who = fn () { "main" }
 let t = ~async hold(ready)\n let u = ~async other(go)\n let _ = chanRecv(ready) + 1\n say(#who())\n Task.cancel(~t)
 say(#who())\n chanSend(go, 1)\n Task.await(~u)\n say(#who())\n 1 }`,
            1,
            ['task', 'main', 'main', 'other', 'main'],
        ],
        [
            'a send of a linear value is not interrupted, and what waits after it is',
            linearSend('chanSend(jobs, Job.(5))'),
            5,
            ['sent', 'close x', 'after'],
        ],
        [
            'nor is one of a closure that holds an owned lens',
            `fn give(ready, jobs) { let held = ~open("held")\n chanSend(ready, 1)\n chanSend(jobs, fn () { say("run \${dup(~held)}") }) }
fn take(jobs, go) { let _ = chanRecv(go) + 1\n sleep(5)\n let mut job = chanRecv(jobs)\n job() }
{ let ready = chanNew()\n let jobs = chanNew()\n let go = chanNew()\n let t = ~async give(ready, jobs)\n let taker = ~async take(jobs, go)
 let _ = chanRecv(ready) + 1\n chanSend(go, 1)\n Task.cancel(~t)\n Task.await(~taker)\n say("after")\n 1 }`,
            1,
            ['run held', 'close held', 'after'],
        ],
        [
            'nor one that generic code makes',
            linearSend('send(jobs, Job.(5))'),
            5,
            ['sent', 'close x', 'after'],
        ],
        [
            'nor one started already cancelled, by a function that is a value',
            `type linear Job = Int
fn give(c, by) { by(c, Job.(5))\n let _ = forever()\n say("not reached") }
fn take(c) { let mut job = chanRecv(c)\n match job { mut Job.(n) -> n } }
{ let c = chanNew()\n let t = ~async give(c, chanSend)\n let taker = ~async take(c)\n Task.cancel(~t)\n Task.await(~taker) }`,
            5,
        ],
        [
            'generic code still sends what may be dropped as one that is interrupted',
            `type linear Job = Int
fn send(n, c, mut v) { if n == 0 { chanSend(c, v) } else { send(n - 1, c, v) } }
fn give(ready, jobs, never) { let x = ~open("x")\n send(2, jobs, Job.(5))\n send(2, ready, 1)\n send(2, never, 1)\n say("not reached") }
{ let ready = chanNew()\n let jobs = chanNew()\n let never = chanNew()\n let t = ~async give(ready, jobs, never)
 let mut job = chanRecv(jobs)\n let got = match job { mut Job.(n) -> n }\n let _ = chanRecv(ready) + 1\n Task.cancel(~t)\n say("after")\n got }`,
            5,
            ['close x', 'after'],
        ],

        [
            'a detached task goes on after the scope that started it',
            `fn worker(jobs, done) { let mut n = chanRecv(jobs)\n chanSend(done, n + 1)\n worker(jobs, done) }
fn start(jobs, done) { Task.detach(~async worker(jobs, done))\n say("left") }
{ let jobs = chanNew()\n let done = chanNew()\n start(jobs, done)\n chanSend(jobs, 1)\n let first = chanRecv(done)\n chanSend(jobs, 2)\n (first, chanRecv(done)) }`,
            [2, 3],
            ['left'],
        ],
        [
            'a detached task ends with the program, and closes nothing',
            'fn hold(ready) { let x = ~open("x")\n chanSend(ready, 1)\n let _ = forever()\n () }\n{ let ready = chanNew()\n Task.detach(~async hold(ready))\n chanRecv(ready) }',
            1,
        ],
        [
            'a task may detach another, and be cancelled itself',
            `fn worker(jobs, done) { let mut n = chanRecv(jobs)\n chanSend(done, n + 1) }
fn outer(jobs, done, ready) { Task.detach(~async worker(jobs, done))\n chanSend(ready, 1)\n forever() }
{ let jobs = chanNew()\n let done = chanNew()\n let ready = chanNew()\n let t = ~async outer(jobs, done, ready)\n let _ = chanRecv(ready) + 1\n Task.cancel(~t)\n chanSend(jobs, 4)\n chanRecv(done) }`,
            5,
        ],
    ]),
    // Each way to stop a task, wherever it is.
    ...samples(
        ends.flatMap(([how, end]): Case[] => [
            [
                `${how} before the task has started, which still runs up to its first wait`,
                `${stopped('sleep(1)')}${end('let ready = chanNew()\n let other = chanNew()\n let t = ~async job(ready, other)')}`,
                1,
                ['close x', 'after'],
            ],
            ...waits.map(([when, wait]): Case => [
                `${how} ${when}`,
                `${stopped(wait)}${end(
                    'let ready = chanNew()\n let other = chanNew()\n let t = ~async job(ready, other)',
                    'let _ = chanRecv(ready) + 1',
                )}`,
                1,
                ['close x', 'after'],
            ]),
            [
                `${how} after the task has finished`,
                `fn job(done) { { let x = ~open("x")\n () }\n chanSend(done, 1)\n [:1:] }\n${end(
                    'let done = chanNew()\n let t = ~async job(done)',
                    'let _ = chanRecv(done) + 1\n sleep(5)',
                )}`,
                1,
                ['close x', 'after'],
            ],
            [
                `${how} leaves a channel it waited on as it was`,
                `fn give(ready, other) { chanSend(ready, 1)\n chanSend(other, 100) }\nfn give2(other) { chanSend(other, 5) }\n${end(
                    'let ready = chanNew()\n let other = chanNew()\n let t = ~async give(ready, other)',
                    'let _ = chanRecv(ready) + 1',
                ).replace(
                    'say("after")',
                    'let u = ~async give2(other)\n say("got ${chanRecv(other)}")\n Task.await(~u)',
                )}`.replace(
                    /\{ \{ let ready = chanNew\(\)\n let other = chanNew\(\)\n/,
                    '{ let ready = chanNew()\n let other = chanNew()\n {',
                ),
                1,
                ['got 5'],
            ],
        ]),
    ),
    ...samples([
        [
            'a list of tasks',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
fn count(own ~ts) { match ~ts { [] -> 0\n [t, ...rest] -> 1 } }\ncount(~[async hold("a"), async hold("b")])`,
            1,
            ['close b', 'close a'],
        ],
        [
            'any number of tasks, cancelled newest first',
            `fn hold(n) { let x = ~open("\${n}")\n forever() }
fn all(n) ~{ match n { 0 -> []\n _ -> [async hold(n), ...all(n - 1)] } }
fn stop(own ~ts) { () }
{ stop(~all(3))\n say("after")\n 1 }`,
            1,
            ['close 1', 'close 2', 'close 3', 'after'],
        ],
    ]),
    // Groups. Where which task is first matters, the others wait for something that never comes.
    ...samples([
        [
            '`Task.all` gives the results in the order of the list, whichever is first',
            `fn after(before, done, n) { let mut m = chanRecv(before)\n chanSend(done, m)\n n }
fn give(c) { chanSend(c, 1)\n let mut n = chanRecv(c)\n n + 10 }
{ let a = chanNew()\n let b = chanNew()\n Task.all(~[async after(b, a, 1), async after(a, b, 2), async give(a)]) }`,
            [1, 2, 11],
        ],
        [
            '`Task.all` of any number of tasks, started by a recursive function',
            `fn fetch(url) { sleep(if url == "b" { 0 } else { 5 })\n "got \${url}" }
fn startAll(urls) ~{ match urls { [] -> []\n [url, ...rest] -> [async fetch(url), ...startAll(rest)] } }
Task.all(~startAll(["ccc", "a", "bb"]))`,
            ['got ccc', 'got a', 'got bb'],
        ],
        [
            '`Task.race` of any number of tasks, started by a recursive function',
            `fn fetch(url) { let x = ~open("task")\n if url == "b" { "got \${url}" } else { let _ = forever()\n "never" } }
fn startAll(urls) ~{ match urls { [] -> []\n [url, ...rest] -> [async fetch(url), ...startAll(rest)] } }
fn first(urls) { Task.race(~startAll(urls)) }
{ let got = first(["b"])\n (got, first(["b", "b"])) }`,
            ['got b', 'got b'],
            ['close task', 'close task', 'close task'],
        ],
        [
            '`Task.all` throws the first error to happen, and cancels the rest before that goes on',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
fn fail() { sleep(1)\n throw Boom }
fn both() { Task.all(~[async hold("a"), async fail(), async hold("b")]) }
{ let r = (try both())\n match r { Ok(_) -> 0\n Err(Boom) -> { say("caught")\n 1 } } }`,
            1,
            ['close b', 'close a', 'caught'],
        ],
        [
            '`Task.race` gives what the first task gives, and cancels the rest before it returns',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
fn quick(n) { sleep(1)\n n }
{ let n = Task.race(~[async hold("a"), async quick(5), async hold("b")])\n say("after")\n n }`,
            5,
            ['close b', 'close a', 'after'],
        ],
        [
            '`Task.race` throws the error of a task that is first',
            `fn hold(mut name) { let x = ~open(name)\n forever() }
fn fail() { sleep(1)\n throw Boom }
try { Task.race(~[async hold("a"), async fail()]) } catch { Boom -> { say("caught")\n 1 } }`,
            1,
            ['close a', 'caught'],
        ],
        [
            'of several that have finished, the first to do so counts, and the others are dropped',
            `fn work(ms, n) { sleep(ms)\n if n < 0 { throw Bad(n) } else { [:n + 0:] } }
fn race() { let ts = ~all()\n sleep(400)\n let mut v = Task.race(~ts)\n !v[0] }
fn all() ~{ [async work(200, 0 - 1), async work(0, 7), async work(300, 0 - 2)] }
fn every() { let ts = ~all()\n sleep(400)\n let _ = Task.all(~ts)\n 0 }
(try { race() } catch { Bad(n) -> n }, try { every() } catch { Bad(n) -> n })`,
            [7, -1],
        ],
        [
            'no tasks: `Task.all` gives none, and `Task.race` waits until it is cancelled',
            `fn none(ready) { let x = ~open("x")\n chanSend(ready, 1)\n Task.race(~[]) + 1 }
fn quick() { 3 }
{ let ready = chanNew()\n let t = ~async none(ready)\n let _ = chanRecv(ready) + 1\n Task.cancel(~t)\n say("after")
 (Task.all(~[]), Task.race(~[async (fn () { Task.race(~[]) })(), async quick()])) }`,
            [[], 3],
            ['close x', 'after'],
        ],
        [
            'a request that takes too long, by racing a sleep',
            `fn timeout(ms) { sleep(ms)\n throw Timeout }
fn within(ms, work) { Task.race(~[async work(), async timeout(ms)]) }
fn quick() { 1 }
fn slow() { let x = ~open("slow")\n forever() }
fn broken() { throw Broken }
fn code(work) { try { within(200, work) } catch { Timeout -> 100\n Broken -> 200 } }
(within(100000, quick), code(quick), code(slow), code(broken))`,
            [1, 1, 100, 200],
            ['close slow'],
        ],
        [
            'groups in groups, which a cancel ends from the inside',
            `fn hold(ready, mut name) { let x = ~open(name)\n chanSend(ready, 1)\n forever() }
fn pair(ready, mut a, mut b, mut outer) { let x = ~open(outer)\n Task.race(~[async hold(ready, a), async hold(ready, b)]) }
fn four(ready) { let ns = Task.all(~[async pair(ready, "a", "b", "ab"), async pair(ready, "c", "d", "cd")])\n say("not reached") }
{ let ready = chanNew()\n let t = ~async four(ready)\n let n = chanRecv(ready) + chanRecv(ready) + chanRecv(ready) + chanRecv(ready)
 Task.cancel(~t)\n say("after")\n n }`,
            4,
            ['close d', 'close c', 'close cd', 'close b', 'close a', 'close ab', 'after'],
        ],
        [
            'results that move out of the tasks',
            `fn make(n) { sleep(1)\n fn (x) { x + n } }
fn vec(n) { sleep(1)\n [:n + 0:] }
{ let n = match Task.all(~[async make(1), async make(2)]) { mut [f, g] -> f(1) * 10 + g(1)\n _ -> 0 }
 let mut vs = Task.all(~[async vec(1), async vec(2)])
 match ~vs { [_, v] -> { v[0] := 7\n () }\n _ -> () }
 (n, vs) }`,
            [23, [[1], [7]]],
        ],
        [
            'a cleanup may wait for a group, which is not cancelled with it',
            `fn f(n) { sleep(1)\n n + 1 }
fn slow() ~{\n lens held <- 1\n let ns = Task.all(~[async f(held), async f(2)])\n match ns { [a, b] -> say("cleaned \${a} \${b}")\n _ -> () }\n }
fn hold() { let x = ~slow()\n forever() }
{ let t = ~async hold()\n Task.cancel(~t)\n 1 }`,
            1,
            ['cleaned 2 3'],
        ],
    ]),
];

/** Only for a scheduler that runs one task at a time, in the order `src/eval-tasks.ts` states. */
export const orderedSamples: AsyncSample[] = samples([
    [
        'tasks start in order, once the one that starts them waits',
        'fn f(n) { say("run ${n}") }\n{ let a = ~async f(1)\n let b = ~async f(2)\n say("main")\n Task.await(~b)\n Task.await(~a)\n say("end")\n 1 }',
        1,
        ['main', 'run 1', 'run 2', 'end'],
    ],
    [
        'awaiting a task that has finished does not wait',
        'fn f(n) { say("run ${n}") }\n{ let a = ~async f(1)\n sleep(1)\n let b = ~async f(2)\n Task.await(~a)\n say("main")\n Task.await(~b)\n 1 }',
        1,
        ['run 1', 'main', 'run 2'],
    ],
    [
        'a cancelled task goes to the end of the queue, and so does who waited for it',
        `fn hold(ready) { let x = ~open("x")\n chanSend(ready, 1)\n forever() }
fn f(n) { say("run \${n}")\n sleep(0)\n say("again \${n}") }
{ let ready = chanNew()\n let t = ~async hold(ready)\n let _ = chanRecv(ready) + 1\n sleep(1)\n let a = ~async f(1)\n Task.cancel(~t)\n say("main")\n Task.await(~a)\n 1 }`,
        1,
        ['run 1', 'close x', 'main', 'again 1'],
    ],
    [
        'a value handed over before the cancel is received',
        `fn take(ready, c) { chanSend(ready, 1)\n let mut n = chanRecv(c)\n say("got \${n}")\n sleep(1)\n say("not reached") }
{ let ready = chanNew()\n let c = chanNew()\n let t = ~async take(ready, c)\n let _ = chanRecv(ready) + 1\n sleep(1)\n chanSend(c, 5)\n Task.cancel(~t)\n 1 }`,
        1,
        ['got 5'],
    ],
    [
        'a cancelled task is told at a wait that would not have had to wait',
        `fn give(c) { chanSend(c, 1) }
fn take(c) { say("computing")\n let mut n = chanRecv(c)\n say("not reached \${n}") }
{ let c = chanNew()\n let g = ~async give(c)\n let t = ~async take(c)\n Task.cancel(~t)\n say("after \${chanRecv(c)}")\n Task.await(~g)\n 1 }`,
        1,
        ['computing', 'after 1'],
    ],
    [
        'a group takes its tasks in the order they finish, and the one that waits for it goes on last',
        `fn f(ms, n) { let x = ~open("\${n}")\n sleep(ms)\n say("run \${n}")\n n }
{ let a = Task.all(~[async f(2, 1), async f(1, 2), async f(2, 3)])\n say("all")\n (a, Task.race(~[async f(1, 4), async f(1, 5)])) }`,
        [[1, 2, 3], 4],
        [
            ...['run 2', 'close 2', 'run 1', 'close 1', 'run 3', 'close 3', 'all'],
            ...['run 4', 'close 4', 'run 5', 'close 5'],
        ],
    ],
    [
        'a race that is won is not lost to another that finishes before the winner is taken',
        `fn f(n) { say("run \${n}")\n n }
{ let n = Task.race(~[async f(1), async f(2)])\n say("got \${n}")\n n }`,
        1,
        ['run 1', 'run 2', 'got 1'],
    ],
]);
