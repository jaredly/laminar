// When a new version of a compiled program can take over from the running one, and which files
// the harness notices (docs/plans/hot-reload-compiled.md). No compiler is needed.
import { afterAll, describe, expect, it } from 'bun:test';
import {
    cpSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { changedDefinitions, disagreements, type HotBuild } from '@/src/hot/compiled/agreement.ts';
import { SourceWatch } from '@/src/hot/compiled/watch.ts';
import { contractCheckTarget, emitProject, prepareProject } from '@/src/platform-project.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-hot-agreement-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const platform = join(root, 'demo-io');
cpSync(join(import.meta.dir, '../examples/platforms/demo-io'), platform, { recursive: true });
const file = join(root, 'app.lm');
writeFileSync(file, '');

const app = `app { pf: platform "./demo-io" }
import pf.Console

type Shape := [Circle(Int), Dot]
type Point := {x: Int}
type Pair = {a: Int}

const size = 3

fn area(shape: Shape): Int {
    match shape {
        Circle(r) -> r * size
        Dot -> 0
    }
}
fn unwrap(p: Point): Int { p.x }
fn first(p: Pair): Int { p.a }

fn main() {
    let point = Point.{x: 1}
    Console.print("\${area(Circle(2))} \${unwrap(point)} \${first({a: 1})}")
}
`;

/** The program with some of its text replaced, as a version for a process that has `slots`. */
function build(slots: HotSlots, module: boolean, ...edits: [from: string, to: string][]): HotBuild {
    const text = edits.reduce((source, [from, to]) => {
        expect(source).toContain(from);
        return source.replace(from, to);
    }, app);
    const version = new HotVersion(slots, module);
    const project = prepareProject({
        file,
        text,
        sourceId: file,
        target: 'native',
        typeErrors: 'strict',
        writeGeneratedSources: false,
        resolveTarget: contractCheckTarget,
    });
    return { project, version, emitted: emitProject(project, { hot: version }) };
}

/** What stands between the program and an edit of it. */
function compare(...edits: [from: string, to: string][]) {
    const slots = new HotSlots();
    const old = build(slots, false);
    return disagreements(old, build(slots, true, ...edits));
}

describe('agreement', () => {
    it('allows edits of bodies and constants, and new definitions', () => {
        expect(compare()).toEqual([]);
        expect(compare(['r * size', 'r * r'], ['size = 3', 'size = 4'])).toEqual([]);
        expect(compare(['fn unwrap', 'fn more(n: Int): Int { n }\nfn unwrap'])).toEqual([]);
        // The first use of an operation needs nothing new of the host.
        expect(compare(['Console.print(', 'Console.write("x")\n    Console.print('])).toEqual([]);
    });

    it('names a definition that has another type or is gone', () => {
        const retyped = compare(
            ['first(p: Pair)', 'first(p: Pair, n: Int)'],
            ['first({a: 1})', 'first({a: 1}, 2)'],
        );
        expect(retyped).toMatchObject([{ kind: 'definition', name: 'first' }]);
        expect(retyped[0]!.newType).toContain('Int');
        const gone = compare(['fn first(p: Pair): Int { p.a }\n', ''], [' ${first({a: 1})}', '']);
        expect(gone).toMatchObject([{ kind: 'definition', name: 'first' }]);
        expect(gone[0]!.newType).toBeUndefined();
    });

    it('names a nominal type whose cases or payloads changed, and not its users', () => {
        expect(
            compare(
                ['Dot]', 'Dot, Square(Int)]'],
                ['Dot -> 0', 'Dot -> 0\n        Square(_) -> 1'],
            ),
        ).toEqual([
            {
                kind: 'type',
                name: 'Shape',
                oldType: '[Circle(Int), Dot]',
                newType: '[Circle(Int), Dot, Square(Int)]',
            },
        ]);
        expect(compare(['{x: Int}', '{x: Int, y: Int}'], ['{x: 1}', '{x: 1, y: 2}'])).toEqual([
            { kind: 'type', name: 'Point', oldType: '{x: Int}', newType: '{x: Int, y: Int}' },
        ]);
    });

    it('names the file of the platform that changed', () => {
        const slots = new HotSlots();
        const old = build(slots, false);
        const host = join(platform, 'host/c/main.c');
        const text = readFileSync(host, 'utf8');
        writeFileSync(host, `${text}\n/* edited */\n`);
        const next = build(slots, true);
        writeFileSync(host, text);
        expect(disagreements(old, next)).toMatchObject([
            { kind: 'platform', name: 'host/c/main.c' },
        ]);
    });

    it('names a hosted operation whose type changed', () => {
        const slots = new HotSlots();
        const old = build(slots, false);
        const console = join(platform, 'Console.lm');
        const text = readFileSync(console, 'utf8');
        writeFileSync(console, text.replace('waitKey :: (Int)', 'waitKey :: (Int, Int)'));
        const next = build(slots, true);
        writeFileSync(console, text);
        expect(disagreements(old, next)).toMatchObject([
            { kind: 'definition', name: 'Console.waitKey' },
        ]);
    });

    it('names an instance that is still used but has another ABI', () => {
        const slots = new HotSlots();
        const old = build(slots, false);
        const next = build(slots, true);
        const [index, slot] = [...next.version.claimed].find(([, s]) =>
            /area$/.test(s.definition),
        )!;
        next.version.claimed.delete(index);
        // Without the instance there is nothing to disagree about.
        expect(disagreements(old, next)).toEqual([]);
        next.version.claimed.set(99, { ...slot, index: 99, key: 'another' });
        expect(disagreements(old, next)).toMatchObject([{ kind: 'definition', name: 'area' }]);
    });
});

it('tells which definitions changed, whatever moved', () => {
    const slots = new HotSlots();
    const { program } = build(slots, false).project;
    const edited = (...edits: [string, string][]) =>
        changedDefinitions(program, build(slots, true, ...edits).project.program);
    expect(edited(['type Shape', '// A comment.\n\ntype Shape'])).toEqual([]);
    expect(edited(['r * size', 'r * r'])).toEqual(['area']);
    expect(edited(['fn unwrap', 'fn more(n: Int): Int { n }\nfn unwrap'])).toEqual(['more']);
});

describe('watching', () => {
    const entry = join(root, 'entry.lm');
    const other = join(root, 'other.lm');

    it('reports a file once, if its text changed', async () => {
        writeFileSync(entry, 'one');
        const watch = new SourceWatch(entry, 'one');
        expect(await watch.edited()).toBeUndefined();
        utimesSync(entry, new Date(), new Date(1e12));
        expect(await watch.edited()).toBeUndefined();
        writeFileSync(entry, 'two');
        expect(await watch.edited()).toBe('two');
        expect(await watch.edited()).toBeUndefined();
    });

    it('waits for an entry that is missing', async () => {
        writeFileSync(entry, 'one');
        const watch = new SourceWatch(entry, 'one');
        rmSync(entry);
        expect(await watch.edited()).toBeUndefined();
        writeFileSync(entry, 'two');
        expect(await watch.edited()).toBe('two');
    });

    it('notices an edit made after the text it is given was read', async () => {
        writeFileSync(entry, 'one');
        writeFileSync(other, 'new');
        const watch = new SourceWatch(entry, 'one');
        watch.follow([[other, 'old']]);
        expect(await watch.edited()).toBe('one');
        rmSync(other);
        expect(await watch.edited()).toBe('one');
        expect(await watch.edited()).toBeUndefined();
        watch.follow([]);
        writeFileSync(other, 'again');
        expect(await watch.edited()).toBeUndefined();
    });
});
