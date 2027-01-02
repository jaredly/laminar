import { describe, expect, it } from 'bun:test';
import {
    checkReplCell,
    prepareReplCell,
    describeReplPrelude,
    evaluateReplCell,
    formatReplValue,
    replayReplLedger,
    runReplCell,
    type ReplFragment,
    type ReplOptions,
    type ReplOutcome,
} from '../src/repl.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
import { starterExamples } from '../web/starter-examples.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import type { SourceRegistry } from '../src/sources.ts';
import { BackendDiagnostic } from '../src/backend/target.ts';
import { runWasmValue } from '../src/backends/wasm/run.ts';
import { compileWebWasm } from '../web/wasm-program.ts';
import '../web/bundled-platform-files.ts';

/** What a client does: keep the ledger, and commit a fragment only from a success. */
class Session {
    ledger: ReplFragment[] = [];
    private count = 0;
    programs: { program: TypedProgram; source: string }[] = [];
    constructor(private options: ReplOptions = {}) {}
    submit(text: string): ReplOutcome & { id: string } {
        const id = `cell-${++this.count}`;
        const outcome = runReplCell(
            this.ledger,
            { id, text },
            {
                ...this.options,
                onProgram: (program, source) => this.programs.push({ program, source }),
            },
        );
        if (outcome.kind === 'declared' || (outcome.kind === 'value' && outcome.fragment))
            this.ledger.push((outcome as { fragment: ReplFragment }).fragment);
        return { ...outcome, id };
    }
}

const value = (outcome: ReplOutcome) => {
    if (outcome.kind !== 'value')
        throw new Error(`expected a value, got ${JSON.stringify(outcome)}`);
    return `${outcome.value} : ${outcome.type}`;
};
const messages = (outcome: ReplOutcome) =>
    outcome.kind === 'error' ? outcome.diagnostics.map((d) => d.message) : [];
const codes = (outcome: ReplOutcome) =>
    outcome.kind === 'error' ? outcome.diagnostics.map((d) => d.code) : [];

describe('incremental definitions', () => {
    it('runs the plan example across three cells', () => {
        const s = new Session();
        const first = s.submit('fn inc(n) { n + 1 }\nfn base() { 40 }');
        expect(first.kind).toBe('declared');
        if (first.kind === 'declared')
            expect(first.declared).toEqual([
                { name: 'inc', kind: 'function', type: '(Int) ={![]}> mut Int' },
                { name: 'base', kind: 'function', type: '() ={![]}> mut Int' },
            ]);
        expect(value(s.submit('inc(base())'))).toBe('41 : Int');
        const third = s.submit('fn twiceMore(n) { inc(inc(n)) }\ntwiceMore(base())');
        expect(value(third)).toBe('42 : Int');
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1', 'cell-3']);
        expect(value(s.submit('twiceMore(1)'))).toBe('3 : Int');
    });

    it('defines types and uses them in later cells', () => {
        const s = new Session();
        const declared = s.submit('type Point = {x: Int, y: Int}\nalias Id = Int');
        expect(declared.kind === 'declared' && declared.declared).toEqual([
            { name: 'Point', kind: 'type' },
            { name: 'Id', kind: 'type' },
        ]);
        s.submit('fn norm1(p: Point): Id { 1 }');
        expect(value(s.submit('norm1(Point.{x: 1, y: 2})'))).toBe('1 : Int');
    });

    it('accepts several declarations and mutually recursive groups in one cell', () => {
        const s = new Session();
        expect(
            s.submit(
                [
                    'fn isEven(n: Int): Bool { if n == 0 { true } else { isOdd(n - 1) } }',
                    'fn isOdd(n: Int): Bool { if n == 0 { false } else { isEven(n - 1) } }',
                    'fn limit() { 10 }',
                ].join('\n'),
            ).kind,
        ).toBe('declared');
        expect(value(s.submit('isEven(limit())'))).toBe('true : Bool');
    });

    it('keeps explicit signatures with their definitions and supports recursion', () => {
        const s = new Session();
        const added = s.submit(
            'fact :: (mut Int) => mut Int\nfn fact(mut n) { if !n <= 1 { 1 } else { !n * fact(n - 1) } }',
        );
        expect(added.kind === 'declared' && added.declared.map((d) => d.name)).toEqual(['fact']);
        expect(value(s.submit('fact(10)'))).toBe('3628800 : Int');
    });

    it('rejects a signature whose definition is not in the same cell', () => {
        const s = new Session();
        const alone = s.submit('f :: (Int) => Int');
        expect(alone.kind).toBe('error');
        expect(codes(alone)).toEqual(['repl-orphan-signature']);
        expect(s.ledger).toEqual([]);
        // The failed cell left nothing for a later definition to bind to.
        expect(s.submit('fn f(x) { x }').kind).toBe('declared');
    });

    it('does not run a declaration-only cell', () => {
        let runs = 0;
        const s = new Session({ onProgram: () => runs++ });
        s.submit('fn loop(n: Int): Int { loop(n) }');
        expect(runs).toBe(0);
        expect(s.programs).toEqual([]);
    });

    it('reports blank and comment-only cells as no-ops', () => {
        const s = new Session();
        for (const text of ['', '   \n\n', '// just a thought', '/* block */\n// more']) {
            expect(s.submit(text).kind).toBe('noop');
        }
        expect(s.ledger).toEqual([]);
    });
});

