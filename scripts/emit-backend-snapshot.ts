#!/usr/bin/env bun
// Emit C and Go for every accepted corpus and sample program, plus examples/guess-my-number.lm,
// into an output directory, then print size counts for each target.
//
//   bun scripts/emit-backend-snapshot.ts <output-dir>
//
// Programs are sorted by name and numbered, so the same tree always produces the same files.
// Writes NNNN-<slug>.c / NNNN-<slug>.go and a manifest.txt mapping each number to its program.
// Programs the checker or a backend rejects are skipped and counted; other errors fail the run.

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compileSource, CompileError } from '../test/backend/checked-source.ts';
import { checkedEntry } from '../test/backend/checked-entry.ts';
import { cTestTarget } from '../test/backend/test-target.ts';
import { goTarget } from '../src/backend/target.ts';
import { snapshots } from '../test/backend/corpus-cases.ts';
import { samples } from '../test/backend/execution-samples.ts';

const outDir = process.argv[2];
if (!outDir) {
    console.error('usage: bun scripts/emit-backend-snapshot.ts <output-dir>');
    process.exit(2);
}
const dir = resolve(outDir);
await mkdir(dir, { recursive: true });

// The example declares a platform, which compileSource cannot resolve, so it goes through the
// CLI's emit and takes the generated program file. Its host bindings and main are not counted.
const exampleFile = resolve(import.meta.dir, '../examples/guess-my-number.lm');
const cli = resolve(import.meta.dir, '../cli/laminar.ts');

type Program = { name: string; source?: string; file?: string };

const programs: Program[] = [
    ...samples.map((s) => ({ name: `sample: ${s.name}`, source: checkedEntry(s.source) })),
    ...snapshots.flatMap((s) =>
        s.cases
            .filter((c) => !c.rejection())
            .map((c) => ({ name: `snapshot: ${c.name}`, source: checkedEntry(c.source) })),
    ),
    { name: 'example: examples/guess-my-number.lm', file: exampleFile },
].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

class Skip extends Error {}

async function emitExample(file: string, language: 'c' | 'go'): Promise<string> {
    const out = await mkdtemp(join(tmpdir(), 'laminar-example-'));
    try {
        const target = language === 'c' ? 'native' : 'go';
        const proc = Bun.spawn(['bun', cli, 'emit', file, '--target', target, '-o', out], {
            stdout: 'pipe',
            stderr: 'pipe',
        });
        const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
        if (code !== 0) throw new Skip(stderr.trim().split('\n').pop() ?? 'emit failed');
        const name = language === 'c' ? 'program.c' : 'program.go';
        const found: string[] = [];
        const walk = async (d: string): Promise<void> => {
            for (const entry of await readdir(d, { withFileTypes: true })) {
                const path = join(d, entry.name);
                if (entry.isDirectory()) await walk(path);
                else if (entry.name === name) found.push(path);
            }
        };
        await walk(out);
        if (found.length !== 1) throw Error(`expected one ${name}, found ${found.length}`);
        return await readFile(found[0]!, 'utf8');
    } finally {
        await rm(out, { recursive: true, force: true });
    }
}

const targets = [
    { language: 'c', ext: 'c', target: cTestTarget('test') },
    { language: 'go', ext: 'go', target: goTarget('test') },
] as const;

const slug = (name: string) =>
    name
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80)
        .toLowerCase();

const lineCount = (code: string) => code.split('\n').length - (code.endsWith('\n') ? 1 : 0);

const manifest: string[] = [];
const totals = Object.fromEntries(
    targets.map(({ language }) => [language, { emitted: 0, skipped: 0, lines: 0, voids: 0 }]),
);

for (const [index, program] of programs.entries()) {
    const number = String(index + 1).padStart(4, '0');
    const stem = `${number}-${slug(program.name)}`;
    manifest.push(`${stem}\t${program.name}`);
    for (const { language, ext, target } of targets) {
        const total = totals[language];
        let code: string;
        try {
            code = program.file
                ? await emitExample(program.file, language)
                : compileSource(program.source!, { target }).code;
        } catch (error) {
            if (error instanceof CompileError || error instanceof Skip) {
                total.skipped++;
                continue;
            }
            throw error;
        }
        total.emitted++;
        total.lines += lineCount(code);
        total.voids += code.match(/\(void\)/g)?.length ?? 0;
        await writeFile(join(dir, `${stem}.${ext}`), code);
    }
}

await writeFile(join(dir, 'manifest.txt'), manifest.join('\n') + '\n');

console.log(`programs: ${programs.length} (corpus, samples and examples/guess-my-number.lm)`);
for (const { language } of targets) {
    const t = totals[language];
    console.log(
        `${language}: emitted ${t.emitted}, skipped ${t.skipped}, lines ${t.lines}, (void) ${t.voids}`,
    );
}
