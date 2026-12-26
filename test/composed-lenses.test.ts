import { describe, expect, it } from 'bun:test';
import { CompileError, compileSource } from './backend/checked-source.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { cTestTarget } from './backend/test-target.ts';
import { internalOutputBindings } from './backend/internal-output.ts';

// Owned lenses built from smaller ones (docs/tasks/composing-owned-lenses.md). Every cleanup
// prints, over a linear focus, so the output shows when each part ends.
const jobs = `fn say(text) {try {print(text)} catch {IoError(_) -> ()}}
type linear Job = Int
fn finish(what, mut j) {match j {mut Job.(n) -> say("\${what} \${n}")}}
fn start(n) ~{
    lens j <- Job.(n + 0)
    finish("cancel", j)
}
fn use(mut ~j) {match ~j {Job.(n) -> say("use \${dup(~n)}")}}
fn takeBoth(own ~p) {let (a, b) = ~p
 use(~a)
 use(~b)}
fn boom(n) {if dup(~n) > 0 {throw Boom(n)} else {()}}
fn risky(mut ~j) {use(~j)
 boom(1)}
`;
const list = `type linear Jobs = [Nil, More(Job, Jobs)]
type Nums = [End, Num(Int, Nums)]
fn walk(mut ~jobs) {match ~jobs {Jobs.Nil -> say("nil")
 Jobs.More(job, rest) -> {use(~job)
 walk(~rest)}}}
fn startAll(n) ~{match n {0 -> Jobs.Nil
 _ -> Jobs.More(start(n), startAll(n - 1))}}
`;
type Sample = [name: string, source: string, output: string[]];