describe('expressions', () => {
    it('shows each value with its inferred type', () => {
        const s = new Session();
        expect(value(s.submit('1 + 2'))).toBe('3 : Int');
        expect(value(s.submit('1.5'))).toBe('1.5 : Float');
        expect(value(s.submit('2.0'))).toBe('2.0 : Float');
        expect(value(s.submit('"hi\\n"'))).toBe('"hi\\n" : String');
        expect(value(s.submit("'x'"))).toBe("'x' : Char");
        expect(value(s.submit('true'))).toBe('true : Bool');
        expect(value(s.submit('()'))).toBe('() : ()');
        expect(value(s.submit('(1, "a", [1, 2])'))).toBe(
            '(1, "a", [1, 2]) : (Int, String, List(Int))',
        );
        expect(value(s.submit('{a: 1, b: "x"}'))).toBe('{a: 1, b: "x"} : {a: Int, b: String}');
        expect(value(s.submit('Some(3)'))).toBe('Some(3) : Option(Int)');
        expect(value(s.submit('[:1, 2:]'))).toBe('[:1, 2:] : Vector(Int)');
        expect(value(s.submit('[Some(1), None]'))).toBe('[Some(1), None] : List(Option(Int))');
    });

    it('displays a unit result for a unit expression', () => {
        const s = new Session();
        s.submit('fn nothing() { () }');
        expect(value(s.submit('nothing()'))).toBe('() : ()');
    });

    it('does not remember a value: evaluating again needs another submission', () => {
        const s = new Session();
        s.submit('fn base() { 40 }');
        s.submit('base() + 1');
        expect(s.ledger.map((f) => f.text)).toEqual(['fn base() { 40 }']);
        expect(s.submit('base() + 1').kind).toBe('value');
    });

    it('stays strict: a type error is refused before anything runs', () => {
        const s = new Session();
        const bad = s.submit('1 + "a"');
        expect(bad.kind === 'error' && bad.phase).toBe('check');
        expect(s.programs).toEqual([]);
    });
});

describe('mixed cells', () => {
    it('commits the declarations of a cell whose expression succeeds', () => {
        const s = new Session();
        const out = s.submit('fn double(n) { n * 2 }\ndouble(21)');
        expect(value(out)).toBe('42 : Int');
        expect(out.kind === 'value' && out.fragment?.text).toBe('fn double(n) { n * 2 }');
        expect(value(s.submit('double(4)'))).toBe('8 : Int');
    });

    it('commits nothing when the expression fails to check', () => {
        const s = new Session();
        s.submit('fn keep() { 1 }');
        const out = s.submit('fn extra(n) { n }\nextra(1) + "a"');
        expect(out.kind).toBe('error');
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1']);
        expect(s.submit('extra(1)').kind).toBe('error');
        expect(value(s.submit('keep()'))).toBe('1 : Int');
    });

    it('rolls a mixed cell back when fuel runs out, keeping earlier declarations', () => {
        const s = new Session({ limits: { maxSteps: 5_000 } });
        s.submit('fn keep() { 1 }');
        const out = s.submit(
            'fn spin(n: Int): Int { if n == 0 { 0 } else { 1 + spin(n - 1) } }\nspin(1000000)',
        );
        expect(out.kind === 'error' && out.phase).toBe('runtime');
        expect(codes(out)).toEqual(['reference-step-limit']);
        expect(messages(out)[0]).toContain('step limit');
        // The cell's own declaration was not committed; the session is unchanged and still works.
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1']);
        expect(s.submit('spin(1)').kind).toBe('error');
        expect(value(s.submit('keep() + 1'))).toBe('2 : Int');
        // The same function is accepted when the expression stays within budget.
        const ok = s.submit(
            'fn spin(n: Int): Int { if n == 0 { 0 } else { 1 + spin(n - 1) } }\nspin(10)',
        );
        expect(value(ok)).toBe('10 : Int');
    });

    it('places a step-limit fault in the cell that wrote the code', () => {
        const s = new Session({ limits: { maxSteps: 500 } });
        s.submit('fn spin(n: Int): Int { spin(n + 1) }');
        const out = s.submit('spin(0)');
        expect(out.kind).toBe('error');
        if (out.kind !== 'error') return;
        expect(out.diagnostics[0]!.primary?.cell).toBe('cell-1');
    });

    it('allows only one expression, and only after the declarations', () => {
        const s = new Session();
        const twice = s.submit('1\n2');
        expect(codes(twice)).toEqual(['repl-second-expression']);
        const after = s.submit('1\nfn f(x) { x }');
        expect(codes(after)).toEqual(['repl-declaration-after-expression']);
        expect(s.ledger).toEqual([]);
    });
});

describe('diagnostics', () => {
    it('points a duplicate definition back at the first cell', () => {
        const s = new Session();
        s.submit('fn same(n) { n }');
        const out = s.submit('// again\nfn same(n) { n + 1 }');
        expect(out.kind).toBe('error');
        if (out.kind !== 'error') return;
        expect(out.phase).toBe('check');
        const d = out.diagnostics[0]!;
        expect(d.code).toBe('duplicate-definition');
        expect(d.primary).toMatchObject({ cell: 'cell-2', line: 2, column: 1 });
        expect(d.related.map((r) => [r.cell, r.line])).toEqual([['cell-1', 1]]);
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1']);
    });

    it('maps type errors to local positions in the new cell', () => {
        const s = new Session();
        s.submit('fn id(x) { x }');
        const out = s.submit('fn k() { 1 }\nid(1) + "a"');
        expect(out.kind).toBe('error');
        if (out.kind !== 'error') return;
        const primary = out.diagnostics[0]!.primary!;
        expect(primary.cell).toBe('cell-2');
        expect(primary.line).toBe(2);
    });

    it('does not let a separate cell see another cell as a continuation of its line', () => {
        const s = new Session();
        s.submit('fn a() { 1 } // no trailing newline');
        expect(value(s.submit('a() + 1'))).toBe('2 : Int');
    });
});

