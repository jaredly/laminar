import { spawnSync } from 'node:child_process';
import { checkedEntry, returned } from './checked-entry.ts';
import { canonical, normalize } from './backends.ts';
import { checkSource, compileSource, compileTs } from './checked-source.ts';
import { internalOutputBindings } from './internal-output.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget, type TargetConfig } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { typedProgram } from './typed-program.ts';
import { runtimeHelpers, type HelperVector } from '@/src/backend/runtime-spec.ts';
import type { RuntimeErrorName } from '@/src/runtime-errors.ts';

/**
 * A checked error a compiled target really raises where the reference raises a different one,
 * for one vector. The target is checked against this outcome, so a change in either side shows.
 */
export type PinnedDifference = {
    readonly reason: string;
    readonly error: RuntimeErrorName;
    readonly payload: readonly unknown[];
};

const assertionMessageOnly =
    'native, Go and Wasm raise `assertEqual failed` alone; the reference also gives the actual and expected operands, which the compiled targets do not build.';

/**
 * Vectors that the compiled targets (native C, Go and direct Wasm) pin to a different outcome,
 * keyed `helper / vector name`. Each is a genuine target difference, not a wrong vector, so the
 * vector is kept as written. Wasm matches the same nine, which `test/wasm/runtime-spec.test.ts`
 * checks.
 */
export const pinnedVectorDifferences: Readonly<Record<string, PinnedDifference>> =
    Object.fromEntries(
        [
            'assert-equal / strings are quoted',
            'assert-equal / an integral Float keeps its point',
            'assert-equal / a fractional Float and a Float from an Int literal',
            'assert-equal / negative zero',
            'assert-equal / NaN',
            'assert-equal / characters',
            'assert-equal / tuples',
            'assert-equal / variants',
            'assert-equal / vectors',
        ].map((name) => [
            name,
            {
                reason: assertionMessageOnly,
                error: 'AssertionFailed',
                payload: ['assertEqual failed'],
            },
        ]),
    );

/** Every vector of the shared runtime helper table, with its lane-independent name. */
export const runtimeVectors = runtimeHelpers.flatMap((spec) =>
    spec.vectors.map((vector) => ({ name: `${spec.name} / ${vector.name}`, vector })),
);

/**
 * A value as the result protocol carries it: JSON numbers, so a larger Int arrives as the nearest
 * double, and the non-finite numbers and negative zero in their object spelling.
 */
export function protocolValue(value: unknown, exactInts = false): unknown {
    if (typeof value === 'bigint') return exactInts ? value : Number(value);
    if (Array.isArray(value)) return value.map((item) => protocolValue(item, exactInts));
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, protocolValue(item, exactInts)]),
        );
    return normalize(value);
}

/**
 * The entry's result as the result protocol reports it. A checked entry returns `CorpusReturned`
 * with the value, or `CorpusFailed` with the checked error and its payload fields. A pinned
 * difference replaces the reference's error with the target's.
 */
export function expectedEntryResult(
    vector: HelperVector,
    pin?: PinnedDifference,
    exactInts = false,
): unknown {
    if ('returns' in vector && !pin) return returned(protocolValue(vector.returns, exactInts));
    const failure = pin ?? (vector as { error: RuntimeErrorName; payload?: readonly unknown[] });
    return {
        kind: 'variant',
        name: 'CorpusFailed',
        items: [
            {
                kind: 'variant',
                name: failure.error,
                items: protocolValue([...(failure.payload ?? [])], exactInts) as unknown[],
            },
        ],
    };
}

const goTargets = new Map<string, TargetConfig>();
const goTargetConfig = () => {
    if (!goTargets.has('go'))
        goTargets.set(
            'go',
            goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim()),
        );
    return goTargets.get('go')!;
};

/**
 * Compile a vector's program for one target and run it, checking the entry result and the
 * printed output. Mirrors `expectRun` for compiled targets, except that the checked error
 * outcome is the entry result itself rather than a value inside `CorpusReturned`.
 * Native builds twice, at -O0 under ASan/UBSan and at -O2. The direct Wasm target compares the
 * result protocol through `canonical`; generic TS builds one standalone module and runs it under
 * both Bun and Node. It compiles with exact integers, the TS mode with the language's 64-bit Int,
 * and its protocol carries a larger Int exactly, so the expected values keep their bigints.
 */
export async function runVectorOn(
    backend: 'native' | 'go' | 'wasm' | 'ts',
    vector: HelperVector,
    pin?: PinnedDifference,
): Promise<void> {
    const source = checkedEntry(vector.source);
    const bindings = internalOutputBindings(false);
    if (backend === 'wasm') {
        const program = typedProgram(source, { serviceBindings: bindings });
        const bytes = emitWasm(
            compileConcreteProgram(program, wasmTarget(), [
                { unit: program.units.at(-1)!.id, arguments: [] },
            ]),
        );
        const run = runWasm(bytes);
        const wanted = JSON.stringify(canonical(expectedEntryResult(vector, pin)));
        const actual = JSON.stringify(canonical(run.results[0]));
        if (run.results.length !== 1 || actual !== wanted)
            throw Error(`Wasm result ${actual}, expected ${wanted}`);
        if (run.output !== (vector.output ?? ''))
            throw Error(
                `Wasm output ${JSON.stringify(run.output)}, expected ${JSON.stringify(vector.output ?? '')}`,
            );
        return;
    }
    if (backend === 'ts') {
        const compiled = compileTs(checkSource(source, { serviceBindings: bindings }), {
            ints: 'exact',
        });
        const build = buildTs([{ name: 'vector', source: compiled.code }]);
        try {
            const wanted = JSON.stringify(canonical(expectedEntryResult(vector, pin, true)));
            for (const run of build.runs) {
                const outcome = run.result as { result?: unknown };
                const actual = JSON.stringify(canonical(outcome.result ?? outcome));
                if (actual !== wanted)
                    throw Error(`TS ${run.runtime} result ${actual}, expected ${wanted}`);
                if (run.stdout !== (vector.output ?? ''))
                    throw Error(
                        `TS ${run.runtime} output ${JSON.stringify(run.stdout)}, expected ${JSON.stringify(vector.output ?? '')}`,
                    );
            }
        } finally {
            build.cleanup();
        }
        return;
    }
    const target = backend === 'native' ? detectTarget('native') : goTargetConfig();
    const { code } = compileSource(source, {
        target,
        serviceBindings: bindings,
    });
    const options = {
        target,
        expected: [expectedEntryResult(vector, pin)],
        output: vector.output ?? '',
    };
    if (backend === 'go') await buildAndRunGo(code, options);
    else
        for (const build of [{ sanitize: true }, { optimize: true }])
            await buildAndRun(code, { compiler: 'clang', ...build, ...options });
}
