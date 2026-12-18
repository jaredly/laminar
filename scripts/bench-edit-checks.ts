// Edit-path benchmark (docs/done/aggressive-caching.md, Phase 9): for every picker example, how
// long a playground check takes cold and after each of three one-step edits. Run with `bun run
// bench:edits`; `--only <regex>` restricts the examples.
//
// Each example runs in a fresh child process, as `bench:playground` does, so its first check is a
// true cold compile (no JIT or module cache warmed by an earlier example). In that process one
// `ItemCache` is kept and the text is edited step by step, as a user's typing would:
//
//   cold     the example as it is, the first check of the process
//   body     one number or string literal in a statement changed (one line)
//   signature the first top-level `fn` renamed everywhere in the file: its signature line, its
//            definition and its callers change, so the item and everything that uses it re-check
//   comment  a line comment appended at the end of the file
//
// Each step is checked against the cache the previous step left, so the warm numbers are what a
// re-check after that edit costs. An edit that does not apply to an example is marked `-`. The
// diagnostics count of each step is shown, since a check with diagnostics stores nothing and its
// time is not a cache's time.
import { spawnSync } from 'node:child_process';
import { checkPlaygroundSource } from '../web/platform.ts';
import '../web/bundled-platform-files.ts';
import { sessionOf, ItemCache } from '../src/item-cache.ts';
import { countElaborations } from './count-elaborations.ts';
import { pickerCatalog } from './checked-examples.ts';

type Measured = { ms: number; elaborations: number; diagnostics: number; error?: string };
type Step = Measured | { na: true };
type ChildResult = { cold: Measured; body: Step; signature: Step; comment: Step };

const childMarker = 'BENCH_EDIT_JSON ';
const childTimeoutMs = 180_000;
const stepNames = ['body', 'signature', 'comment'] as const;
type StepName = (typeof stepNames)[number];

const codeLine = (line: string) => {
    const code = line.trim();
    return (
        code !== '' &&
        !code.startsWith('//') &&
        !code.startsWith('/*') &&
        !code.startsWith('*') &&
        !code.includes('::') &&
        !/^(import|app|platform)\b/.test(code)
    );
};

/** A number inside a statement, with one digit added: the same type, another value. */
function bodyEdit(text: string): string | undefined {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!codeLine(line)) continue;
        const match = /(?<![\w.])\d+(?![\w.])/.exec(line);
        if (!match) continue;
        const end = match.index + match[0].length;
        lines[i] = `${line.slice(0, end)}0${line.slice(end)}`;
        return lines.join('\n');
    }
    // No number: a string literal gets one more character.
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!codeLine(line)) continue;
        const match = /"[^"\n]*"/.exec(line);
        if (!match) continue;
        lines[i] = `${line.slice(0, match.index + 1)}x${line.slice(match.index + 1)}`;
        return lines.join('\n');
    }
    return undefined;
}