describe('malformed and unsupported input', () => {
    const rejected: [string, string, string][] = [
        ['syntax', 'fn f(', 'parse'],
        ['an incomplete expression', '1 +', 'parse'],
        ['a top-level let', 'let x = 1', 'parse'],
        ['an unterminated comment', '/* never closed\nfn f(x) { x }', 'parse'],
        ['an import', 'import other', 'unsupported'],
        ['a platform header', 'platform "x"', 'parse'],
        ['a test', 'test "x" { 1 }', 'unsupported'],
        ['a rejects block', 'rejects "code" { fn f(x) { x } }', 'unsupported'],
        ['an impl block', 'type T = {a: Int}\nimpl T { fn get(self) { 1 } }', 'unsupported'],
        ['a derive block', 'derive T', 'unsupported'],
        ['a hosted declaration', 'hosted op :: (Int) => Int', 'unsupported'],
        ['an effect declaration', 'effect Log', 'unsupported'],
        ['a resource declaration', 'type resource Handle', 'unsupported'],
        ['an integer pragma', '// laminar: ints exact\n1', 'unsupported'],
    ];
    for (const [name, text, phase] of rejected)
        it(`rejects ${name}`, () => {
            const s = new Session();
            s.submit('fn keep() { 1 }');
            const out = s.submit(text);
            expect(out.kind).toBe('error');
            if (out.kind !== 'error') return;
            expect(out.diagnostics.length).toBeGreaterThan(0);
            // The text can stay in the prompt: nothing was committed.
            expect(s.ledger.map((f) => f.id)).toEqual(['cell-1']);
            expect(s.programs).toEqual([]);
            if (phase === 'unsupported') expect(out.phase).toBe('unsupported');
        });

    it('treats former mode directives as ordinary comments', () => {
        const session = new Session();
        expect(session.submit('// laminar: pure\nfn f(x) { x }').kind).not.toBe('error');
    });

    it('explains an unsupported item at its position', () => {
        const s = new Session();
        const out = s.submit('fn a() { 1 }\ntest "x" { 1 }');
        expect(out.kind === 'error' && out.diagnostics[0]).toMatchObject({
            code: 'repl-unsupported',
            primary: { cell: 'cell-1', line: 2, column: 1 },
        });
    });

    it('rejects redefinition and shadowing across cells', () => {
        const s = new Session();
        s.submit('fn x() { 1 }');
        expect(codes(s.submit('fn x() { 2 }'))).toContain('duplicate-definition');
        expect(value(s.submit('x()'))).toBe('1 : Int');
    });

    it('reports the cell, session and parse limits', () => {
        const s = new Session({ limits: { maxCellChars: 30, maxSessionChars: 50 } });
        expect(codes(s.submit('fn aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa() { 1 }'))).toEqual([
            'repl-cell-too-large',
        ]);
        expect(s.submit('fn a() { 11111111111 }').kind).toBe('declared');
        expect(s.submit('fn b() { 22222222222 }').kind).toBe('declared');
        const over = s.submit('fn c() { 33333333333 }');
        expect(over.kind === 'error' && over.phase).toBe('limit');
        expect(codes(over)).toEqual(['repl-session-too-large']);
        expect(s.ledger).toHaveLength(2);
    });
});

describe('boundaries between cells', () => {
    it('retains a multiline declaration through its closing brace, not the expression', () => {
        const s = new Session();
        const out = s.submit('fn f(x) {\n    let y = x + 1\n    y\n}\nf(1)');
        expect(value(out)).toBe('2 : Int');
        expect(out.kind === 'value' && out.fragment?.text).toBe(
            'fn f(x) {\n    let y = x + 1\n    y\n}',
        );
    });

    it('keeps comments before a declaration and drops those leading the expression', () => {
        const s = new Session();
        const out = s.submit('// helper\nfn f(x) { x }\n// now use it\nf(1)');
        expect(value(out)).toBe('1 : Int');
        expect(out.kind === 'value' && out.fragment?.text).toBe('// helper\nfn f(x) { x }');
    });

    it('cannot leave a doc comment for the next cell to adopt', () => {
        const s = new Session();
        s.submit('fn f(x) { x }\n/// about the expression\n// (invalid as a doc target)\n');
        const next = s.submit('fn g(x) { x }');
        expect(next.kind).toBe('declared');
        // A declaration-only cell retains only up to its last declaration.
        expect(s.ledger[0]!.text).toBe('fn f(x) { x }');
    });

    it('keeps a trailing comment out of a declaration-only fragment', () => {
        const s = new Session();
        s.submit('fn a() { 1 }\n/// orphan doc');
        expect(s.ledger[0]!.text).toBe('fn a() { 1 }');
        expect(s.submit('fn b() { 2 }').kind).toBe('declared');
    });

    it('treats a mixed cell whose expression follows a comment line like any other', () => {
        const s = new Session();
        const out = s.submit('fn a() { 1 } // one\nfn b() { 2 }\n/* then */ a() + b()');
        expect(value(out)).toBe('3 : Int');
        expect(s.ledger[0]!.text).toBe('fn a() { 1 } // one\nfn b() { 2 }');
        expect(value(s.submit('b()'))).toBe('2 : Int');
    });
});

describe('what a program contains', () => {
    it('contains exactly one expression root however many cells came before', () => {
        const s = new Session();
        s.submit('fn inc(n) { n + 1 }');
        s.submit('inc(1)');
        s.submit('fn k() { 2 }\ninc(k())');
        s.submit('inc(inc(1))');
        expect(s.programs).toHaveLength(3);
        for (const { program } of s.programs)
            expect(program.units.filter((u) => !u.definition)).toHaveLength(1);
        // Earlier expressions are never part of the joined source.
        for (const { source } of s.programs.slice(1)) expect(source).not.toContain('inc(1)\n');
        expect(s.programs.at(-1)!.source).toBe('fn inc(n) { n + 1 }\nfn k() { 2 }\ninc(inc(1))\n');
    });

    it('does not re-evaluate an earlier expression whose evaluation would fail', () => {
        const s = new Session({ limits: { maxSteps: 2_000 } });
        s.submit('fn spin(n: Int): Int { if n == 0 { 0 } else { spin(n - 1) } }');
        expect(s.submit('spin(100000)').kind).toBe('error');
        // Had the failed expression been appended to the program, this would fail too.
        expect(value(s.submit('spin(3)'))).toBe('0 : Int');
    });
});

