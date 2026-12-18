// Unit coverage for the implicit-main AST rewrite, plus executable parity for standalone scripts.
import { describe, expect, it } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSource } from '../src/parse.ts';
import type { HeaderItem, ImportItem, Linear, TopItem } from '../src/frontend/ast.ts';
import { wrapImplicitMain } from '../src/implicit-main.ts';
import { checkingOrder, prepareFile } from '../src/frontend/dependencies.ts';
import { analyzeUnit } from '../src/frontend.ts';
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

const whole = (items: TopItem[]): { arity: number; linkStart: number } => ({
    arity: 0,
    linkStart: items.length ? items[items.length - 1]!.loc + 1000 : 0,
});

describe('wrapImplicitMain', () => {
    it('folds the expressions into a synthesized fn main at the first expression', () => {
        const text = `fn helper(x) { x }
helper(1)
const TWO = 2
TWO
`;
        const items = parse(text);
        // Items: fn helper, helper(1), const TWO, TWO.
        const firstExpr = items[1]! as Linear;
        const lastExpr = items[3]! as Linear;
        const result = wrapImplicitMain(items, whole(items));
        expect(result.kind).toBe('wrapped');
        if (result.kind !== 'wrapped') return;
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
        // The body is block sequencing: the earlier value is dropped, the last is the tail.
        expect(main.body).toEqual({
            type: 'let',
            pat: { type: 'drop', loc: firstExpr.loc },
            value: firstExpr,
            body: lastExpr,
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
        const result = wrapImplicitMain(items, whole(items));
        expect(result.kind).toBe('wrapped');
        if (result.kind !== 'wrapped') return;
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
        expect(body.body).toBe(items[3] as Linear);
        expect(body.value.loc).toBe(items[1]!.loc);
        expect(body.body.loc).toBe(items[3]!.loc);
    });

    it('does not mutate the parsed items', () => {
        const text = `helper(1)
helper(2)
`;
        const items = parse(text);
        const before = [...items];
        const result = wrapImplicitMain(items, whole(items));
        expect(result.kind).toBe('wrapped');
        // The input array and its nodes are untouched; the result is a new array.
        expect(items).toEqual(before);
        expect(items.length).toBe(2);
        if (result.kind !== 'wrapped') return;
        expect(result.items).not.toBe(items);
        expect(result.items.length).toBe(1);
    });

    it('wraps a single expression as the tail, with no dropped let', () => {
        const text = `helper(1)
`;
        const items = parse(text);
        const result = wrapImplicitMain(items, whole(items));
        expect(result.kind).toBe('wrapped');
        if (result.kind !== 'wrapped') return;
        const main = result.items[0]!;
        if (main.type !== 'fn') return;
        expect(main.body).toBe(items[0] as Linear);
    });

    it('wraps nothing when main exists and there are no expressions', () => {
        const text = `fn main() { 1 }
`;
        const items = parse(text);
        expect(wrapImplicitMain(items, whole(items))).toEqual({ kind: 'none' });
    });

    it('wraps nothing when there are no expressions', () => {
        const text = `fn helper(x) { x }
const A = 1
test "one" { helper(1) }
`;
        const items = parse(text);
        expect(wrapImplicitMain(items, whole(items))).toEqual({ kind: 'none' });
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
            expect(wrapImplicitMain(items, whole(items))).toEqual({ kind: 'none' });
        }
    });

    it('does not treat expressions inside an impl as top-level expressions', () => {
        const text = `type Foo := Int
impl Foo {
    fn bar(x) { x }
}
`;
        const items = parse(text);
        expect(wrapImplicitMain(items, whole(items))).toEqual({ kind: 'none' });
    });

    it('reports the arity error at the first expression', () => {
        const text = `helper(1)
helper(2)
`;
        const items = parse(text);
        const result = wrapImplicitMain(items, { arity: 1, linkStart: items.length + 1000 });
        expect(result).toEqual({
            kind: 'error',
            code: 'implicit-main-args',
            message:
                "This platform's `main` takes arguments, so it cannot be implicit. Define `fn main(...)`.",
            loc: items[0]!.loc,
        });
    });

    it('reports the conflict error when main and expressions are together', () => {
        const text = `fn main() { 1 }
helper(2)
`;
        const items = parse(text);
        const result = wrapImplicitMain(items, whole(items));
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
        const result = wrapImplicitMain(items, { arity: 0, linkStart });
        expect(result.kind).toBe('wrapped');
        if (result.kind !== 'wrapped') return;
        // Only the user expression joins the body; the appended `()` stays where it was.
        expect(result.items.length).toBe(2);
        const main = result.items[0]!;
        if (main.type !== 'fn') return;
        expect(main.body).toBe(items[0] as Linear);
        expect(result.items[1]).toBe(items[1]);
    });

    it('wraps nothing when every expression is appended text', () => {
        const text = `fn platformRun() { driver() }
()
`;
        const items = parse(text);
        const linkStart = items[0]!.loc + 'fn platformRun() { driver() }'.length;
        expect(wrapImplicitMain(items, { arity: 0, linkStart })).toEqual({ kind: 'none' });
    });
});

describe('the rewritten items round-trip through preparation and checking', () => {
    const script = `fn double(x) { x * 2 }
double(21)
`;

    it('checks as if main were hand-written', () => {
        const items = parse(script);
        const wrapped = wrapImplicitMain(items, whole(items));
        expect(wrapped.kind).toBe('wrapped');
        if (wrapped.kind !== 'wrapped') return;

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
        const handwritten = analyzeUnit(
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

// No bundled compatibility package remains. Exercise the current script runner: `main()`
// plays the role of an entry driver for the hand-written function, using the same result display.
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

    it('prints the same final result as a call to an explicit zero-argument main', () => {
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
        expect(result).toEqual({ status: 0, stdout: '42\n', stderr: '' });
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

// Phase 1 of docs/plans/retire-implicit-main.md (decision 4). A broken top-level expression must not
// fail `laminar test`. Expected to fail until phase 3 blanks expressions in the test path.
describe('laminar test with a broken top-level expression (retire-implicit-main decision 4)', () => {
    it.failing('does not fail the run for an expression that cannot compile', () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-test-expr-'));
        try {
            const file = join(directory, 'tests.lm');
            writeFileSync(
                file,
                'fn double(x) { x * 2 }\ntest "doubles" { assert(double(2) == 4) }\nmissingName()\n',
            );
            const { status, stdout, stderr, error } = spawnSync(
                process.execPath,
                [join(import.meta.dir, '../cli/laminar.ts'), 'test', file],
                { encoding: 'utf8' },
            );
            if (error) throw error;
            expect(stderr).toBe('');
            expect(stdout).toContain('1 passed, 0 failed');
            expect(status).toBe(0);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});
