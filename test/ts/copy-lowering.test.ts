import { expect, test } from 'bun:test';
import { buildTs } from '@/src/backends/ts/build.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { compileTs } from '@/src/compiler.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { compileHotTs, createTsRuntime } from '@/src/hot/ts-runtime.ts';
import { checkReplCell } from '@/src/repl.ts';

function checked(text: string) {
    const result = checkReplCell([], { id: 'copy', text });
    if (result.kind !== 'checked') throw new Error(JSON.stringify(result));
    return result.program;
}

const mutation = `
alias Branch = {x: Int}
alias Tree = {branch: Branch}
copyBranch :: (mut ~Branch) => mut Branch
fn copyBranch(mut ~value) { dup(~value) }
exercise :: (mut ~Tree) => (Int, Int, Int, Int)
fn exercise(mut ~root) {
    let mut left = dup(~root.branch)
    let mut clone = dup
    let mut right = clone(~root.branch)
    let mut other = copyBranch(~root.branch)
    left.x := 2
    root.branch.x := 3
    right.x := 4
    other.x := 5
    (left.x, root.branch.x, right.x, other.x)
}
{
    let mut root = {branch: {x: 1}}
    exercise(~root)
}
`;

const options = {
    optimized: {},
    unoptimized: { optimization: { optimize: false } },
    debug: { debug: true },
    suspending: { suspending: true },
    exact: { ints: 'exact' },
} as const;

test('typed copies preserve independent writes in every TypeScript lowering mode', () => {
    const program = checked(mutation);
    const expected = executeTypedProgram(program);
    expect(expected).toEqual([2, 3, 4, 5]);
    const entries = Object.entries(options).map(([name, mode]) => ({
        name,
        source: compileTs(program, mode).code,
    }));
    const build = buildTs(entries);
    try {
        for (const run of build.runs)
            expect([run.name, run.result]).toEqual([
                run.name,
                {
                    result:
                        run.name === 'exact'
                            ? [2, 3, 4, 5].map((value) => ({ bigint: String(value) }))
                            : expected,
                },
            ]);
    } finally {
        build.cleanup();
    }
});

test('copy reads and a first-class dup share one type-free helper, including in hot code', () => {
    const program = checked(mutation);
    const expected = executeTypedProgram(program);
    const compiled = compileTsJavaScript(program);
    expect(compiled.code.match(/\bfunction copyRecord\(/g)).toHaveLength(1);
    expect(compiled.code).not.toContain('Reflect.ownKeys');
    expect(compiled.code).toMatch(/copyRecord\(rt\.scalarRead\(/);
    expect(compiled.code).toMatch(/copyRecord\(rt\.read\(/);
    expect(compiled.program.main()).toEqual(expected);
    const hot = compileHotTs(program, { rt: createTsRuntime(), defs: Object.create(null) });
    hot.register();
    expect(hot.main!()).toEqual(expected);
});

test('reference factories copy constant results and wider host objects', () => {
    const program = checked(`const saved = {branch: {x: 1}}
fn fromHost(row: {x: Int}) { dup(~row) }`);
    const { code } = compileTs(program, {
        exports: [{ name: 'saved' }, { name: 'fromHost' }],
        bindingsModule: './reference-copy.ts',
        reference: {
            qualifier: 'Public',
            exports: new Map([
                ['saved', { parameters: [], result: 'Public.Saved' }],
                ['fromHost', { parameters: ['Public.Row'], result: 'Public.Row' }],
            ]),
            hostErrors: new Map(),
            values: '{}',
        },
    });
    expect(code).toMatch(/function createProgram[\s\S]*function copyRecord/);
    expect(code).toMatch(/function saved\(\).*copyRecord(?:_\d+)?\(saved_2\(\)\)/);
    const build = buildTs([
        {
            name: 'reference-copy',
            source: `${code}
export type Saved = {branch: {x: number}};
export type Row = {x: number};
export type LmHostOperations = Record<string, never>;
export type LmHot = never;
export type LmValues = object;
export type LmProgram = {
    saved(): Saved;
    fromHost(row: Row): Row;
    values: LmValues;
    setHost(host: TsHost): void;
    disposalCount(): number;
};
export function main() {
    const program = createProgram({});
    const first = program.saved();
    first.branch.x = 2;
    const second = program.saved();
    const wider = {x: 3, extra: {y: 4}};
    const copied = program.fromHost(wider) as typeof wider;
    copied.extra.y = 5;
    return [first.branch.x, second.branch.x, wider.extra.y, copied.extra.y];
}
`,
        },
    ]);
    try {
        for (const run of build.runs) expect(run.result).toEqual({ result: [2, 1, 4, 5] });
    } finally {
        build.cleanup();
    }
});
