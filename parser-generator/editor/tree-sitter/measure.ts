#!/usr/bin/env bun
// Slow measurements of the generated Laminar parser. They are not tests: the numbers are for the
// plan's results sections, and they take longer than a test should.
//
//   bun parser-generator/editor/tree-sitter/measure.ts recovery [--control <parser.wasm> <base-file>]
//   bun parser-generator/editor/tree-sitter/measure.ts perf
//   bun parser-generator/editor/tree-sitter/measure.ts choices [samples per rule]
//   bun parser-generator/editor/tree-sitter/measure.ts highlights
//
// `recovery` damages a small file and counts the items that survive. `--control` runs the same edits
// on another grammar and an equivalent file. `perf` gives sizes, generation time and parse times, and
// parses every prefix of a few files. `choices` compares the alternatives tree-sitter chose with the
// strict matcher's, over the corpus and random texts (laminar-choices.ts), with the debug parser and,
// for the labelled nodes, with the one that ships. `highlights` makes the edits of `recovery` and counts
// the items that keep their highlighting.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Language, Parser } from 'web-tree-sitter';
import { measureHighlightRecovery } from './highlight-spans.ts';
import { loadGenerated, loadHighlights } from './laminar-build.ts';
import { addRows, measureRecovery, pct, showItems } from './recovery.ts';
import { compareChoices, compareNodes, loadDebugParser } from './laminar-choices.ts';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import { readSourceLayout } from '../../lexer.ts';
import { corpus, sampleFiles } from './laminar-parity.ts';
import { generatedFiles, treeSitterGenerate } from './make.ts';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { laminarCstPath } from './laminar-build.ts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

/** The eight-item file of the phase 0 spike, which is valid in the full grammar too. */
export const recoveryBase = `x :: Int

alias Pair(a, b) = (a, b)

alias Box<a> = {value: Box<a>, count: Int}

fn add(x: Int, y: Int) {
    let z = f(x)(y)
    z
}

fn describe(n) {
    let r = {x: n, y: 3}
    match n {
        Some(v) -> "one \${v} and \${n}!"
        None -> "none"
    }
}

const k = 1

fn bump(r) {
    r.count := r.count
    r
}

fn last(xs) { xs }
`;

/** A few middle-sized corpus files, evenly spread over the list. */
const recoveryFiles = () =>
    corpus()
        .filter((file) => file.accepted && file.text.length > 1500 && file.text.length < 6000)
        .filter((_, index) => index % 6 === 0)
        .map((file) => file.text);

/** Many small corpus files. The few above vary by several points from one grammar to the next. */
const manyRecoveryFiles = () =>
    corpus()
        .filter((file) => file.accepted && file.text.length > 600 && file.text.length < 3000)
        .map((file) => file.text);

function printRows(name: string, parser: Parser, bases: string[]) {
    console.log(`\n${name}`);
    console.log(
        'edit'.padEnd(22),
        'n'.padEnd(4),
        'clean'.padEnd(7),
        'local'.padEnd(7),
        'items kept',
    );
    for (const r of addRows(bases.map((base) => measureRecovery(parser, base))))
        console.log(
            r.kind.padEnd(22),
            String(r.edits).padEnd(4),
            pct(r.clean, r.edits).padEnd(7),
            pct(r.local, r.edits).padEnd(7),
            `${pct(r.kept, r.eligible)}  (max parse ${r.maxMs.toFixed(0)} ms)`,
        );
}