describe('formatting', () => {
    it('shows wide integers exactly', () => {
        const s = new Session();
        expect(value(s.submit('9007199254740993'))).toBe('9007199254740993 : Int');
        expect(value(s.submit('(9223372036854775807, -9223372036854775808)'))).toBe(
            '(9223372036854775807, -9223372036854775808) : (Int, Int)',
        );
        expect(value(s.submit('[9007199254740993, 1]'))).toBe('[9007199254740993, 1] : List(Int)');
    });

    it('shows callables as a placeholder instead of evaluator internals', () => {
        const s = new Session();
        s.submit('fn id(x) { x }');
        expect(value(s.submit('id'))).toBe('<function> : (shared a) -> shared a');
        expect(value(s.submit('(id, 1)'))).toContain('(<function>, 1)');
        expect(value(s.submit('Some(fn (x: Int) { x })'))).toContain('Some(<function>)');
    });

    it('bounds large results and says so', () => {
        const long = formatReplValue(
            Array.from({ length: 500 }, (_, i) => i),
            { tag: 'con', name: 'List', args: [{ tag: 'con', name: 'Int', args: [] }] },
            { maxDisplayItems: 5 },
        );
        expect(long).toEqual({ text: '[0, 1, 2, 3, 4, … 495 more]', truncated: true });

        const deep = formatReplValue([[[[[1]]]]], undefined, { maxDisplayDepth: 2 });
        expect(deep).toEqual({ text: '(((…)))', truncated: true });

        const text = formatReplValue(
            'x'.repeat(100),
            { tag: 'con', name: 'String', args: [] },
            {
                maxDisplayChars: 10,
            },
        );
        expect(text.truncated).toBe(true);
        expect(text.text.length).toBeLessThanOrEqual(11);

        const s = new Session({ limits: { maxDisplayItems: 3 } });
        s.submit('fn count(n: Int): List(Int) { if n == 0 { [] } else { [n, ...count(n - 1)] } }');
        const out = s.submit('count(8)');
        expect(out.kind === 'value' && out.truncated).toBe(true);
        expect(out.kind === 'value' && out.value).toBe('[8, 7, 6, … 5 more]');
    });

    it('formats floats so they cannot be mistaken for integers', () => {
        const s = new Session();
        expect(value(s.submit('(1.0, 0.1, 1000000000000000000000.0, -0.0)'))).toStartWith(
            '(1.0, 0.1, 1e+21, -0.0)',
        );
    });

    it('does not serialize raw evaluator objects', () => {
        const shown = formatReplValue(
            { kind: 'function', unit: { huge: 'object' }, captures: new Map() },
            undefined,
        );
        expect(shown.text).toBe('<function>');
        expect(() => formatReplValue(10n ** 30n, undefined)).not.toThrow();
        expect(formatReplValue(10n ** 30n, undefined).text).toBe('1000000000000000000000000000000');
    });
});

describe('playground help example', () => {
    it('works as a REPL cell, and its fn is kept while its let is not', () => {
        // The starter is a default-platform document, so its cell prints under that platform.
        const checker = playgroundPromptChecker('fn main() { Console.print("x") }');
        let output = '';
        const s = new Session({
            check: checker,
            runtime: { stdout: (text) => (output += text) },
        });
        const outcome = s.submit(starterExamples.repl.source);
        expect(value(outcome)).toBe('() : ()');
        // The starter prints under the platform whether it runs as a document or a cell.
        expect(output).toBe('81\n');
        expect(s.ledger).toHaveLength(1);
        expect(value(s.submit('inc(base())'))).toBe('41 : Int');
        expect(codes(s.submit('doubled'))).not.toEqual([]);
        expect(codes(s.submit('fn base() { 1 }'))).not.toEqual([]);
    });
});

