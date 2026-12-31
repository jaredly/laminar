/**
 * Phases 3 and 4 of docs/plans/growable-vectors.md: the mutable vector natives in the reference
 * evaluator, TypeScript and the value-passing `js` backend, then in C and Go. Direct Wasm gains
 * them in the later phase; the borrow and sharing rules already apply to every target.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    checkSource,
    compileLinear,
    compileProgram,
    compileWasmProgram,
    compileWasmSource,
    CompileError,
} from './backend/checked-source.ts';
import { canonical, executionEnabled } from './backend/backends.ts';
import { checkedEntry, returned, successfulValue } from './backend/checked-entry.ts';
import { typedProgram } from './backend/typed-program.ts';
import { resourceMetrics } from './backend/resource-metrics.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { compileLinearProgram, compileTs, prepareProgram } from '../src/compiler.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { analyzeVectorAccess } from '../src/backends/ts/vector-access.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget, type TargetConfig } from '../src/backend/target.ts';
import { builtinTypes } from '../src/frontend/builtins.ts';
import { REPLACEABLE, type Scheme } from '../src/frontend/types.ts';

setDefaultTimeout(180_000);

const errorCode = (source: string): string => {
    try {
        checkSource(source);
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
    return 'ok';
};

const libraryEnvironment = () => new Map(builtinTypes());

const reference = (source: string, environment?: Map<string, Scheme>): unknown =>
    successfulValue(
        executeTypedProgram(
            environment
                ? typedProgram(checkedEntry(source), { environment })
                : checkSource(checkedEntry(source)),
        ),
    );

const linear = (source: string, environment?: Map<string, Scheme>): unknown =>
    successfulValue(
        runJs(
            environment
                ? compileLinearProgram(typedProgram(checkedEntry(source), { environment }), 'test')
                : compileLinear(checkedEntry(source)),
        ),
    );

const wasm = (source: string, environment?: Map<string, Scheme>): unknown =>
    successfulValue(
        runWasm(
            environment
                ? compileWasmProgram(typedProgram(checkedEntry(source), { environment }), source)
                      .bytes
                : compileWasmSource(checkedEntry(source)).bytes,
        ).results[0],
    );

const pushCases = [
    ['a literal', '{let mut v = [:1, 2:]\n v.push(3)\n v}', [1, 2, 3]],
    ['an empty vector', '{let mut v = [::]\n v.push(4)\n v}', [4]],
    ['Vector.array(0, x)', '{let mut v = Vector.array(0, 7)\n v.push(5)\n v}', [5]],
    ['a record field', '{let mut holder = {xs: [:1:]}\n holder.xs.push(2)\n holder.xs}', [1, 2]],
    ['a vector inside a vector', '{let mut grid = [:[:1:]:]\n grid[0].push(2)\n grid}', [[1, 2]]],
    [
        'a lens parameter',
        'fn pushInto(mut ~v: mut ~Vector(Int)) { v.push(0) }\n{let mut v = [:1:]\n pushInto(~v)\n v}',
        [1, 0],
    ],
    [
        'a shared copy',
        '{let source = [:1:]\n let mut copy = dup(source)\n copy.push(9)\n (source, copy)}',
        [[1], [1, 9]],
    ],
    [
        'a mutable match arm from a shared binding',
        '{let source = [:1:]\n match source { mut copy -> { copy.push(2)\n (source, copy) } }}',
        [[1], [1, 2]],
    ],
    [
        'a mutable match arm from a shared parameter',
        'fn pushCopy(source: Vector(Int)) { match source { mut copy -> { copy.push(3)\n (source, copy) } } }\n{let source = [:1:]\n pushCopy(source)}',
        [[1], [1, 3]],
    ],
    [
        'a mutable match arm from a shared call result',
        'fn id(source) { source }\n{let source = [:1:]\n match id(source) { mut copy -> { copy.push(4)\n (source, copy) } }}',
        [[1], [1, 4]],
    ],
    [
        'a mutable match arm from an owned copy',
        '{let source = [:1:]\n match dup(source) { mut copy -> { copy.push(2)\n (source, copy) } }}',
        [[1], [1, 2]],
    ],
    [
        'a mutable catch arm from a shared call result',
        'type E = [Boom(Vector(Int))]\nfn id(source) { source }\n{let source = [:1:]\n try { throw Boom(id(source)) } catch { mut Boom(copy) -> { copy.push(5)\n (source, copy) } }}',
        [[1], [1, 5]],
    ],
    [
        'an owned snapshot',
        '{let mut v = [:1:]\n let kept = dup(~v)\n v.push(8)\n (kept, v)}',
        [[1], [1, 8]],
    ],
] as const;

const librarySource = `fn pushInto(mut ~v: mut ~Vector(Int)) { vectorPush(~v, 0) }
{
    let mut forward = [:1, 2, 3, 4:]
    vectorMove(~forward, 0, 2)
    let mut backward = [:1, 2, 3, 4:]
    vectorMove(~backward, 3, 1)
    let mut same = [:1, 2, 3:]
    vectorMove(~same, 1, 1)
    let mut stack = [:1, 2, 3:]
    let last = vectorTakeLast(~stack)
    let mut single = [:7:]
    let only = vectorTakeLast(~single)
    let mut lent = [:1:]
    pushInto(~lent)
    (forward, backward, same, stack, last, single, only, lent)
}`;
const libraryExpected = [[2, 3, 1, 4], [1, 4, 2, 3], [1, 2, 3], [1, 2], 3, [], 7, [1, 0]];

function expectTsPrograms(
    samples: readonly {
        name: string;
        source: string;
        environment?: Map<string, Scheme>;
        expected: unknown;
    }[],
): void {
    const entries = samples.flatMap((sample) => {
        const program = typedProgram(checkedEntry(sample.source), {
            ...(sample.environment ? { environment: sample.environment } : {}),
        });
        return (['default', 'exact'] as const).flatMap((ints) =>
            ([true, false] as const).map((debug) => ({
                name: `${sample.name}_${ints}_${debug ? 'debug' : 'release'}`,
                source: compileTs(program, { ints, debug }).code,
                expected: sample.expected,
            })),
        );
    });
    // Node 20 cannot run TypeScript directly; the CI Node checkout runs both, and Bun is enough here.
    const build = buildTs(entries, ['bun']);
    try {
        for (const run of build.runs) {
            const entry = entries.find((candidate) => candidate.name === run.name)!;
            const outcome = run.result as {
                result?: unknown;
                trap?: string;
                runtimeFailure?: string;
            };
            expect([run.name, run.runtime, outcome.trap, outcome.runtimeFailure]).toEqual([
                run.name,
                run.runtime,
                undefined,
                undefined,
            ]);
            expect([run.name, run.runtime, canonical(outcome.result)]).toEqual([
                run.name,
                run.runtime,
                canonical(returned(entry.expected)),
            ]);
        }
    } finally {
        build.cleanup();
    }
}

describe('Vector.push', () => {
    for (const [name, source, expected] of pushCases) {
        it(`pushes to ${name} in the reference evaluator`, () => {
            expect(canonical(reference(source))).toEqual(expected);
        });
        it(`pushes to ${name} through linear IR and the js runtime`, () => {
            expect(canonical(linear(source))).toEqual(expected);
        });
    }

    it('matches the reference evaluator in compiled TypeScript', () => {
        expectTsPrograms(
            pushCases.map(([name, source, expected]) => ({
                name: `growable_${name.replaceAll(/[^a-z0-9]+/gi, '_')}`,
                source,
                expected,
            })),
        );
    });

    it('keeps a shared copy unchanged on every claimed backend', () => {
        const [, source, expected] = pushCases[6]!;
        expect(canonical(reference(source))).toEqual(expected);
        expect(canonical(linear(source))).toEqual(expected);
    });
});

describe('library vector natives', () => {
    it('moves, takes and pushes through a lens in the reference evaluator', () => {
        expect(canonical(reference(librarySource, libraryEnvironment()))).toEqual(libraryExpected);
    });

    it('moves, takes and pushes through a lens in linear IR and the js runtime', () => {
        expect(canonical(linear(librarySource, libraryEnvironment()))).toEqual(libraryExpected);
    });

    it('matches the reference evaluator in compiled TypeScript', () => {
        expectTsPrograms([
            {
                name: 'growable_library',
                source: librarySource,
                environment: libraryEnvironment(),
                expected: libraryExpected,
            },
        ]);
    });

    it('gives all three resize natives a replaceable lens parameter', () => {
        const types = builtinTypes();
        for (const name of ['vectorPush', 'vectorTakeLast', 'vectorMove']) {
            const body = types.get(name)!.body;
            if (body.tag !== 'fn') throw Error(`Expected ${name} to be a function`);
            const first = body.args[0]!;
            expect(first.tag).toBe('flow');
            if (first.tag === 'flow') expect(first.replaceable).toEqual(REPLACEABLE);
        }
    });
});

describe('rejected resizes and borrows', () => {
    for (const [name, source, code] of [
        [
            'an element view is live',
            '{let mut v = [:1, 2:]\n let view = ~v[0]\n v.push(3)\n dup(~view)}',
            'use-while-borrowed',
        ],
        [
            'a slice view is live',
            '{let mut v = [:1, 2:]\n let s = ~Vector.slice(~v, 0, 1)\n v.push(3)\n Vector.size(~s)}',
            'use-while-borrowed',
        ],
        [
            'a read loop borrows the vector',
            '{let mut v = [:1, 2:]\n for ~x in ~v { v.push(3) }}',
            'use-while-borrowed',
        ],
        [
            'a write loop borrows the vector',
            '{let mut v = [:1, 2:]\n for mut ~x in ~v { v.push(3) }}',
            'use-while-borrowed',
        ],
        ['the vector is a shared binding', '{let v = [:1:]\n v.push(2)\n ()}', 'plain-lens'],
        ['the vector is a shared parameter', 'fn f(v: Vector(Int)) { v.push(1) }\n1', 'plain-lens'],

        [
            'the receiver is a read-only lens',
            'fn f(~v: ~Vector(Int)) { v.push(1) }\n1',
            'lens-access-mismatch',
        ],
        [
            'the receiver is a slice view',
            '{let mut v = [:1:]\n let s = ~Vector.slice(~v, 0, 1)\n s.push(2)\n ()}',
            'replaceable-mismatch',
        ],
        [
            'the qualified member receives a slice view',
            '{let mut v = [:1:]\n let s = ~Vector.slice(~v, 0, 1)\n Vector.push(~s, 2)\n ()}',
            'replaceable-mismatch',
        ],
    ] as const) {
        it(`rejects a push when ${name}`, () => {
            expect(errorCode(source)).toBe(code);
        });
    }

    it('does not trust vector element storage across a native resize', () => {
        const source = `fn key(i, mut ~nodes) {
    let (k, _, _, _) = ~nodes[i]
    dup(~k)
}
try {
    let mut nodes = Vector.array(1, (0, -1, -1, 1))
    nodes.push((5, -1, -1, 1))
    key(0, ~nodes)
} catch {
    _ -> 0
}`;
        const optimized = prepareProgram(checkSource(source));
        const readers = analyzeVectorAccess(optimized).decisions.filter(
            (decision) => decision.shape.kind === 'vector-field',
        );
        expect(readers.length).toBeGreaterThan(0);
        expect(readers.every((decision) => !decision.eligible)).toBe(true);
        expect(readers.flatMap((decision) => decision.reasons)).toContain('unproven-caller');
    });
});

/** The compiled targets, as `expectRun` builds them, remembered so the toolchain is asked once. */
const compiledTargets = new Map<'native' | 'go', TargetConfig>();
const executionTarget = (backend: 'native' | 'go'): TargetConfig => {
    let target = compiledTargets.get(backend);
    if (!target) {
        target =
            backend === 'native'
                ? detectTarget('native')
                : goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim());
        compiledTargets.set(backend, target);
    }
    return target;
};