async function perf() {
    const files = generatedFiles(readFileSync(laminarCstPath, 'utf8'), laminarEditor);
    const dir = mkdtempSync(join(tmpdir(), 'laminar-tree-sitter-perf-'));
    try {
        for (const [path, text] of Object.entries(files)) {
            mkdirSync(join(dir, path, '..'), { recursive: true });
            writeFileSync(join(dir, path), text);
        }
        const times = [1, 2, 3].map(() => {
            const began = performance.now();
            const result = treeSitterGenerate(dir, '(measure)');
            if (!result.ok) throw new Error(result.message);
            return performance.now() - began;
        });
        const c = readFileSync(join(dir, 'src', 'parser.c'), 'utf8');
        const define = (name: string) => new RegExp(`#define ${name} (\\d+)`).exec(c)?.[1];
        console.log(
            `tree-sitter generate ${Math.round(times.sort((a, b) => a - b)[1])} ms, parser.c ${(c.length / 1e6).toFixed(2)} MB,`,
            `states ${define('STATE_COUNT')} (${define('LARGE_STATE_COUNT')} large), symbols ${define('SYMBOL_COUNT')}`,
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
    const { parser, report } = await loadGenerated();
    console.log(`parser.wasm ${Math.round(report.wasmBytes / 1e3)} KB`);
    const accepted = corpus().filter((file) => file.accepted);
    const median = (text: string) => {
        const runs = Array.from({ length: 5 }, () => {
            const began = performance.now();
            parser.parse(text)!.delete();
            return performance.now() - began;
        });
        return runs.sort((a, b) => a - b)[2];
    };
    const bytes = accepted.reduce((n, file) => n + file.text.length, 0);
    const all = accepted.reduce((n, file) => n + median(file.text), 0);
    console.log(
        `corpus: ${accepted.length} files, ${Math.round(bytes / 1e3)} KB, ${all.toFixed(0)} ms in all`,
    );
    const largest = [...accepted].sort((a, b) => b.text.length - a.text.length).slice(0, 5);
    for (const file of largest)
        console.log(
            `  ${file.path}: ${(file.text.length / 1e3).toFixed(1)} KB, ${median(file.text).toFixed(1)} ms`,
        );
    for (const file of largest.slice(1, 4)) {
        let slowest = 0;
        let at = 0;
        const began = performance.now();
        for (let end = 0; end <= file.text.length; end++) {
            const start = performance.now();
            parser.parse(file.text.slice(0, end))!.delete();
            const ms = performance.now() - start;
            if (ms > slowest) [slowest, at] = [ms, end];
        }
        console.log(
            `  every prefix of ${file.path}: ${((performance.now() - began) / 1000).toFixed(1)} s, slowest ${slowest.toFixed(1)} ms at ${at}`,
        );
    }
}

async function choices(perRule: number) {
    const parser = await loadDebugParser();
    const { parser: shipped } = await loadGenerated();
    const groups: [string, string[]][] = [
        [
            'corpus',
            corpus()
                .filter((file) => file.accepted)
                .map((file) => file.text),
        ],
        ['random texts', sampleFiles(perRule, 23)],
    ];
    for (const [name, texts] of groups) {
        const kinds = new Map<string, { n: number; example: string }>();
        let compared = 0;
        let differ = 0;
        const unplaced = new Map<string, number>();
        for (const text of texts) {
            const tree = parser.parse(text)!;
            const result = compareChoices(text, tree.rootNode);
            if (!result) continue;
            compared += result.compared;
            differ += result.differ.length;
            for (const d of result.differ) {
                const kind = `${d.rule}: matcher took #${d.strictOption}, tree-sitter #${d.treeOption}`;
                const seen = kinds.get(kind) ?? { n: 0, example: text.slice(d.start, d.end) };
                kinds.set(kind, { ...seen, n: seen.n + 1 });
            }
            for (const m of result.missing)
                unplaced.set(
                    `${m.rule}#${m.option}`,
                    (unplaced.get(`${m.rule}#${m.option}`) ?? 0) + 1,
                );
        }
        console.log(
            `${name}: ${texts.length} texts, ${compared} choices compared, ${differ} differ (${((100 * differ) / compared).toFixed(3)}%)`,
        );
        for (const [kind, { n, example }] of [...kinds].sort((a, b) => b[1].n - a[1].n))
            console.log(`  ${n} ${kind}, e.g. ${JSON.stringify(example.slice(0, 70))}`);
        let nodes = 0;
        let wrong = 0;
        const bad: string[] = [];
        for (const text of texts) {
            const result = compareNodes(text, shipped.parse(text)!.rootNode);
            if (!result) continue;
            nodes += result.compared;
            wrong += result.missing.length;
            if (result.missing.length || result.extra.length) bad.push(text);
        }
        const refused = bad.filter(
            (text) => strict.traceSource('File', readSourceLayout(text).root).faults.length > 0,
        );
        console.log(
            `  shipped parser: ${nodes} labelled nodes, ${wrong} not in the tree, in ${bad.length} texts (an action refused the first match in ${refused.length} of them)`,
        );
        console.log(
            `  not in the tree under the same rule and range: ${[...unplaced].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`,
        );
    }
}

const [command, ...rest] = import.meta.main ? process.argv.slice(2) : [];
if (command === 'recovery') {
    const { parser } = await loadGenerated({
        name: 'laminar-items',
        edit: (text) => showItems(text, laminarEditor.entry),
    });
    printRows('laminar, the eight-item file', parser, [recoveryBase]);
    printRows('laminar, some corpus files', parser, recoveryFiles());
    const many = manyRecoveryFiles();
    printRows(`laminar, ${many.length} small corpus files`, parser, many);
    const at = rest.indexOf('--control');
    if (at >= 0) {
        const control = new Parser();
        control.setLanguage(await Language.load(rest[at + 1]));
        printRows('control', control, [readFileSync(rest[at + 2], 'utf8')]);
    }
} else if (command === 'perf') {
    await perf();
} else if (command === 'choices') {
    await choices(Number(rest[0] ?? 1500));
} else if (command === 'highlights') {
    const { parser, query } = await loadHighlights();
    for (const { kind, items, same } of measureHighlightRecovery(parser, query, recoveryFiles()))
        console.log(
            kind.padEnd(22),
            `${items} items`.padEnd(13),
            `${((100 * same) / items).toFixed(1)}% look the same`,
        );
} else if (import.meta.main) {
    console.error(
        'usage: measure.ts recovery [--control <parser.wasm> <base-file>] | perf | choices [n] | highlights',
    );
    process.exitCode = 2;
}