describe('prompt on a playground document', () => {
    /** A client that keeps the prompt ledger and checks against one document revision. */
    class DocumentSession {
        ledger: ReplFragment[] = [];
        count = 0;
        runs = 0;
        readonly checker: ReturnType<typeof playgroundPromptChecker>;
        constructor(
            readonly document: string,
            private options: ReplOptions = {},
            defaultPlatform = true,
        ) {
            this.checker = playgroundPromptChecker(document, {}, defaultPlatform);
        }
        submit(text: string): ReplOutcome & { id: string } {
            const id = `cell-${++this.count}`;
            const outcome = runReplCell(
                this.ledger,
                { id, text },
                {
                    ...this.options,
                    check: this.checker,
                    onProgram: (program, source) => {
                        this.runs++;
                        this.options.onProgram?.(program, source);
                    },
                },
            );
            if (outcome.kind === 'declared' || (outcome.kind === 'value' && outcome.fragment))
                this.ledger.push((outcome as { fragment: ReplFragment }).fragment);
            return { ...outcome, id };
        }
    }

    for (const [entry, implicit] of [
        ['fn main() { Console.print("EDITOR") }', false],
        ['Console.print("EDITOR")', true],
    ] as const)
        it(`keeps document names and never calls the ${implicit ? 'implicit' : 'explicit'} main`, () => {
            const document = [
                'fn greet(name) { "Hello, ${name}!" }',
                'fn hidden(n: Int): Int { n + 1 }',
                entry,
            ].join('\n');
            const checker = playgroundPromptChecker(document);
            let runs = 0;
            const checked = checkReplCell(
                [],
                { id: 'probe', text: '(greet("prompt"), hidden(41))' },
                { check: checker, onProgram: () => runs++ },
            );
            expect(checked.kind).toBe('checked');
            if (checked.kind !== 'checked') return;
            expect(checked.expression).toEqual({ type: '(String, Int)' });
            // Checking is not running: no program was started.
            expect(runs).toBe(0);

            let output = '';
            const outcome = evaluateReplCell(checked, {
                onProgram: () => runs++,
                runtime: { stdout: (text) => void (output += text) },
            });
            expect(value(outcome)).toBe('("Hello, prompt!", 42) : (String, Int)');
            expect(runs).toBe(1);
            // The document's entry writes when run; this program never calls it.
            expect(output).toBe('');

            // The platform's Console alias reaches the prompt under its own name, and only the
            // prompt writes.
            const printed = runReplCell(
                [],
                {
                    id: 'print',
                    // The platform driver would catch this; a prompt expression must catch it.
                    text: 'try { Console.print("PROMPT") } catch { IoError(_) -> () }',
                },
                {
                    check: checker,
                    runtime: { stdout: (text) => void (output += text) },
                },
            );
            expect(value(printed)).toBe('() : ()');
            expect(output).toBe('PROMPT\n');
        });

    it('isolates a plain document entry and keeps its definitions', () => {
        const document = [
            'fn helper(n: Int): Int { n * 2 }',
            'fn spin(n: Int): Int { spin(n) }',
            'spin(0)',
        ].join('\n');
        expect(checkPlaygroundSource(document, {}, false).platform).toBe(false);
        const checker = playgroundPromptChecker(document, {}, false);
        let runs = 0;
        const checked = checkReplCell(
            [],
            { id: 'p', text: 'helper(21)' },
            {
                check: checker,
                limits: { maxSteps: 1_000 },
                onProgram: () => runs++,
            },
        );
        expect(checked.kind).toBe('checked');
        if (checked.kind !== 'checked') return;
        expect(checked.expression).toEqual({ type: 'Int' });
        expect(runs).toBe(0);
        // The document's top-level expression loops forever; running the prompt must not run it.
        expect(
            value(
                evaluateReplCell(checked, {
                    limits: { maxSteps: 1_000 },
                    onProgram: () => runs++,
                }),
            ),
        ).toBe('42 : Int');
        expect(runs).toBe(1);
    });

    it('checks retained prompt declarations before the new expression', () => {
        const document = 'fn helper(n: Int): Int { n * 2 }';
        const session = new DocumentSession(document, {}, false);
        const declared = session.submit('fn twice(n: Int): Int { helper(n) * 2 }');
        expect(declared.kind).toBe('declared');
        expect(session.runs).toBe(0);
        expect(value(session.submit('twice(21)'))).toBe('84 : Int');
        expect(session.runs).toBe(1);
        expect(session.ledger.map((f) => f.id)).toEqual(['cell-1']);
    });

    it('never lets the editor see prompt declarations', () => {
        const document = 'fn helper(n: Int): Int { n * 2 }';
        const session = new DocumentSession(document, {}, false);
        expect(value(session.submit('fn secret(n: Int): Int { helper(n) + 1 }\nsecret(1)'))).toBe(
            '3 : Int',
        );
        // The document is unchanged, and its own check does not list the prompt's definitions.
        const editor = checkPlaygroundSource(document, {}, false);
        expect(editor.items.map((item) => item.name)).toEqual(['helper']);
    });

    it('places a prompt runtime fault in its cell', () => {
        const checker = playgroundPromptChecker('fn helper(n: Int): Int { n * 2 }', {}, false);
        const outcome = runReplCell(
            [],
            {
                id: 'spin',
                text: 'fn spin(n: Int): Int { spin(n) }\nspin(0)',
            },
            { check: checker, limits: { maxSteps: 1_000 } },
        );
        expect(outcome.kind).toBe('error');
        if (outcome.kind !== 'error') return;
        expect(outcome.phase).toBe('runtime');
        expect(outcome.diagnostics[0]).toMatchObject({
            code: 'reference-step-limit',
            primary: { cell: 'spin' },
        });
    });

    it('keeps diagnostic origins: the editor document and the prompt cell', () => {
        const broken = 'fn helper(n: Int): Int { n + "x" }';
        const documentError = checkReplCell(
            [],
            { id: 'probe', text: '1' },
            {
                check: playgroundPromptChecker(broken, {}, false),
            },
        );
        expect(documentError.kind).toBe('error');
        if (documentError.kind === 'error')
            expect(documentError.diagnostics[0]!.primary?.source?.kind).toBe('document');

        const valid = 'fn helper(n: Int): Int { n + 1 }';
        const cellError = checkReplCell(
            [],
            { id: 'bad', text: 'helper("x")' },
            {
                check: playgroundPromptChecker(valid, {}, false),
            },
        );
        expect(cellError.kind).toBe('error');
        if (cellError.kind === 'error')
            expect(cellError.diagnostics[0]!.primary).toMatchObject({
                cell: 'bad',
                line: 1,
                column: 8,
            });
    });
});

describe('reload replay', () => {
    // The plan's reload fixture: each cell is its own submission.
    const before = 'fn bigger(n: Int) { n + 2 }\ntype Mouse = {name: String}\n';
    const after =
        'fn bigger(n: Int) { {value: n + 2, amount: 2} }\ntype Mouse = {name: String, age: Int}\n';
    const cells: ReplFragment[] = [
        { id: '1', text: 'fn bigtwo(n: Int) { bigger(n + 5) }' },
        { id: '2', text: 'fn mouseName(m: Mouse) { m.name }' },
        { id: '3', text: 'fn veryBig(n: Int) { bigger(bigger(n)) }' },
        { id: '4', text: 'fn june() { Mouse.{name: "June"} }' },
    ];
    const checker = (document: string) =>
        playgroundPromptChecker(document, { typeErrors: 'defer' });
    const replayed = (ledger: readonly ReplFragment[], document: string) => {
        const result = replayReplLedger(ledger, checker(document));
        if (result.kind !== 'replayed')
            throw new Error(`expected a replay, got ${JSON.stringify(result)}`);
        return result;
    };
    const typeOf = (result: ReturnType<typeof replayed>, name: string) =>
        result.declared.find((entry) => entry.name === name)?.type;

    it('drops exactly the fixture cells the new document breaks', () => {
        const result = replayed(cells, after);
        expect(result.survivors.map((fragment) => fragment.id)).toEqual(['1', '2']);
        expect(result.drops.map((drop) => ({ cell: drop.cell, names: drop.names }))).toEqual([
            { cell: '3', names: ['veryBig'] },
            { cell: '4', names: ['june'] },
        ]);
        expect(result.drops.every((drop) => drop.diagnostics.length > 0)).toBe(true);
        expect(result.declared.map((entry) => entry.name)).toEqual(['bigtwo', 'mouseName']);
    });

    it('refreshes survivor types from the new check instead of comparing signatures', () => {
        const old = replayed(cells, before);
        const fresh = replayed(cells, after);
        // `bigger` keeps its `(Int)` parameter but now returns a record, so `bigtwo` does too.
        expect(typeOf(fresh, 'bigtwo')).not.toBe(typeOf(old, 'bigtwo'));
        expect(typeOf(fresh, 'bigtwo')).toContain('amount');
        expect(typeOf(fresh, 'mouseName')).toBe(typeOf(old, 'mouseName'));
    });

    it('keeps an independent later cell and drops a dependent one', () => {
        const ledger: ReplFragment[] = [
            ...cells,
            { id: '5', text: 'fn juneName() { june().name }' },
            { id: '6', text: 'fn independent(n: Int) { n * 2 }' },
            { id: '7', text: 'fn usesIndependent(n: Int) { independent(n) + 1 }' },
        ];
        const result = replayed(ledger, after);
        // `juneName` depends on the dropped `june`; the independent pair after it survives.
        expect(result.survivors.map((fragment) => fragment.id)).toEqual(['1', '2', '6', '7']);
        expect(result.drops.map((drop) => [drop.cell, drop.names])).toEqual([
            ['3', ['veryBig']],
            ['4', ['june']],
            ['5', ['juneName']],
        ]);
        expect(
            result.drops.find((drop) => drop.cell === '5')!.diagnostics.map((one) => one.code),
        ).toContain('unbound-name');
    });

    it('removes a whole multi-declaration cell, including its compatible names', () => {
        const ledger: ReplFragment[] = [
            { id: '1', text: 'fn june() { Mouse.{name: "June"} }\nfn answer() { 42 }' },
            { id: '2', text: 'fn doubled() { answer() * 2 }' },
            { id: '3', text: 'fn fine(n: Int) { n + 1 }' },
        ];
        const result = replayed(ledger, after);
        expect(result.survivors.map((fragment) => fragment.id)).toEqual(['3']);
        // `answer` alone would fit, but it leaves with its failing cell, so `doubled` goes too.
        expect(result.drops.map((drop) => [drop.cell, drop.names])).toEqual([
            ['1', ['june', 'answer']],
            ['2', ['doubled']],
        ]);
    });

    it('keeps everything on a same-type edit and observes the new behavior', () => {
        const sameType = 'fn bigger(n: Int) { n + 3 }\ntype Mouse = {name: String}\n';
        const result = replayed(cells, sameType);
        expect(result.drops).toEqual([]);
        expect(result.survivors.map((fragment) => fragment.id)).toEqual(['1', '2', '3', '4']);
        // The next prompt call runs against the new definition, with no warning.
        expect(
            value(
                runReplCell(
                    result.survivors,
                    { id: 'probe', text: 'bigger(1)' },
                    {
                        check: checker(sameType),
                    },
                ),
            ),
        ).toBe('4 : Int');
    });
});

