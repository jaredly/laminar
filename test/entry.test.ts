// Unit coverage for entry synthesis from top-level expressions, plus executable parity for
// headerless scripts run against a selected platform.
import { describe, expect, it } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSource } from '../src/parse.ts';
import type { HeaderItem, ImportItem, Linear, TopItem } from '../src/frontend/ast.ts';
import { synthesizeEntry, type SynthesizeEntryOptions } from '../src/document-cells.ts';
import { checkingOrder, prepareFile } from '../src/frontend/dependencies.ts';
import { analyzeUnit } from '../src/frontend/unit-check.ts';
import { analyzeText } from './unit-items.ts';
import { SourceRegistry } from '../src/sources.ts';
import { pureMode } from '../src/frontend/mode.ts';

/** Parse a file, failing the test if it does not parse cleanly. */
function parse(text: string): TopItem[] {
    const report = parseSource(text);
    expect(report.diagnostics).toEqual([]);
    const items = report.items.flatMap((parsed) => (parsed.kind === 'valid' ? [parsed.value] : []));
    expect(items.length).toBe(report.items.length);
    return items;
}

const unitContract = { signature: '() => ()', result: '()', arity: 0, unitResult: true };
const whole = (items: TopItem[]): SynthesizeEntryOptions => ({
    contract: unitContract,
    linkStart: items.length ? items[items.length - 1]!.loc + 1000 : 0,
});

