/**
 * The same cells on every engine, against the reference evaluator. A difference is either a bug or
 * is listed here. C and Go run in the CI lanes that select them.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cliReplEngines } from '../cli/repl/command.ts';
import { compiledEngine, timedWasmEngine } from '../cli/repl/native-engines.ts';
import { parseCellValue, printCellValue } from '../cli/repl/compiled-result.ts';
import { cliDocumentChecker } from '../src/hot/cli-runner.ts';
import { runCell } from '../src/hot/cell-cli.ts';
import { replEngineIds, type ReplEngine, type ReplEngineId } from '../src/repl-engines.ts';
import type { ReplFragment, ReplOutcome } from '../src/repl.ts';
import { executionEnabled } from './backend/backends.ts';

// A first Go build compiles its runtime.
setDefaultTimeout(240_000);

const engines: ReplEngineId[] = replEngineIds.filter((id) =>
    id === 'native' || id === 'go' ? executionEnabled(id) : true,
);

const check = cliDocumentChecker.promptChecker('', {
    typeErrors: 'defer',
    onTypeErrors: () => {},
});

/** Run cells in one session and report each as one line, with what it printed. */
function session(engine: ReplEngine, cells: readonly string[]): string[] {
    const ledger: ReplFragment[] = [];
    return cells.map((text, index) => {
        let printed = '';
        const outcome: ReplOutcome = runCell(
            ledger,
            { id: String(index), text },
            {
                engine,
                check,
                input: { line: () => undefined, key: () => undefined },
                output: { write: (out) => void (printed += out), error: () => {} },
            },
        );
        if (outcome.kind === 'declared') ledger.push(outcome.fragment);
        else if (outcome.kind === 'value' && outcome.fragment) ledger.push(outcome.fragment);
        const shown =
            outcome.kind === 'value'
                ? `${outcome.value} : ${outcome.type}`
                : outcome.kind === 'error'
                  ? `error ${outcome.diagnostics.map((one) => one.code).join(',')}`
                  : outcome.kind;
        return printed ? `${JSON.stringify(printed)} ${shown}` : shown;
    });
}

const cells = [
    'fn triple(x) { x * 3 }',
    'triple(14)',
    '[1.0, 2.5, -0.0]',
    '10000000000000000.0',
    '(1, true, "a\\nb", \'x\', ())',
    '{a: 1, b: Some("x"), c: [:1, 2:]}',
    'nominal Meters = Int\nMeters(3)',
    'fn count(n) { if n == 0 { 0 } else { 1 + count(n - 1) } }\ncount(100)',
    'try Console.print("hi") catch { _ -> () }',
    '9007199254740993',
    '9223372036854775807 + 1',
    'triple',
    'missing + 1',
    'triple(2)',
];

const expected = session(cliReplEngines.reference(), cells);

/** Where an engine is known to answer differently, by cell. */
const differences: Partial<Record<ReplEngineId, Record<string, string>>> = {
    // TypeScript's default integers are doubles, so it refuses what needs more than 53 bits.
    ts: {
        '9007199254740993': 'error int-range',
        '9223372036854775807 + 1': 'error int-range',
    },
    // Only the reference evaluator and TypeScript can show a function.
    wasm: { triple: 'error unsupported-representation' },
    native: { triple: 'error unsupported-representation' },
    go: { triple: 'error unsupported-representation' },
};

describe.each(engines)('REPL cells on %s', (id) => {
    it('match the reference evaluator', () => {
        const wanted = cells.map((cell, index) => differences[id]?.[cell] ?? expected[index]);
        expect(session(cliReplEngines[id](), cells)).toEqual(wanted);
    });
});

it('checks something on the reference evaluator', () => {
    expect(expected[1]).toBe('42 : Int');
    expect(expected[8]).toBe('"hi\\n" () : ()');
    expect(expected[12]).toBe('error unbound-name');
});

const forever = ['fn loop(n) { loop(n + 1) }\nloop(0)', '1'];

it.each(['reference', 'ts'] as const)('stops a cell that never ends by steps on %s', (id) => {
    expect(session(cliReplEngines[id](), forever)).toEqual([
        'error reference-step-limit',
        '1 : Int',
    ]);
});

it('stops a Direct Wasm cell that never ends by time', () => {
    expect(session(timedWasmEngine(1_000), forever)[0]).toBe('error repl-time-limit');
});

// C may crash first: not every such loop is compiled to a loop.
it.each(engines.filter((id) => id === 'native' || id === 'go'))(
    'stops a compiled %s cell that never ends',
    (id) => {
        const [first] = session(compiledEngine(id as 'native' | 'go', 1_000), forever);
        expect(first).toMatch(/^error (repl-time-limit|compiled-runtime)$/);
    },
);

it('reads whole numbers past 2^53 exactly from a cell process', () => {
    expect(parseCellValue('[9007199254740993,"9007199254740993",1.5,{"number":"-0"}]')).toEqual([
        9007199254740993n,
        '9007199254740993',
        1.5,
        -0,
    ]);
    const value = [9007199254740993n, -0, NaN, { kind: 'function' as const }];
    expect(parseCellValue(printCellValue(value))).toEqual(value);
});