const samples: Sample[] = [
    [
        'two locals move together',
        '{let a = ~start(1)\n let b = ~start(2)\n takeBoth(~(a, b))\n say("after")}',
        ['use 1', 'use 2', 'cancel 2', 'cancel 1', 'after'],
    ],
    [
        'a local moves with a temporary',
        '{let a = ~start(1)\n takeBoth(~(a, start(2)))\n say("after")}',
        ['use 1', 'use 2', 'cancel 2', 'cancel 1', 'after'],
    ],
    [
        'nested parts move, through a constructor',
        `fn all(own ~o) {match ~o {Some((x, (y, z))) -> {use(~x)
 use(~y)
 use(~z)}
 None -> say("none")}}
{let a = ~start(1)\n let b = ~start(2)\n all(~Some((a, (b, start(3)))))\n say("after")}`,
        ['use 1', 'use 2', 'use 3', 'cancel 3', 'cancel 2', 'cancel 1', 'after'],
    ],
    [
        'parts that one branch moves end on every path',
        `fn go(flag) {let a = ~start(1)
 let b = ~start(2)
 if flag {takeBoth(~(a, b))} else {use(~a)}
 say("joined")}
{go(true)\n go(false)}`,
        [
            ...['use 1', 'use 2', 'cancel 2', 'cancel 1', 'joined'],
            ...['use 1', 'cancel 2', 'cancel 1', 'joined'],
        ],
    ],
    [
        'a captured lens over a linear value ends when the closure throws',
        '{let a = ~start(1)\n let mut f = fn () {risky(~a)}\n try {f()} catch {Boom(_) -> say("caught")}}',
        ['use 1', 'cancel 1', 'caught'],
    ],
    [
        'a linear list is walked in place',
        `${list}fn drain(mut js) {match js {mut Jobs.Nil -> ()
 mut Jobs.More(j, r) -> {finish("done", j)
 drain(r)}}}
{let mut js = Jobs.More(Job.(1), Jobs.More(Job.(2), Jobs.Nil))\n walk(~js)\n drain(js)}`,
        ['use 1', 'use 2', 'nil', 'done 1', 'done 2'],
    ],
    [
        '`_` in a pattern over a lens drops nothing',
        `fn snd(mut ~(_, b)) {use(~b)}
{let q = ~(start(1), start(2))\n snd(~q)\n let (_, b) = ~q\n use(~b)}`,
        ['use 2', 'use 2', 'cancel 2', 'cancel 1'],
    ],
    [
        'a pair ends as two nested lets do',
        '{let a = ~start(1)\n let b = ~start(2)\n say("body")}',
        ['body', 'cancel 2', 'cancel 1'],
    ],
    [
        'a pair returned by a function ends as two nested lets do',
        'fn pair() ~{(start(1), start(2))}\n{let p = ~pair()\n say("body")}',
        ['body', 'cancel 2', 'cancel 1'],
    ],
];
/** Lenses on a recursive type. */
const recursive: Sample[] = [
    [
        'strings are replaced through a list, on every pass of a loop',
        `fn mark(mut ~ns, n) {match ~ns {[] -> ()
 [x, ...rest] -> {x := "\${dup(~x)}\${n}"\n mark(~rest, n)}}}
fn loop(mut ~a, mut ~b, n) {if n > 0 {mark(~[a, b], n)\n loop(~a, ~b, n - 1)} else {()}}
{let mut a = "a"\n let mut b = "b"\n loop(~a, ~b, 3)\n say("\${a} \${b}")}`,
        ['a321 b321'],
    ],
    [
        'what is read of a list outlives the lens on it',
        `fn join(xs) {match xs {[] -> ""
 [x, ...rest] -> "\${x}\${join(rest)}"}}
fn whole(~xs) {let ys = !xs\n ys}
fn tail(~xs) {match ~xs {[] -> []
 [_, ...rest] -> {let ys = !rest\n ys}}}
fn name(n) {"n\${n}"}
fn made() {let a = name(1)\n let b = name(2)\n (whole(~[a, b]), tail(~[b, a, b]))}
{let (xs, ys) = made()\n say(join(xs))\n say(join(ys))}`,
        ['n1n2', 'n1n2'],
    ],
    [
        'a field that is written and never read',
        `${list}fn set(mut ~ns) {match ~ns {Nums.Num(n, _) -> {n := 5\n ()}\n Nums.End -> ()}}
{let mut ns = Nums.Num(1, Nums.End)\n set(~ns)\n match ns {Nums.Num(n, _) -> say("\${n}")\n Nums.End -> ()}}`,
        ['5'],
    ],
    [
        'a throw after a list is changed in part keeps the change',
        `fn fill(mut ~ns, n) {match ~ns {[] -> throw End(n)
 [x, ...rest] -> {x := "\${n}"\n fill(~rest, n + 1)}}}
{let mut a = "a"\n let mut b = "b"\n try {fill(~[a, b], 1)} catch {End(n) -> say("end \${n}")}\n say("\${a} \${b}")}`,
        ['end 3', '1 2'],
    ],
    [
        'one lens over any number of started jobs',
        `${list}{let js = ~startAll(3)\n walk(~js)\n say("body")}`,
        ['use 3', 'use 2', 'use 1', 'nil', 'body', 'cancel 1', 'cancel 2', 'cancel 3'],
    ],
    [
        'a throw while walking ends every element',
        `${list}fn bad(mut ~jobs) {match ~jobs {Jobs.Nil -> ()
 Jobs.More(job, rest) -> {risky(~job)
 bad(~rest)}}}
try {let js = ~startAll(2)\n bad(~js)} catch {Boom(_) -> say("caught")}`,
        ['use 2', 'cancel 1', 'cancel 2', 'caught'],
    ],
    [
        'a throw while starting ends what has started',
        `${list}fn bad(n) ~{match n {0 -> Jobs.Nil
 _ -> {boom(if n == 1 {1} else {0})
 Jobs.More(start(n), bad(n - 1))}}}
try {let js = ~bad(3)\n walk(~js)} catch {Boom(_) -> say("caught")}`,
        ['cancel 2', 'cancel 3', 'caught'],
    ],
    [
        'list syntax adds an element and moves the whole',
        `fn each(mut ~js) {match ~js {[] -> say("nil")
 [j, ...rest] -> {use(~j)
 each(~rest)}}}
fn all(n) ~{match n {0 -> []
 _ -> [start(n), ...all(n - 1)]}}
fn take(own ~js) {each(~js)
 say("owner done")}
{let js = ~all(2)\n let a = ~start(7)\n take(~[a, ...js])\n say("after")}`,
        [
            ...['use 7', 'use 2', 'use 1', 'nil', 'owner done'],
            ...['cancel 1', 'cancel 2', 'cancel 7', 'after'],
        ],
    ],
    [
        'elements are replaced through the list',
        `fn bump(mut ~ns) {match ~ns {[] -> ()
 [x, ...rest] -> {x := dup(~x) * 10\n bump(~rest)}}}
{let mut a = 1\n let mut b = 2\n bump(~[a, b])\n say("\${a} \${b}")}`,
        ['10 20'],
    ],
];

