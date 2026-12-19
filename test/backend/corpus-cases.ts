import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkSource, compileSource } from './checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { checkedEntry, caughtEntry } from './checked-entry.ts';
import { batchOf } from './batches.ts';
import { samples, type ExecutionSample } from './execution-samples.ts';
import { corpusCases, corpusFiles, rejection } from './lm-corpus.ts';
import { vectorFailures } from './vector-samples.ts';
import { expectRun, type BackendName } from './backends.ts';

// Keep case classification lazy: an emission worker only checks its slice.
// The snapshot test reads the same cached classification for its summary.
export const snapshots = corpusFiles.map((file) => {
    const { cases, rejectedDefinitions } = corpusCases(file);
    return {
        file,
        rejectedDefinitions,
        cases: cases.map((c) => {
            let classification: { code?: string } | undefined;
            return {
                ...c,
                rejection: () => (classification ??= { code: rejection(c.source) }).code,
            };
        }),
    };
});

function corpusBatch(batch: number): ExecutionSample[] {
    const accepted = batchOf(
        snapshots.flatMap((s) => s.cases),
        batch,
    )
        .filter((c) => !c.rejection())
        .map((c) => ({
            name: `snapshot: ${c.name}`,
            source: c.source,
            get expected() {
                return c.expected
                    ? c.expected.value
                    : executeTypedProgram(checkSource(c.expectedSource));
            },
        }));
    return [...batchOf(samples, batch), ...accepted];
}

export async function runCorpusCase(backend: BackendName, c: ExecutionSample) {
    if (!c.fileBytes) return expectRun(backend, c.source, c);
    const directory = await mkdtemp(join(tmpdir(), 'laminar-corpus-file-'));
    try {
        const path = join(directory, 'output');
        await expectRun(backend, c.source, {
            ...c,
            stdin: path + '\n',
            file: { path, bytes: c.fileBytes },
        });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

export function executionCases(backend: BackendName, batch: number) {
    return [
        ...corpusBatch(batch).map((c) => ({
            name: `${backend}: ${c.name}`,
            run: () => runCorpusCase(backend, c),
        })),
        ...batchOf(vectorFailures, batch).map(([name, source, pattern]) => ({
            name: `${backend}: ${name} is catchable`,
            run: () => expectRun(backend, caughtEntry(source, pattern), { expected: true }),
        })),
    ];
}

export function emissionCases(backend: 'native' | 'go', batch: number) {
    const target = backend === 'native' ? cTestTarget('test') : goTarget('test');
    return corpusBatch(batch).map((c) => ({
        name: `emits ${backend === 'native' ? 'C' : 'Go'}: ${c.name}`,
        run: () => {
            compileSource(checkedEntry(c.source), { target });
        },
    }));
}
