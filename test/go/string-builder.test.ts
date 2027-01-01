/**
 * How `StringBuilder` is stored in Go, and that no builder's buffer is another's. What its programs
 * give is in `test/string-builder.test.ts`.
 */
import { afterAll, expect, it } from 'bun:test';
import { goTarget } from '@/src/backend/target.ts';
import { executionEnabled, expectRun } from '../backend/backends.ts';
import { compileSource } from '../backend/checked-source.ts';
import { build, checked, emitted, removeStages } from '../boundary/go-reference.ts';

afterAll(removeStages);
const go = it.skipIf(!executionEnabled('go'));
const emit = (source: string) => compileSource(source, { target: goTarget('string-builder') }).code;

it('appends displayed text to the buffer, and quotes only inside a tuple', () => {
    const code = emit(`{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "a")
    StringBuilder.append(~out, ("a", 1))
    StringBuilder.take(~out)
}`);
    expect(code).toContain('struct { text []byte }');
    expect(code).toContain('out.text = append(out.text, arg1...)');
    expect(code).toContain('quoteDisplay(v.item0)');
    expect(code).not.toContain('strings.Builder');
});

go(
    'runs without any String in the program',
    async () => {
        const source = `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, 12345)
    (StringBuilder.byteCount(~out), out)
}`;
        await expectRun('go', source, { expected: [5, '12345'] });
    },
    120_000,
);

/** Every copy is made with room left in the buffer that it is of, and then both are written. */
const copies = `fn fill(mut ~out, n) {
    StringBuilder.append(~out, "0123456789")
    for i in 0..n { StringBuilder.append(~out, "x") }
}
fn hold(b) {
    let mut c = dup(~b)
    StringBuilder.append(~c, "!")
    (b, StringBuilder.take(~c), b)
}
{
    let mut a = StringBuilder.empty()
    fill(~a, 3)
    let kept = dup(~a)
    let mut b = dup(~a)
    let pair = (kept, kept)
    StringBuilder.append(~a, "a")
    StringBuilder.append(~b, "b")
    let again = dup(~a)
    let text = StringBuilder.take(~a)
    fill(~a, 0)
    let mut chosen = if StringBuilder.byteCount(~a) > 5 { dup(~a) } else { StringBuilder.empty() }
    StringBuilder.append(~chosen, "c")
    StringBuilder.append(~a, "d")
    let mut pages = [:{out: dup(~a)}, {out: dup(~a)}:]
    for mut ~page in ~pages { StringBuilder.append(~page.out, "e") }
    let mut moved = a
    StringBuilder.append(~moved, "f")
    (pair, hold(kept), again, text, b, chosen, pages, moved)
}`;
const ten = '0123456789';
const copied = [
    [`${ten}xxx`, `${ten}xxx`],
    [`${ten}xxx`, `${ten}xxx!`, `${ten}xxx`],
    `${ten}xxxa`,
    `${ten}xxxa`,
    `${ten}xxxb`,
    `${ten}c`,
    [[`${ten}de`], [`${ten}de`]],
    `${ten}df`,
];

go(
    'keeps every copy apart from later appends and takes',
    async () => {
        await expectRun('reference', copies, { expected: copied });
        await expectRun('go', copies, { expected: copied });
    },
    120_000,
);

/** Two pages, where one is a copy of the other, which the host then adds to in turn. */
const HOST = `package main

import lm "host/laminar_generated/bindings"

type host struct{}

func main() {
	i, failure := lm.New(host{})
	if failure != nil {
		panic(failure)
	}
	page := i.Start().Value
	for n := int64(0); n < 20; n++ {
		i.Add(&page, n)
	}
	copy := lm.Probe_Page_dup(page)
	i.Add(&page, 1)
	i.Add(&copy, 2)
	println(i.Text(&page).Value)
	println(i.Text(&copy).Value)
}
`;

go(
    'lets a host hold and copy one that an opaque type hides',
    () => {
        const files = emitted({
            module: [
                'Probe',
                `type Probe = {}
impl Probe {
    type opaque Page = {out: StringBuilder}
    start :: () => mut Page
    fn start() { Page.({out: StringBuilder.empty()}) }
    add :: (mut ~Page, Int) => ()
    fn add(mut ~page, n) { StringBuilder.append(~page.out, n) }
    text :: (mut ~Page) => String
    fn text(mut ~page) { StringBuilder.take(~page.out) }
}
`,
            ],
            app: `import pf.Probe
start :: () => mut Probe.Page
fn start() { Probe.start() }
add :: (mut ~Probe.Page, Int) => ()
fn add(mut ~page, n) { Probe.add(~page, n) }
text :: (mut ~Probe.Page) => String
fn text(mut ~page) { Probe.text(~page) }`,
            exports: ['start', 'add', 'text'],
        });
        const root = build(files, HOST);
        const digits = Array.from({ length: 20 }, (_, n) => n).join('');
        expect(checked(root, 'sh', ['-c', './host 2>&1'])).toBe(`${digits}1\n${digits}2\n`);
    },
    120_000,
);
