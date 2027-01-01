/** Programs over `StringBuilder`, with what each returns on every backend. */

/** A program to run, by what it shows. */
export type BuilderSample = readonly [name: string, source: string, expected: unknown];

/** Expressions of every displayable type. */
export const displayable: readonly (readonly [name: string, source: string])[] = [
    ['empty text', '""'],
    ['text, which is not quoted', String.raw`"a\"b\\c\n\${d}é😀"`],
    ['a Char', "'é'"],
    ['a Char that text escapes', String.raw`'\n'`],
    ['an Int', '42'],
    ['the least Int', '-9007199254740991'],
    ['a Float with a fraction', '-1.5'],
    ['a whole Float', '2.0'],
    ['a large Float', '1000000000000000000000.0'],
    ['a small Float', '0.0000001'],
    ['a Float that is not a number', '(0.0 / 0.0)'],
    ['an infinite Float', '(-1.0 / 0.0)'],
    ['a U8', 'U8.fromInteger(255)'],
    ['a U32', 'U32.fromInteger(4294967295)'],
    ['a U64', 'U64.fromInteger(-1)'],
    ['a Bool', 'true'],
    ['unit', '()'],
    ['a pair', '(1, 2)'],
    ['a tuple with quoted text', String.raw`("a\"b\n\${c}", 'é', 1.5, false)`],
    ['nested tuples', '((1, "x"), ((), (U8.fromInteger(7), "é")))'],
];

/** Appends the value as it is and through a generic function, and interpolates it. */
export const interpolationSample = (value: string): string => `fn through(x) {
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, x)
    StringBuilder.take(~out)
}
{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "<")
    StringBuilder.append(~out, ${value})
    StringBuilder.append(~out, ">")
    let bytes = StringBuilder.byteCount(~out)
    let text = StringBuilder.take(~out)
    let shown = "<\${${value}}>"
    (text == shown, bytes == String.byteCount(shown), through(${value}) == "\${${value}}")
}`;

const digits = Array.from({ length: 1000 }, (_, i) => `${i},`).join('');