describe('prelude listing', () => {
    it('lists every type and term a session starts with', () => {
        const prelude = describeReplPrelude();
        const names = (entries: readonly { name: string }[]) => entries.map((e) => e.name);
        // The builtin types, then the prelude ones.
        expect(names(prelude.types)).toEqual([
            'Int',
            'Float',
            'Char',
            'U8',
            'U32',
            'U64',
            'Bool',
            'String',
            'World',
            'Handle',
            'Chan',
            'Vector',
            'Map',
            'Set',
            'StringBuilder',
            'List',
            'Option',
            'Result',
            'Range',
        ]);
        // Operators, retained globals, qualified members and the Option/Result constructors.
        for (const term of [
            'dup',
            'panic',
            'bitNot',
            'Vector.array',
            'Bool.not',
            'List.map',
            'List.filterMap',
            'List.all',
            'List.tryMap',
            'String.charCount',
            'String.byteCount',
            'String.split',
            'String.join',
            'String.stripPrefix',
            'Char.isAsciiAlpha',
            'Char.isAsciiDigit',
            'Char.isAsciiAlnum',
            'Some',
            'None',
            'Result.Ok',
            'Result.Err',
        ])
            expect(names(prelude.terms)).toContain(term);
        // Host services need a platform the REPL does not select.
        for (const absent of ['print', 'getInput', 'spawn', 'heapsize', 'chanNew'])
            expect(names(prelude.terms)).not.toContain(absent);
        // List is built with literals; its constructors are not bare terms.
        expect(names(prelude.terms)).not.toContain('nil');
        expect(names(prelude.terms)).not.toContain('cons');
        // Every listed term carries a printed type.
        for (const term of prelude.terms) expect(term.type).toBeTruthy();
    });

    it('lists names that resolve in a session', () => {
        const s = new Session();
        expect(value(s.submit('Some(1)'))).toBe('Some(1) : Option(Int)');
        expect(value(s.submit('None'))).toBe('None : Option(a)');
        expect(value(s.submit('String.charList("abc")'))).toBe("['a', 'b', 'c'] : List(Char)");
        expect(value(s.submit('Bool.not(false)'))).toBe('true : Bool');
        expect(value(s.submit('List.map([1, 2], fn (n) { n + 1 })'))).toBe('[2, 3] : List(Int)');
        expect(value(s.submit('String.split("a,b", ",")'))).toBe('["a", "b"] : List(String)');
        expect(value(s.submit('String.join(["a", "b"], ",")'))).toBe('"a,b" : String');
        expect(value(s.submit("Char.isAsciiAlpha('a')"))).toBe('true : Bool');
        expect(value(s.submit('Result.Ok(1)'))).toBe('Ok(1) : Result(Int, a)');
    });
});