/** The first top-level `fn` (not `main`), renamed everywhere by whole word. */
function signatureEdit(text: string): string | undefined {
    const match = /^fn ([A-Za-z_]\w*)\s*\(/m.exec(text);
    const names = [...text.matchAll(/^fn ([A-Za-z_]\w*)\s*\(/gm)].map((m) => m[1]!);
    const name = names.find((n) => n !== 'main') ?? match?.[1];
    if (!name) return undefined;
    return text.replace(new RegExp(`\\b${name}\\b`, 'g'), `${name}Renamed`);
}

function commentEdit(text: string): string {
    return `${text.endsWith('\n') ? text : `${text}\n`}// bench comment edit\n`;
}

const editors: Record<StepName, (text: string) => string | undefined> = {
    body: bodyEdit,
    signature: signatureEdit,
    comment: commentEdit,
};

/** A check that throws (the playground shows it as an error) is timed, and marked `error`. */
function measure(text: string, path: string, cache: ItemCache): Measured {
    const start = performance.now();
    try {
        const counted = countElaborations(() =>
            checkPlaygroundSource(text, { path, typeErrors: 'defer', session: sessionOf(cache) }),
        );
        return {
            ms: performance.now() - start,
            elaborations: counted.elaborations,
            diagnostics: counted.value.diagnostics.length,
        };
    } catch (error) {
        return {
            ms: performance.now() - start,
            elaborations: 0,
            diagnostics: 0,
            error: (error instanceof Error ? error.message : String(error)).split('\n')[0]!,
        };
    }
}

/** Child side: one example, in this (fresh) process. */
function measureExample(id: string): ChildResult {
    const example = pickerCatalog()[id];
    if (!example) throw new Error(`no picker example ${id}`);
    const cache = new ItemCache();
    const cold = measure(example.source, example.path, cache);
    const result: Partial<ChildResult> = { cold };
    let text = example.source;
    for (const name of stepNames) {
        const edited = editors[name](text);
        if (edited === undefined) {
            result[name] = { na: true };
            continue;
        }
        text = edited;
        result[name] = measure(text, example.path, cache);
    }
    return result as ChildResult;
}

function runChild(id: string): { result?: ChildResult; error?: string } {
    const child = spawnSync(process.execPath, [import.meta.path, '--child', id], {
        encoding: 'utf8',
        timeout: childTimeoutMs,
        maxBuffer: 256 << 20,
    });
    const line = child.stdout?.split('\n').find((l) => l.startsWith(childMarker));
    if (line) return { result: JSON.parse(line.slice(childMarker.length)) as ChildResult };
    if (child.signal) return { error: `killed (${child.signal}) after timeout` };
    return { error: child.stderr?.trim().split('\n').at(-1) ?? `exit ${child.status}` };
}

const median = (values: readonly number[]): number | undefined => {
    if (!values.length) return undefined;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const ms = (value: number | undefined) =>
    value === undefined ? '-' : Math.round(value).toString();

function cell(step: Step | undefined, coldDiagnostics: number): string {
    if (!step || 'na' in step) return '-';
    if (step.error) return `${Math.round(step.ms)} (throws)`;
    return `${Math.round(step.ms)}${step.diagnostics === coldDiagnostics ? '' : ' (diag)'}`;
}

function report(): void {
    const only = process.argv.indexOf('--only');
    const pattern = only >= 0 ? new RegExp(process.argv[only + 1]!) : undefined;
    const ids = Object.keys(pickerCatalog())
        .filter((id) => !pattern || pattern.test(id))
        .sort();
    const rows: { id: string; result?: ChildResult; error?: string }[] = [];
    for (const id of ids) {
        rows.push({ id, ...runChild(id) });
    }
    console.log(
        `Edit-path check times in ms, one fresh process per example. cold = the first check of the process; body, signature, comment = a re-check after that edit against the cache the previous step left. "(diag)" marks a step whose diagnostics count differs from cold's. "-" = the edit does not apply.\n`,
    );
    console.log(
        '| example | cold | body | signature | comment | elaborations cold / body / sig / comment | diagnostics |',
    );
    console.log('| --- | ---: | ---: | ---: | ---: | --- | ---: |');
    const columns: Record<'cold' | StepName, number[]> = {
        cold: [],
        body: [],
        signature: [],
        comment: [],
    };
    let failed = 0;
    for (const { id, result, error } of rows) {
        const name = id.includes('flow') ? `**${id}**` : id;
        if (!result) {
            failed++;
            console.log(`| ${name} | err: ${error?.slice(0, 80)} | | | | | |`);
            continue;
        }
        const coldDiagnostics = result.cold.diagnostics;
        // Times of checks that throw are kept out of the medians.
        if (!result.cold.error) columns.cold.push(result.cold.ms);
        for (const step of stepNames) {
            const s = result[step];
            if (s && !('na' in s) && !s.error) columns[step].push(s.ms);
        }
        const elaborations = [result.cold, result.body, result.signature, result.comment]
            .map((s) => ('na' in s ? '-' : String(s.elaborations)))
            .join(' / ');
        const coldCell = result.cold.error
            ? `${Math.round(result.cold.ms)} (throws)`
            : ms(result.cold.ms);
        console.log(
            `| ${name} | ${coldCell} | ${cell(result.body, coldDiagnostics)} | ${cell(result.signature, coldDiagnostics)} | ${cell(result.comment, coldDiagnostics)} | ${elaborations} | ${coldDiagnostics} |`,
        );
    }
    console.log(
        `\nmedian ms over ${columns.cold.length} examples: cold ${ms(median(columns.cold))}; body ${ms(median(columns.body))}; signature ${ms(median(columns.signature))}; comment ${ms(median(columns.comment))}`,
    );
    if (failed) console.log(`${failed} examples failed in their child process`);
}

if (process.argv[2] === '--child') {
    const result = measureExample(process.argv[3]!);
    console.log(`${childMarker}${JSON.stringify(result)}`);
} else {
    report();
}
