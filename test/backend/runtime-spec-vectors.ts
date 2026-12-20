import { spawnSync } from 'node:child_process';
import { checkedEntry, returned } from './checked-entry.ts';
import { normalize } from './backends.ts';
import { compileSource } from './checked-source.ts';
import { internalOutputBindings } from './internal-output.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget, type TargetConfig } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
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
    'native and Go raise `assertEqual failed` alone; the reference also gives the actual and expected operands, which the compiled targets do not build.';

/**
 * Vectors that the compiled targets pin to a different outcome, keyed `helper / vector name`.
 * Each is a genuine target difference, not a wrong vector, so the vector is kept as written.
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
export function protocolValue(value: unknown): unknown {
    if (typeof value === 'bigint') return Number(value);
    if (Array.isArray(value)) return value.map(protocolValue);
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, protocolValue(item)]),
        );
    return normalize(value);
}

/**
 * The entry's result as the result protocol reports it. A checked entry returns `CorpusReturned`
 * with the value, or `CorpusFailed` with the checked error and its payload fields. A pinned
 * difference replaces the reference's error with the target's.
 */
export function expectedEntryResult(vector: HelperVector, pin?: PinnedDifference): unknown {
    if ('returns' in vector && !pin) return returned(protocolValue(vector.returns));
    const failure = pin ?? (vector as { error: RuntimeErrorName; payload?: readonly unknown[] });
    return {
        kind: 'variant',
        name: 'CorpusFailed',
        items: [
            {
                kind: 'variant',
                name: failure.error,
                items: protocolValue([...(failure.payload ?? [])]) as unknown[],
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
 * Native builds twice, at -O0 under ASan/UBSan and at -O2.
 */
export async function runVectorOn(
    backend: 'native' | 'go',
    vector: HelperVector,
    pin?: PinnedDifference,
): Promise<void> {
    const source = checkedEntry(vector.source);
    const target = backend === 'native' ? detectTarget('native') : goTargetConfig();
    const { code } = compileSource(source, {
        target,
        serviceBindings: internalOutputBindings(false),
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
