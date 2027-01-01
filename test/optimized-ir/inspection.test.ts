import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSource } from '../backend/checked-source.ts';
import { optimizeTypedProgram } from '@/src/optimized-ir/optimize.ts';
import { printOptimizedProgram } from '@/src/optimized-ir/print.ts';
import { printTypedProgram } from '@/src/typed-ir/print-typed.ts';
import { expandNativeProgram } from '@/src/optimized-ir/expand.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { graphNodes, walkProgram } from '@/src/optimized-ir/walk.ts';
import type { Instruction } from '@/src/typed-ir/typed-ir.ts';
import { inspectSource } from '@/web/inspect.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import { corpus } from '../backend/accepted-corpus.ts';
import { checkedEntry } from '../backend/checked-entry.ts';
import { captureReviewArtifacts, reviewMetrics } from './capture-stage7.ts';

for (const [name, source] of [
    ['scalar-native', 'fn plus(mut x) {!x + 1}\nplus(2)'],
    ['incoming-lens', 'fn inc(mut ~x) {x = x + 1}\n{let mut x = 2\ninc(~x)\nx}'],
    ['checked-cleanup', 'try {throw Boom(7)} catch {mut Boom(n) -> n}'],
    [
        'scoped-restoration',
        'fn shifted(mut ~x) ~{lens v <- x + 2\n x = v - 2}\n{let mut x = 1\nshifted(~x) := 5\nx}',
    ],
] as const) {
    test(`${name}: optimized print fixture agrees across inspection backends`, () => {
        expect(printOptimizedProgram(optimizeTypedProgram(checkSource(source)))).toMatchSnapshot();
        // The playground checks the source under its own path, which its ids start with.
        const checked = checkPlaygroundSource(source, {}, false).program;
        const output = printOptimizedProgram(optimizeTypedProgram(checked));
        for (const backend of ['ts', 'c', 'go', 'wasm'] as const) {
            const view = inspectSource(source, backend, false);
            expect(view.error).toBeUndefined();
            expect(view.optimized).toBe(output);
            expect(view.typed).toBe(printTypedProgram(checked));
        }
    });
}

test('compatibility expansion resolves fresh-ID collisions deterministically with source origins', () => {
    const canonical = optimizeTypedProgram(checkSource('fn plus(mut x) {!x + 1}\nplus(2)'));
    for (const op of ['native', 'scalar-read'] as const) {
        const body = structuredClone(canonical.body);
        const instructions: Instruction[] = [];
        walkProgram(body, (instruction) => instructions.push(instruction));
        const target = instructions.find((i) => i.op === op)!;
        const native = instructions.find((i) => i.op === 'native')!;
        const constant = instructions.find((i) => i.op === 'constant')!;
        if (!('out' in target) || native.op !== 'native' || constant.op !== 'constant')
            throw Error('Invalid collision witness');
        const old = constant.out.id;
        const collision = `${target.out.id}/${op === 'native' ? 'native' : 'read'}`;
        constant.out.id = collision;
        native.args = native.args.map((id) => (id === old ? collision : id));
        verifyTypedProgram(body);
        const expanded = expandNativeProgram(body);
        verifyTypedProgram(expanded);
        expect(expandNativeProgram(body)).toEqual(expanded);
        const definitions: Instruction[] = [];
        walkProgram(expanded, (i) => definitions.push(i));
        const fresh = definitions.find((i) => 'out' in i && i.out.id === `${collision}#2`);
        expect(fresh?.op).toBe(op === 'native' ? 'global' : 'acquire');
        expect(fresh?.origin).toBe(target.origin);
    }
});

test('printed facts ignore DTO property insertion order throughout the graph', () => {
    const source = 'fn inc(mut ~x) {x = x + 1}\n{let mut x = 2\ninc(~x)\nx}';
    const original = checkSource(source);
    const reordered = structuredClone(original);
    for (const node of graphNodes(reordered)) {
        if (Array.isArray(node)) continue;
        const record = node as Record<string, unknown>;
        const entries = Object.entries(record).reverse();
        for (const [key] of entries) delete record[key];
        Object.assign(record, Object.fromEntries(entries));
    }
    expect(printOptimizedProgram(optimizeTypedProgram(reordered))).toBe(
        printOptimizedProgram(optimizeTypedProgram(original)),
    );
});

test('accepted corpus canonical bodies, origins and compatibility IDs remain stable', () => {
    for (const witness of corpus) {
        const original = checkSource(checkedEntry(witness.source));
        const before = structuredClone(original);
        const canonical = optimizeTypedProgram(original);
        const printed = printOptimizedProgram(canonical);
        expect(printOptimizedProgram(optimizeTypedProgram(original)), witness.name).toBe(printed);
        // Multiple rounds catch both oscillation and monotonically changing IDs.
        let next = canonical;
        for (let round = 0; round < 3; round++) {
            next = optimizeTypedProgram(next.body);
            expect(next.body, witness.name).toEqual(canonical.body);
            expect(printOptimizedProgram(next), witness.name).toBe(printed);
        }
        const expanded = expandNativeProgram(canonical.body);
        verifyTypedProgram(expanded);
        expect(expandNativeProgram(expanded), witness.name).toEqual(expanded);
        expect(expandNativeProgram(canonical.body), witness.name).toEqual(expanded);
        expect(original, witness.name).toEqual(before);
    }
}, 180_000);

test('final review artifacts and program-only metrics reproduce from the CLI', () => {
    const artifacts = captureReviewArtifacts();
    for (const { name, code } of artifacts)
        expect(code).toBe(
            readFileSync(join(import.meta.dir, `../../examples/emitted/${name}.lm.ts`), 'utf8'),
        );
    expect(reviewMetrics(artifacts)).toEqual(
        JSON.parse(readFileSync(join(import.meta.dir, 'stage7-metrics.json'), 'utf8')),
    );
}, 30_000);