const run = (backend: ReturnType<typeof selectedBackends>[number], samples: Sample[]) => {
    for (const [name, source, output] of samples)
        (backendAvailable(backend) ? it : it.skip)(`${backend}: ${name}`, async () => {
            await expectRun(backend, jobs + source, {
                expected: null,
                output: output.map((line) => `${line}\n`).join(''),
            });
        });
};
for (const backend of selectedBackends()) run(backend, [...samples, ...recursive]);

const code = (source: string) => {
    try {
        compileSource(jobs + source, {
            target: cTestTarget('test'),
            serviceBindings: internalOutputBindings(),
        });
    } catch (error) {
        if (error instanceof CompileError || error instanceof Error)
            return (error as { code?: string }).code ?? error.message;
        throw error;
    }
    return 'ok';
};
describe('rejects', () => {
    const cases: [string, string, string][] = [
        [
            'a part used after the whole moved',
            '{let a = ~start(1)\n let b = ~start(2)\n takeBoth(~(a, b))\n use(~a)}',
            'use-after-move',
        ],
        [
            'a borrowed part',
            'fn f(mut ~x) {let b = ~start(2)\n takeBoth(~(x, b))}\nsay("")',
            'borrowed-lens-move',
        ],
        ['a part twice', '{let a = ~start(1)\n takeBoth(~(a, a))}', 'alias-conflict'],
        [
            'replacing a tail of a composed list',
            `${list}{let mut a = 1\n match ~Nums.Num(a, Nums.End) {Nums.Num(_, rest) -> {rest := Nums.End\n ()}\n Nums.End -> ()}}`,
            'not-replaceable',
        ],
        [
            'replacing a tail through a function',
            `${list}fn cut(mut ~ns) {match ~ns {Nums.End -> ()\n Nums.Num(_, rest) -> {rest := Nums.End\n ()}}}\n{let mut a = 1\n cut(~Nums.Num(a, Nums.End))}`,
            'replaceable-mismatch',
        ],
        [
            'replacing the whole through a match that names it',
            '{let mut a = 1\n match ~Some(a) {x -> {x := None\n ()}}}',
            'not-replaceable',
        ],
        [
            'a throw while a captured lens is empty',
            '{let c = ~start(1)\n let mut g = fn () {let mut v = c\n finish("took", v)\n boom(1)\n c := Job.(5)\n ()}\n try {g()} catch {Boom(_) -> say("")}}',
            'unrestored-lens-on-throw',
        ],
        [
            'a captured linear value that a throw would lose',
            '{let mut j = Job.(1)\n let mut f = fn () {boom(1)\n finish("x", j)}\n try {f()} catch {Boom(_) -> say("")}}',
            'linear-live-at-throw',
        ],
    ];
    for (const [name, source, expected] of cases)
        it(name, () => expect(code(source)).toBe(expected));
});