describe('synthesizeEntry', () => {
    it('drops every expression value into a synthesized fn main at the first expression', () => {
        const text = `fn helper(x) { x }
helper(1)
const TWO = 2
TWO
`;
        const items = parse(text);
        // Items: fn helper, helper(1), const TWO, TWO.
        const firstExpr = items[1]! as Linear;
        const lastExpr = items[3]! as Linear;
        const result = synthesizeEntry(items, whole(items));
        expect(result.kind).toBe('synthesized');
        if (result.kind !== 'synthesized') return;
        // The synthesized main stands where the first expression stood; the other expressions
        // are gone, and the definitions are kept, by reference.
        expect(result.items.length).toBe(3);
        expect(result.items[0]).toBe(items[0]);
        expect(result.items[2]).toBe(items[2]);
        const main = result.items[1]!;
        expect(main.type).toBe('fn');
        if (main.type !== 'fn') return;
        expect(main.name).toBe('main');
        expect(main.args).toEqual([]);
        expect(main.loc).toBe(firstExpr.loc);
        expect((main as { ann?: unknown }).ann).toBeUndefined();
        expect(result.loc).toBe(firstExpr.loc);
        // The body drops each expression value and ends in unit.
        expect(main.body).toEqual({
            type: 'let',
            pat: { type: 'drop', loc: firstExpr.loc },
            value: firstExpr,
            body: {
                type: 'let',
                pat: { type: 'drop', loc: lastExpr.loc },
                value: lastExpr,
                body: { type: 'tuple', items: [], loc: lastExpr.loc },
                loc: lastExpr.loc,
            },
            loc: firstExpr.loc,
        });
    });

    it('keeps every written loc and the file order of definitions', () => {
        const text = `const A = 1
1 + A
fn helper(x) { x + A }
helper(2)
`;
        const items = parse(text);
        const result = synthesizeEntry(items, whole(items));
        expect(result.kind).toBe('synthesized');
        if (result.kind !== 'synthesized') return;
        // Both definitions stay; the two expressions are replaced by one fn at the first.
        expect(result.items.map((item) => item.type)).toEqual(['const', 'fn', 'fn']);
        expect(result.items[1]!.loc).toBe(items[1]!.loc);
        // The body keeps the original expression nodes, with their own locs.
        const main = result.items[1]!;
        if (main.type !== 'fn') return;
        const body = main.body as Extract<Linear, { type: 'let' }> & {
            value: Linear;
            body: Linear;
        };
        expect(body.value).toBe(items[1] as Linear);
        expect(body.body).not.toBe(items[3] as Linear);
        expect(body.value.loc).toBe(items[1]!.loc);
        expect(body.body.loc).toBe(items[3]!.loc);
        const inner = body.body as Extract<Linear, { type: 'let' }> & {
            value: Linear;
            body: Linear;
        };
        expect(inner.value).toBe(items[3] as Linear);
        expect(inner.value.loc).toBe(items[3]!.loc);
        expect(inner.body).toEqual({ type: 'tuple', items: [], loc: items[3]!.loc });
    });

    it('does not mutate the parsed items', () => {
        const text = `helper(1)
helper(2)
`;
        const items = parse(text);
        const before = [...items];
        const result = synthesizeEntry(items, whole(items));
        expect(result.kind).toBe('synthesized');
        // The input array and its nodes are untouched; the result is a new array.
        expect(items).toEqual(before);
        expect(items.length).toBe(2);
        if (result.kind !== 'synthesized') return;
        expect(result.items).not.toBe(items);
        expect(result.items.length).toBe(1);
    });

    it('drops a single expression and returns unit, with no result tail', () => {
        const text = `helper(1)
`;
        const items = parse(text);
        const result = synthesizeEntry(items, whole(items));
        expect(result.kind).toBe('synthesized');
        if (result.kind !== 'synthesized') return;
        const main = result.items[0]!;
        if (main.type !== 'fn') return;
        expect(main.body).toEqual({
            type: 'let',
            pat: { type: 'drop', loc: items[0]!.loc },
            value: items[0] as Linear,
            body: { type: 'tuple', items: [], loc: items[0]!.loc },
            loc: items[0]!.loc,
        });
    });

    it('wraps nothing when main exists and there are no expressions', () => {
        const text = `fn main() { 1 }
`;
        const items = parse(text);
        expect(synthesizeEntry(items, whole(items))).toEqual({ kind: 'none' });
    });

    it('wraps nothing when there are no expressions', () => {
        const text = `fn helper(x) { x }
const A = 1
test "one" { helper(1) }
`;
        const items = parse(text);
        expect(synthesizeEntry(items, whole(items))).toEqual({ kind: 'none' });
    });

    it('does not treat a const, type or import named main as a main definition', () => {
        // A `main` of any other kind is left to the existing duplicate/conflict diagnostics.
        for (const text of [
            `const main = 1
main
`,
            `type main := Int
main
`,
        ]) {
            const items = parse(text);
            expect(synthesizeEntry(items, whole(items))).toEqual({ kind: 'none' });
        }
    });

    it('does not treat expressions inside an impl as top-level expressions', () => {
        const text = `type Foo := Int
impl Foo {
    fn bar(x) { x }
}
`;
        const items = parse(text);
        expect(synthesizeEntry(items, whole(items))).toEqual({ kind: 'none' });
    });

    it('reports entry-needs-main at the first expression when the contract main takes arguments', () => {
        const text = `helper(1)
helper(2)
`;
        const items = parse(text);
        const result = synthesizeEntry(items, {
            contract: { signature: '(Config) => ()', result: '()', arity: 1, unitResult: true },
            linkStart: items.length + 1000,
        });
        expect(result).toEqual({
            kind: 'error',
            code: 'entry-needs-main',
            message:
                "This platform's `main` takes arguments (signature `(Config) => ()`), so top-level expressions cannot supply it. Define `fn main(...)`.",
            loc: items[0]!.loc,
        });
    });

    it('reports entry-needs-main with the contract result type when main returns a value', () => {
        const text = `1 + 2
`;
        const items = parse(text);
        const result = synthesizeEntry(items, {
            contract: { signature: '() => Int', result: 'Int', arity: 0, unitResult: false },
            linkStart: items.length + 1000,
        });
        expect(result).toEqual({
            kind: 'error',
            code: 'entry-needs-main',
            message:
                "This platform's `main` returns `Int`, not `()` (signature `() => Int`), so top-level expressions cannot supply it. Define `fn main(...)`.",
            loc: items[0]!.loc,
        });
    });

    it('reports the conflict error when main and expressions are together', () => {
        const text = `fn main() { 1 }
helper(2)
`;
        const items = parse(text);
        const result = synthesizeEntry(items, whole(items));
        expect(result).toEqual({
            kind: 'error',
            code: 'unreachable-top-level-expression',
            message: 'Top-level expressions in this application never run',
            loc: items[1]!.loc,
            mainLoc: items[0]!.loc,
        });
    });

    it('excludes appended link and probe text at or after linkStart', () => {
        // The linked entry.lm ends in `()`, a top-level expression that is not user code.
        const text = `helper(1)
()
`;
        const items = parse(text);
        const linkStart = items[1]!.loc;
        const result = synthesizeEntry(items, { contract: unitContract, linkStart });
        expect(result.kind).toBe('synthesized');
        if (result.kind !== 'synthesized') return;
        // Only the user expression joins the body; the appended `()` stays where it was.
        expect(result.items.length).toBe(2);
        const main = result.items[0]!;
        if (main.type !== 'fn') return;
        expect(main.body).toEqual({
            type: 'let',
            pat: { type: 'drop', loc: items[0]!.loc },
            value: items[0] as Linear,
            body: { type: 'tuple', items: [], loc: items[0]!.loc },
            loc: items[0]!.loc,
        });
        expect(result.items[1]).toBe(items[1]);
    });

    it('wraps nothing when every expression is appended text', () => {
        const text = `fn platformRun() { driver() }
()
`;
        const items = parse(text);
        const linkStart = items[0]!.loc + 'fn platformRun() { driver() }'.length;
        expect(synthesizeEntry(items, { contract: unitContract, linkStart })).toEqual({
            kind: 'none',
        });
    });
});