// Phase 4 of docs/plans/web-direct-wasm.md: a checked prompt expression runs on the direct Wasm
// emitter and reports through the same finisher and fault placement as the reference evaluator.
describe('Direct Wasm prompt execution', () => {
    type Engine = 'reference' | 'wasm';

    /** What a Wasm worker does with one cell: prepare, compile the root as a value, run, report. */
    function runOnWasm(
        accepted: readonly ReplFragment[],
        cell: { id: string; text: string },
        options: ReplOptions = {},
    ): { outcome: ReplOutcome; stdout: string; instances: number } {
        const prepared = prepareReplCell(accepted, cell, options);
        if (prepared.kind === 'done')
            return { outcome: prepared.outcome, stdout: '', instances: 0 };
        const Real = WebAssembly.Instance;
        let instances = 0;
        WebAssembly.Instance = class extends Real {
            constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
                super(module, imports);
                instances++;
            }
        } as typeof WebAssembly.Instance;
        let stdout = '';
        try {
            const { bytes } = compileWebWasm(
                { program: prepared.program, sources: prepared.sources },
                'value',
            );
            const run = runWasmValue(bytes, { stdout: (text) => void (stdout += text) });
            return { outcome: prepared.finish(run.value), stdout, instances };
        } catch (error) {
            return { outcome: prepared.fault(error), stdout, instances };
        } finally {
            WebAssembly.Instance = Real;
        }
    }

    /** A client on either engine: the same ledger rules, whichever engine ran the expression. */
    class EngineSession {
        ledger: ReplFragment[] = [];
        private count = 0;
        stdout = '';
        constructor(private options: ReplOptions = {}) {}
        submit(text: string, engine: Engine): ReplOutcome & { id: string } {
            const id = `cell-${++this.count}`;
            let outcome: ReplOutcome;
            if (engine === 'reference')
                outcome = runReplCell(
                    this.ledger,
                    { id, text },
                    {
                        ...this.options,
                        runtime: { stdout: (out) => void (this.stdout += out) },
                    },
                );
            else {
                const run = runOnWasm(this.ledger, { id, text }, this.options);
                outcome = run.outcome;
                this.stdout += run.stdout;
            }
            if (outcome.kind === 'declared' || (outcome.kind === 'value' && outcome.fragment))
                this.ledger.push((outcome as { fragment: ReplFragment }).fragment);
            return { ...outcome, id };
        }
    }

    it('matches the reference outcome for typed values, including exact integers', () => {
        for (const text of [
            '1',
            '2.5',
            '1.0',
            '-0.0',
            '2.5 * 2.0',
            '9007199254740993',
            '"a\\nb ${1 + 1}"',
            "'x'",
            '()',
            'true',
            '(1, 2.0, "x")',
            '{a: 1, b: "x"}',
            '[1, 2, 3]',
            '[:1, 2, 3:]',
            '[Some(1), None]',
            'type Mouse = {name: String, age: Int}\nMouse.{name: "June", age: 3}',
            '[Circle(2.0), Circle(3.0)]',
            'if true { Circle(2.0) } else { Pair(1, "a") }',
        ]) {
            const reference = runReplCell([], { id: 'c', text });
            const wasm = runOnWasm([], { id: 'c', text }).outcome;
            expect(wasm).toEqual(reference);
            expect([text, wasm.kind]).toEqual([text, 'value']);
        }
    });

    it('truncates the display exactly like the reference engine', () => {
        const limits = { maxDisplayItems: 5, maxDisplayChars: 60 };
        for (const text of [
            'String.charList("abcdefghijklmnop")',
            `"${'abcdefghij'.repeat(10)}"`,
        ]) {
            const reference = runReplCell([], { id: 'c', text }, { limits });
            const wasm = runOnWasm([], { id: 'c', text }, { limits }).outcome;
            expect(wasm).toEqual(reference);
        }
        const outcome = runOnWasm(
            [],
            { id: 'c', text: 'String.charList("abcdefghijklmnop")' },
            { limits },
        ).outcome;
        expect(outcome.kind === 'value' && outcome.truncated).toBe(true);
    });

    it('reuses declarations across engines and retains mixed cells only on success', () => {
        // A document checker defers an uncaught error, so division by zero reaches the engine.
        const s = new EngineSession({
            check: playgroundPromptChecker(
                'fn helper(n: Int): Int { n }',
                { typeErrors: 'defer' },
                false,
            ),
        });
        expect(s.submit('fn inc(n: Int): Int { n + 1 }\nfn base() { 40 }', 'wasm').kind).toBe(
            'declared',
        );
        // A mixed cell: its declaration is retained with its value, from either engine.
        const mixed = s.submit('fn twice(n: Int): Int { inc(inc(n)) }\ntwice(base())', 'wasm');
        expect(value(mixed)).toBe('42 : Int');
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1', 'cell-2']);
        expect(value(s.submit('twice(1)', 'reference'))).toBe('3 : Int');
        expect(value(s.submit('inc(twice(base()))', 'wasm'))).toBe('43 : Int');

        // A mixed cell whose expression traps on Wasm retains nothing, like a reference fault.
        const trapped = s.submit('fn zero(n: Int): Int { 10 / n }\nzero(0)', 'wasm');
        expect(trapped.kind === 'error' && trapped.phase).toBe('runtime');
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1', 'cell-2']);
        expect(s.submit('zero(0)', 'wasm').kind).toBe('error');

        // So does one that cannot be lowered: the callable result has no Wasm representation.
        const unsupported = s.submit('fn id(n: Int): Int { n }\nid', 'wasm');
        expect(unsupported.kind === 'error' && unsupported.phase).toBe('unsupported');
        expect(codes(unsupported)).toEqual(['unsupported-representation']);
        expect(s.ledger.map((f) => f.id)).toEqual(['cell-1', 'cell-2']);
        expect(value(s.submit('base()', 'wasm'))).toBe('40 : Int');
    });

    it('streams program output apart from the value and never calls the evaluator', () => {
        // Past the reference step budget, so only a backend that bypasses the evaluator succeeds.
        const limits = { maxSteps: 2_000 };
        const text =
            'fn count(n: Int): Int { if n == 0 { 0 } else { count(n - 1) } }\ncount(100000)';
        const reference = runReplCell([], { id: 'c', text }, { limits });
        expect(codes(reference)).toEqual(['reference-step-limit']);
        const run = runOnWasm([], { id: 'c', text }, { limits });
        expect(value(run.outcome)).toBe('0 : Int');
        expect(run.instances).toBe(1);

        const checker = playgroundPromptChecker('fn main() { Console.print("DOCUMENT") }');
        const printed = runOnWasm(
            [],
            { id: 'p', text: 'try { Console.print("PROMPT\\u{1e}x") } catch { IoError(_) -> () }' },
            { check: checker },
        );
        expect(value(printed.outcome)).toBe('() : ()');
        expect(printed.stdout).toBe('PROMPT\u001ex\n');
    });

    it('runs the Hello walkthrough: the document stdout never repeats', () => {
        const document = starterExamples.hello.source;
        const checker = playgroundPromptChecker(document);
        const wasm = runOnWasm([], { id: 'cell-1', text: 'greet("REPL")' }, { check: checker });
        expect(value(wasm.outcome)).toBe('"Hello, REPL!" : String');
        expect(wasm.stdout).toBe('');
        expect(wasm.instances).toBe(1);
        const reference = runReplCell(
            [],
            { id: 'cell-1', text: 'greet("REPL")' },
            { check: checker },
        );
        expect(wasm.outcome).toEqual(reference);

        // Declarations on the document's scope, then an expression using them.
        const declared = runOnWasm(
            [],
            { id: 'a', text: 'fn shout(n) { greet(n) }' },
            { check: checker },
        );
        expect(declared.outcome.kind).toBe('declared');
        expect(declared.instances).toBe(0);
        const fragment = (declared.outcome as { fragment: ReplFragment }).fragment;
        const used = runOnWasm([fragment], { id: 'b', text: 'shout("again")' }, { check: checker });
        expect(value(used.outcome)).toBe('"Hello, again!" : String');
        expect(used.stdout).toBe('');
    });

    it('carries sources and hosted metadata through the checked result', () => {
        const hello = playgroundPromptChecker(starterExamples.hello.source);
        const plain = prepareReplCell([], { id: 'p', text: 'greet("x")' }, { check: hello });
        expect(plain.kind === 'expression' && typeof plain.sources).toBe('object');
        expect(plain.kind === 'expression' && plain.hosted).toBeUndefined();

        const demo = `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn main() { Console.print("hosted") }
`;
        const hosted = prepareReplCell(
            [],
            { id: 'h', text: '1 + 2' },
            { check: playgroundPromptChecker(demo, { typeErrors: 'defer' }) },
        );
        expect(hosted.kind).toBe('expression');
        if (hosted.kind !== 'expression') return;
        expect(hosted.hosted?.platform).toBe('local:demo-io');
        // Only the prompt root is compiled, so a platform document still runs its plain cells.
        expect(
            value(
                runOnWasm(
                    [],
                    { id: 'h', text: '1 + 2' },
                    {
                        check: playgroundPromptChecker(demo, { typeErrors: 'defer' }),
                    },
                ).outcome,
            ),
        ).toBe('3 : Int');
        // A cell that reaches a hosted operation is refused with the backend's own code.
        const refused = runOnWasm(
            [],
            { id: 'h', text: 'Console.print("x")' },
            {
                check: playgroundPromptChecker(demo, { typeErrors: 'defer' }),
            },
        ).outcome;
        expect(refused.kind === 'error' && refused.phase).toBe('unsupported');
        expect(codes(refused)).toEqual(['unknown-import']);
    });

    describe('fault placement', () => {
        const trap = (file: string, start: number, end: number) =>
            new BackendDiagnostic('wasm-runtime', 'trapped', undefined, {
                file,
                span: { start, end },
            });

        it('places a standalone trap in the cell that wrote the code', () => {
            const prepared = prepareReplCell([{ id: 'one', text: 'fn pick(n: Int): Int { n }' }], {
                id: 'two',
                text: 'pick(1)',
            });
            if (prepared.kind !== 'expression') throw new Error('expected an expression');
            // Offsets are in the joined prompt source: the accepted fragment, then the new cell.
            const joined = 'fn pick(n: Int): Int { n }\npick(1)';
            const outcome = prepared.fault(trap('main', joined.indexOf('pick(1)'), joined.length));
            expect(outcome.kind === 'error' && outcome.diagnostics[0]).toMatchObject({
                code: 'wasm-runtime',
                primary: { cell: 'two', span: { start: 0 }, line: 1, column: 1 },
            });
            const earlier = prepared.fault(trap('main', 3, 7));
            expect(earlier.kind === 'error' && earlier.diagnostics[0]!.primary?.cell).toBe('one');
        });

        it('places a document trap in the editor text, a prior cell or the current cell', () => {
            const document = 'fn helper(n: Int): Int { n * 2 }\nfn main() { Console.print("x") }';
            const checker = playgroundPromptChecker(document);
            const prior = { id: 'prior', text: 'fn later(n: Int): Int { helper(n) }' };
            const prepared = prepareReplCell(
                [prior],
                { id: 'now', text: 'later(2)' },
                { check: checker },
            );
            if (prepared.kind !== 'expression') throw new Error('expected an expression');
            const sourceId = '/playground/main.lm';
            const fault = (loc: number, file = sourceId) => {
                const outcome = prepared.fault(trap(file, loc, loc + 1));
                return outcome.kind === 'error' ? outcome.diagnostics[0]! : undefined;
            };

            // In the editor document.
            const editor = fault(document.indexOf('helper'));
            expect(editor?.primary?.source).toMatchObject({ kind: 'document', path: sourceId });
            expect(editor?.primary?.line).toBe(1);
            // The prompt body sits after the document in the prepared root; its offsets map back
            // to the cell that wrote them, prior or current.
            const rootText = (prepared.sources as SourceRegistry).get(sourceId).text;
            expect(fault(rootText.indexOf('later(n'))?.primary).toMatchObject({
                cell: 'prior',
                span: { start: 3 },
                line: 1,
                column: 4,
            });
            expect(fault(rootText.indexOf('helper(n)'))?.primary).toMatchObject({
                cell: 'prior',
                line: 1,
                column: 25,
            });
            expect(fault(rootText.lastIndexOf('later(2)'))?.primary).toMatchObject({
                cell: 'now',
                span: { start: 0 },
                line: 1,
                column: 1,
            });
            // A file the registry does not know is left unplaced, never guessed.
            const unknown = fault(3, '/nowhere.lm');
            expect(unknown?.code).toBe('wasm-runtime');
            expect(unknown?.primary).toBeUndefined();
        });

        it('keeps a real trap without a position as an unplaced runtime diagnostic', () => {
            const run = runOnWasm(
                [],
                { id: 'c', text: 'fn zero(n: Int): Int { 10 / n }\nzero(0)' },
                {
                    check: playgroundPromptChecker('fn helper(n: Int): Int { n }', {
                        typeErrors: 'defer',
                    }),
                },
            );
            expect(run.outcome.kind === 'error' && run.outcome.phase).toBe('runtime');
            expect(codes(run.outcome)).toEqual(['wasm-runtime']);
            expect(messages(run.outcome)[0]).toContain('Laminar trap');
        });
    });
});