/**
 * Runs `source` on a compiled backend and checks its result. `environment` adds the library
 * natives, which no public source spelling reaches before the bundled vector library exists.
 */
const expectCompiled = async (
    backend: 'native' | 'go',
    source: string,
    expected: unknown,
    environment?: Map<string, Scheme>,
): Promise<void> => {
    const program = typedProgram(checkedEntry(source), environment ? { environment } : undefined);
    const target = executionTarget(backend);
    const { code } = compileProgram(program, source, { target });
    const wanted = [returned(expected)];
    if (backend === 'go') await buildAndRunGo(code, { target, expected: wanted });
    else
        for (const build of [{ sanitize: true }, { optimize: true }])
            await buildAndRun(code, { compiler: 'clang', ...build, target, expected: wanted });
};

const firstClassPush = '{let mut f = Vector.push\n let mut v = [:1:]\n f(~v, 2)\n v}';
/** A push chosen by a join reaches the native value's record entry instead of an in-place call. */
const joinedPush =
    '{let mut f = match true { true -> Vector.push; false -> Vector.push }\n let mut v = [:1:]\n f(~v, 2)\n v}';

describe('growable vectors on Wasm', () => {
    for (const [name, source, expected] of pushCases) {
        it(`pushes to ${name} in direct Wasm`, () => {
            expect(canonical(wasm(source))).toEqual(expected);
        });
    }

    it('moves, takes and pushes through a lens in direct Wasm', () => {
        expect(canonical(wasm(librarySource, libraryEnvironment()))).toEqual(libraryExpected);
    });

    it('pushes through a first-class Vector.push in direct Wasm', () => {
        expect(canonical(wasm(firstClassPush))).toEqual([1, 2]);
    });

    it('pushes through a joined Vector.push in direct Wasm', () => {
        expect(canonical(wasm(joinedPush))).toEqual([1, 2]);
    });
});