describe('the rewritten items round-trip through preparation and checking', () => {
    const script = `fn double(x) { x * 2 }
double(21)
`;

    it('checks as if main were hand-written', () => {
        const items = parse(script);
        const wrapped = synthesizeEntry(items, whole(items));
        expect(wrapped.kind).toBe('synthesized');
        if (wrapped.kind !== 'synthesized') return;

        // Dependency analysis sees ordinary definitions and nothing left as an expression.
        const prepared = prepareFile(wrapped.items);
        expect(prepared.errors).toEqual([]);
        const order = checkingOrder(prepared);
        expect(order.every((unit) => unit.kind === 'functions')).toBe(true);
        const names = order
            .flatMap((unit) => (unit.kind === 'functions' ? unit.functions.map((f) => f.name) : []))
            .sort();
        expect(names).toEqual(['double', 'main']);

        // The checker accepts it the way it accepts a hand-written `fn main`.
        const source = { id: 'roundtrip', path: 'Roundtrip.lm', text: script };
        const checked = analyzeUnit(source, {
            sources: new SourceRegistry([source]),
            policy: pureMode,
            items: wrapped.items as readonly Exclude<TopItem, ImportItem | HeaderItem>[],
        });
        expect(checked.diagnostics).toEqual([]);
        expect([...checked.interface.values.keys()].sort()).toEqual(['double', 'main']);

        // And it is the same program shape as the hand-written equivalent.
        const handwritten = analyzeText(
            {
                id: 'handwritten',
                path: 'Handwritten.lm',
                text: 'fn double(x) { x * 2 }\nfn main() { double(21) }',
            },
            { sources: new SourceRegistry(), policy: pureMode },
        );
        expect([...handwritten.interface.values.keys()].sort()).toEqual(['double', 'main']);
    });
});