export const builderSamples: readonly BuilderSample[] = [
    [
        'starts empty and counts bytes',
        `{
    let mut out = StringBuilder.empty()
    let none = StringBuilder.byteCount(~out)
    let empty = StringBuilder.take(~out)
    StringBuilder.append(~out, "aé€😀")
    (none, empty, StringBuilder.byteCount(~out), StringBuilder.take(~out))
}`,
        [0, '', 10, 'aé€😀'],
    ],
    [
        'keeps NUL and a byte order mark',
        `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, Char.fromCode(65279))
    StringBuilder.append(~out, Char.fromCode(0))
    StringBuilder.append(~out, "a")
    (StringBuilder.byteCount(~out), String.charCount(StringBuilder.take(~out)))
}`,
        [5, 3],
    ],
    [
        'grows through a recursive function with a lens parameter',
        `fn digits(mut ~out, i) {
    if i < 1000 {
        StringBuilder.append(~out, i)
        StringBuilder.append(~out, ",")
        digits(~out, i + 1)
    }
}
{
    let mut out = StringBuilder.empty()
    digits(~out, 0)
    (StringBuilder.byteCount(~out), StringBuilder.take(~out))
}`,
        [digits.length, digits],
    ],
    [
        'grows in a loop',
        `{
    let mut out = StringBuilder.empty()
    for i in 0..1000 {
        StringBuilder.append(~out, i)
        StringBuilder.append(~out, ',')
    }
    StringBuilder.take(~out)
}`,
        digits,
    ],
    [
        'is empty after take and can be used again',
        `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "first, which is long enough to need a buffer")
    let first = StringBuilder.take(~out)
    let left = StringBuilder.byteCount(~out)
    StringBuilder.append(~out, 2)
    let second = StringBuilder.take(~out)
    (first, left, second, StringBuilder.take(~out))
}`,
        ['first, which is long enough to need a buffer', 0, '2', ''],
    ],
    [
        'copies with dup',
        `{
    let mut a = StringBuilder.empty()
    StringBuilder.append(~a, "a")
    let mut b = dup(~a)
    StringBuilder.append(~b, "b")
    StringBuilder.append(~a, "c")
    let peeked = { let mut copy = dup(~a)
        StringBuilder.take(~copy) }
    (peeked, StringBuilder.take(~a), StringBuilder.take(~b))
}`,
        ['ac', 'ac', 'ab'],
    ],
    [
        'evaluates the value before it lends the builder',
        `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "0123456789")
    StringBuilder.append(~out, StringBuilder.byteCount(~out))
    StringBuilder.append(~out, StringBuilder.byteCount(~out))
    let counted = StringBuilder.take(~out)
    StringBuilder.append(~out, "ab")
    StringBuilder.append(~out, StringBuilder.take(~out))
    StringBuilder.append(~out, {
        StringBuilder.append(~out, "c")
        StringBuilder.append(~out, "d")
        "e"
    })
    (counted, StringBuilder.take(~out))
}`,
        ['01234567891012', 'abcde'],
    ],
    [
        'keeps a shared value it appends',
        `{
    let text = "n=\${1}"
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, text)
    StringBuilder.append(~out, (text, 2))
    StringBuilder.append(~out, text)
    (text, StringBuilder.take(~out))
}`,
        ['n=1', 'n=1("n=1", 2)n=1'],
    ],
    [
        'works in a field',
        `{
    let mut page = {title: "t", out: StringBuilder.empty()}
    StringBuilder.append(~page.out, dup(~page.title))
    StringBuilder.append(~page.out, StringBuilder.byteCount(~page.out))
    let text = StringBuilder.take(~page.out)
    StringBuilder.append(~page.out, "z")
    (text, StringBuilder.take(~page.out), page.title)
}`,
        ['t1', 'z', 't'],
    ],
    [
        'works in a vector',
        `try {
    let mut parts = Vector.array(3, StringBuilder.empty())
    StringBuilder.append(~parts[1], "a")
    StringBuilder.append(~parts[1], 2)
    let size = StringBuilder.byteCount(~parts[1])
    StringBuilder.append(~parts[0], size)
    for mut ~part in ~parts { StringBuilder.append(~part, "!") }
    (StringBuilder.take(~parts[0]), StringBuilder.take(~parts[1]), StringBuilder.take(~parts[2]))
} catch { _ -> ("", "", "") }`,
        ['2!', 'a2!', '!'],
    ],
    [
        'works in a List',
        `fn mark(mut ~parts, i) {
    for mut ~part in ~parts { StringBuilder.append(~part, i) }
}
{
    let mut parts = [StringBuilder.empty(), StringBuilder.empty()]
    mark(~parts, 1)
    mark(~parts, "é")
    let mut texts = []
    for mut part in parts {
        StringBuilder.append(~part, StringBuilder.byteCount(~part))
        texts = [StringBuilder.take(~part), ...texts]
    }
    texts
}`,
        ['1é3', '1é3'],
    ],
    [
        'works in a linear record',
        `type linear Job = {id: Int, log: StringBuilder}
fn note(mut ~job: mut ~Job, x) { StringBuilder.append(~job.log, x) }
fn finish(mut job: Job) {
    match job { mut Job.({id, log}) -> { let mut text = log
        (id, StringBuilder.take(~text)) } }
}
{
    let mut job = Job.({id: 7, log: StringBuilder.empty()})
    note(~job, "a")
    note(~job, 2)
    finish(job)
}`,
        [7, 'a2'],
    ],
    [
        'works in a map, where a copy is independent',
        `{
    let mut logs = Map.empty()
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "a")
    let _ = Map.insert(~logs, "x", out)
    let text = fn (mut found) { match found {
        mut Option.Some(b) -> { let mut b = b
            StringBuilder.append(~b, "!")
            StringBuilder.take(~b) }
        Option.None -> "none"
    } }
    (text(Map.get(~logs, "x")), text(Map.remove(~logs, "x")))
}`,
        ['a!', 'a!'],
    ],
    [
        'moves into a function that finishes it',
        `fn finish(mut out) {
    StringBuilder.append(~out, "!")
    StringBuilder.take(~out)
}
{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "a")
    let kept = dup(~out)
    (finish(out), finish(dup(~kept)), StringBuilder.byteCount(~kept))
}`,
        ['a!', 'a!', 1],
    ],
    [
        'replaces and drops builders',
        `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "dropped by assignment")
    out = StringBuilder.empty()
    StringBuilder.append(~out, "old")
    let mut old = out := StringBuilder.empty()
    StringBuilder.append(~out, "dropped at the end")
    let _ = dup(~out)
    StringBuilder.take(~old)
}`,
        'old',
    ],
    [
        'drops a builder when it throws',
        `fn build(fail) {
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "x")
    StringBuilder.append(~out, if fail { panic("stop") } else { 1 })
    StringBuilder.take(~out)
}
(build(false), try { build(true) } catch { Panic(message) -> message })`,
        ['x1', 'stop'],
    ],
    [
        'passes the natives as functions',
        `{
    let make = StringBuilder.empty
    let append = StringBuilder.append
    let count = StringBuilder.byteCount
    let take = StringBuilder.take
    let mut out = make()
    append(~out, "n=")
    append(~out, "é")
    (count(~out), take(~out), count(~out))
}`,
        [4, 'n=é', 0],
    ],
    [
        'builds a constant',
        `const text = {
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, (1, "a"))
    StringBuilder.take(~out)
}
text`,
        '(1, "a")',
    ],
];

/** A builder in a program's result is reported as its text. */
export const reportedBuilder: BuilderSample = [
    'is reported as its text',
    `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "a\\"é")
    (out, StringBuilder.empty(), 1)
}`,
    ['a"é', '', 1],
];