describe('growable vectors on C and Go', () => {
    for (const backend of ['native', 'go'] as const) {
        const runs = executionEnabled(backend);
        for (const [name, source, expected] of pushCases) {
            (runs ? it : it.skip)(
                `pushes to ${name} on ${backend}`,
                () => expectCompiled(backend, source, expected),
                120_000,
            );
        }
        (runs ? it : it.skip)(
            `moves, takes and pushes through a lens on ${backend}`,
            () => expectCompiled(backend, librarySource, libraryExpected, libraryEnvironment()),
            120_000,
        );
        (runs ? it : it.skip)(
            `pushes through a first-class Vector.push on ${backend}`,
            () => expectCompiled(backend, firstClassPush, [1, 2]),
            120_000,
        );
        (runs ? it : it.skip)(
            `pushes through a joined Vector.push on ${backend}`,
            () => expectCompiled(backend, joinedPush, [1, 2]),
            120_000,
        );
    }
});

describe('C leak counters for pushed elements', () => {
    const counted = executionEnabled('native');
    const tag = 'fn tag(n) {"n=${n}"}\n';
    /** `allocations` minus `frees` is what the program left behind: a leak. */
    const expectBalanced = ({ metrics }: { metrics: { allocations: number; frees: number } }) => {
        expect(metrics.allocations).toBeGreaterThan(0);
        expect(metrics.frees).toBe(metrics.allocations);
    };

    (counted ? it : it.skip)('frees the strings a push moves into a vector', async () => {
        const { metrics } = await resourceMetrics(
            `${tag}{let mut v = [::]\n v.push(tag(1))\n v.push(tag(2))\n ()}`,
        );
        expectBalanced({ metrics });
    });

    (counted ? it : it.skip)('frees the linear records a push moves into a vector', async () => {
        // A vector of linear elements has to be emptied before its scope ends, so the loop
        // consumes each one.
        const { metrics } = await resourceMetrics(
            `${tag}type linear Ticket = {name: String}\nfn unwrap(mut t: Ticket): String { let mut Ticket.{name} = t\n name }\n{let mut v = [::]\n v.push(Ticket.{name: tag(1)})\n v.push(Ticket.{name: tag(2)})\n for mut t in v { unwrap(t)}\n ()}`,
        );
        expectBalanced({ metrics });
    });

    (counted ? it : it.skip)(
        'frees a vector of pushed strings after a loop drains it',
        async () => {
            const { metrics } = await resourceMetrics(
                `${tag}{let mut v = [::]\n v.push(tag(1))\n v.push(tag(2))\n v.push(tag(3))\n for mut x in v { () }\n ()}`,
            );
            expectBalanced({ metrics });
        },
    );
});