// Exercise the current script runner: `main()` plays the role of an entry driver for the
// hand-written function. Every expression's value is dropped, so a script prints only what it
// writes, exactly like the synthesized entry.
describe('platformless script entry on the reference host', () => {
    function run(source: string, typeErrors: 'strict' | 'defer' = 'strict') {
        const dir = mkdtempSync(join(tmpdir(), 'laminar-script-main-'));
        try {
            const file = join(dir, 'script.lm');
            writeFileSync(file, source);
            const { status, stdout, stderr, error } = spawnSync(
                process.execPath,
                [
                    join(import.meta.dir, '../cli/laminar.ts'),
                    'run',
                    file,
                    '--platform',
                    testPlatformDirectory,
                    '--target',
                    'reference',
                    '--type-errors',
                    typeErrors,
                ],
                { encoding: 'utf8' },
            );
            if (error) throw error;
            return { status, stdout, stderr };
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }

    it('runs silently, dropping every expression value like an explicit zero-argument main', () => {
        const script = `"discarded"
answer()
fn answer() { 42 }
`;
        const explicit = `fn main() {
    "discarded"
    answer()
}
main()
fn answer() { 42 }
`;
        const result = run(script);
        expect(result).toEqual({ status: 0, stdout: '', stderr: '' });
        expect(run(explicit)).toEqual(result);
    });

    it('stops at the same first failing expression as an explicit main', () => {
        const script = `panic("first expression failed")
panic("second expression failed")
42
`;
        const explicit = `fn main() {
    panic("first expression failed")
    panic("second expression failed")
    42
}
main()
`;
        for (const source of [script, explicit]) {
            const { status, stdout, stderr } = run(source, 'defer');
            expect(status).toBe(1);
            expect(stdout).toBe('');
            expect(stderr).toContain('first expression failed');
            expect(stderr).not.toContain('second expression failed');
        }
    });

    it('does not call a function just because it is named main', () => {
        expect(run('fn main() { panic("not an entry") }\n')).toEqual({
            status: 0,
            stdout: '',
            stderr: '',
        });
    });
});

// Phase 3 of docs/done/retire-implicit-main.md (decision 4): a test run ignores top-level
// expressions, so one that cannot compile cannot fail `laminar test`. This covers both a
// header-less file (bundled default platform) and an explicit-platform application.
describe('laminar test with a broken top-level expression (retire-implicit-main decision 4)', () => {
    const cli = (args: string[]) => {
        const { status, stdout, stderr, error } = spawnSync(
            process.execPath,
            [join(import.meta.dir, '../cli/laminar.ts'), ...args],
            { encoding: 'utf8' },
        );
        if (error) throw error;
        return { status, stdout, stderr };
    };

    it('does not fail the run for an expression that cannot compile', () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-test-expr-'));
        try {
            const file = join(directory, 'tests.lm');
            writeFileSync(
                file,
                'fn double(x) { x * 2 }\ntest "doubles" { assert(double(2) == 4) }\nmissingName()\n',
            );
            const result = cli(['test', file]);
            expect(result.stderr).toBe('');
            expect(result.stdout).toContain('1 passed, 0 failed');
            expect(result.status).toBe(0);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('does not fail an explicit-platform application either', () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-test-expr-'));
        try {
            // A platform app with an explicit main and a broken expression (which would otherwise
            // be unreachable-top-level-expression); the expression is blanked, so the test runs.
            cpSync(testPlatformDirectory, join(directory, 'platform'), { recursive: true });
            const file = join(directory, 'tests.lm');
            writeFileSync(
                file,
                [
                    'app { pf: platform "./platform" }',
                    'fn main() { () }',
                    'fn double(x) { x * 2 }',
                    'test "doubles" { assert(double(2) == 4) }',
                    'missingName()',
                    '',
                ].join('\n'),
            );
            const result = cli(['test', file]);
            expect(result.stderr).toBe('');
            expect(result.stdout).toContain('1 passed, 0 failed');
            expect(result.status).toBe(0);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});
