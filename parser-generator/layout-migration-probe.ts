// Reproducible old/new comparison. The immutable baseline is loaded from Git
// into a temporary directory, independently of the current source reader.
// Run: bun parser-generator/layout-migration-probe.ts [baseline-revision]
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { extractBaseline } from './archived-baseline.ts';
import { readSourceLayout, readSourceLayoutTolerant, grammarConfig, scanSource } from './lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { grammar as self } from './self-lexer.ts';
import { parseSource } from '../src/parse.ts';
import { highlightSource } from '../src/highlight.ts';
import { formatSource } from '../web/format-source.ts';

const baseline = process.argv[2] ?? 'e414b2a';
const archived = extractBaseline(baseline);
const directory = archived.directory;
const counts: Record<string, number> = {};
const timings: Record<string, number> = {};
function timed<T>(name: string, operation: () => T): T {
    const start = performance.now();
    try {
        return operation();
    } finally {
        timings[name] = (timings[name] ?? 0) + performance.now() - start;
    }
}
const count = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const semantic = (a: unknown) =>
    JSON.parse(
        JSON.stringify(a, (key, value) =>
            key === 'loc' ||
            key === 'end' ||
            key === 'separators' ||
            key === 'listPrecedence' ||
            (key === 'layouts' && Array.isArray(value) && value.length === 0)
                ? undefined
                : value,
        ),
    );
const changed: Record<string, unknown[]> = {};
const note = (key: string, value: unknown) => (changed[key] ??= []).push(value);
const require = (ok: boolean, message: string) => {
    if (!ok) throw new Error(message);
};
const load = archived.load;
const spanChanges: Record<string, readonly number[]> = {
    'examples/platforms/retained-values/platform/Driver.lm': [842, 860],
    'examples/platforms/tea-ui/platform/Driver.lm': [2363, 2399],
};
const annotationSpanChanges = (path: string, delta: ReturnType<typeof differences>) =>
    equal(
        delta.map((d) => d.next),
        spanChanges[path],
    ) && delta.every((d) => /\.typ\.(loc|end)$/.test(d.path) && d.old === undefined);
function differences(a: any, b: any, path = ''): { path: string; old: unknown; next: unknown }[] {
    if (equal(a, b)) return [];
    if (a && b && typeof a === 'object' && typeof b === 'object')
        return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
            differences(a[key], b[key], `${path}.${key}`),
        );
    return [{ path, old: a, next: b }];
}
try {
    const oldReader = await load('parser-generator/lexer.ts');
    const oldGrammar = (await load('src/frontend/laminar-parser.ts')).grammar;
    const oldSelf = (await load('parser-generator/self-lexer.ts')).grammar;
    const oldParse = (await load('src/parse.ts')).parseSource;
    const oldHighlight = (await load('src/highlight.ts')).highlightSource;
    const oldFormat = (await load('web/format-source.ts')).formatSource;
    const paths = Bun.spawnSync(['git', 'ls-files', '-z', '--', '*.lm', '*.cst', '*.ir'])
        .stdout.toString()
        .split('\0')
        .filter(Boolean);
    const start = performance.now();
    for (const path of paths) {
        const source = readFileSync(resolve(path), 'utf8');
        const kind = path.endsWith('.lm') ? 'lm' : path.endsWith('.cst') ? 'cst' : 'ir';
        count(`${kind}:files`);
        const config = kind === 'cst' ? grammarConfig : undefined;
        let old: any;
        try {
            old = timed('legacy-reader', () => oldReader.readFile(source, config).node);
        } catch {
            count(`${kind}:reader-rejected`);
        }
        const neutral = timed('neutral-tolerant-reader', () =>
            readSourceLayoutTolerant(source, config),
        );
        const report =
            kind === 'lm' ? timed('source-report', () => parseSource(source)) : undefined;
        if (old) {
            count(`${kind}:reader-accepted`);
            require(equal(
                neutral.root,
                readSourceLayout(source, config).root,
            ), `Strict/tolerant source mismatch: ${path}`);
            require(!neutral.errors.length, `New reader rejection: ${path}`);
        }
        if (kind === 'cst') {
            require(old !== undefined, `Baseline grammar reader failed: ${path}`);
            const original = readFileSync(join(directory, path), 'utf8');
            const previous = oldSelf.parse(
                'File',
                oldReader.readFile(original, oldReader.grammarConfig).node,
            );
            const next = self.parseSource('File', readSourceLayout(original, grammarConfig).root);
            require(previous.type === next.type, `Grammar DSL acceptance: ${path}`);
            require(equal(semantic(previous), semantic(next)), `Grammar DSL AST: ${path}`);
            count('cst:bootstrap-compared');
            const current = self.parseSource('File', neutral.root);
            const currentOrdinary = self.parse(
                'File',
                oldReader.readFile(source, oldReader.grammarConfig).node,
            );
            require(current.type === 'success' &&
                equal(
                    semantic(current),
                    semantic(currentOrdinary),
                ), `Current grammar source parity: ${path}`);
            count('cst:current-parser-compared');
            continue;
        }
        if (kind !== 'lm') continue;
        require(equal(oldReader.scanSource(source), scanSource(source)), `Lexical events: ${path}`);
        count('lm:exact-lexical-events');
        const previous = old
            ? timed('legacy-strict-parser', () => oldGrammar.parse('File', old))
            : { type: 'lexical-failure' };
        const next = neutral.errors.length
            ? { type: 'lexical-failure' }
            : timed('source-strict-parser', () => grammar.parseSource('File', neutral.root));
        require(previous.type ===
            next.type, `Frontend acceptance: ${path}: ${previous.type} -> ${next.type}`);
        count(`lm:parser-${next.type}`);
        if (next.type === 'success') {
            require(equal(semantic(previous), semantic(next)), `Frontend semantic AST: ${path}`);
            if (!equal(previous, next)) {
                const delta = differences(previous, next);
                const addedAnnotationSpans = annotationSpanChanges(path, delta);
                const invalidRootEnvelope =
                    path === 'test/diagnostics/syntax-top-level-let.lm' &&
                    equal(delta, [{ path: '.value.0.end', old: 13, next: 12 }]);
                require(addedAnnotationSpans ||
                    invalidRootEnvelope, `Unexpected AST span drift: ${path}`);
                note('ast-spans', { path, delta });
            } else count('lm:exact-ast');
        }
        const oldReport = timed('legacy-report', () => oldParse(source));
        require(equal(oldReport.diagnostics, report!.diagnostics), `Diagnostics: ${path}`);
        require(equal(oldReport.recoveries, report!.recoveries), `Recovery metadata: ${path}`);
        require(equal(semantic(oldReport), semantic(report)), `Tolerant semantic report: ${path}`);
        if (!equal(oldReport, report)) {
            require(annotationSpanChanges(
                path,
                differences(oldReport, report),
            ), `Tolerant span drift: ${path}`);
        }
        count('lm:diagnostics-and-recovery');
        const previousColors = timed('legacy-coloring', () => oldHighlight(source)),
            nextColors = timed('source-coloring', () => highlightSource(source));
        if (!equal(previousColors, nextColors)) {
            const changedSpans = nextColors.spans.filter(
                (span: any, index: number) => !equal(span, previousColors.spans[index]),
            );
            require(changedSpans.every(
                (span: any) =>
                    previousColors.spans.find(
                        (old: any) => old.start === span.start && old.end === span.end,
                    )?.basis === 'lexical' && span.basis === 'grammar',
            ), `Color role regression: ${path}`);
            require(!previousColors.grammarComplete ||
                path ===
                    'examples/platforms/tea-ui/platform/Driver.lm', `Unexpected complete coloring change: ${path}`);
            note('coloring', {
                path,
                oldComplete: previousColors.grammarComplete,
                nextComplete: nextColors.grammarComplete,
                additionalLabels: changedSpans.length,
            });
        } else count('lm:exact-coloring');
        // Formatting is representative source printing, not a lossless serializer.
        if (path.startsWith('examples/')) {
            let formatted: string | undefined;
            try {
                formatted = oldFormat(source);
            } catch (error) {
                if (!String(error).includes('Could not format this source')) throw error;
                let refused = false;
                try {
                    formatSource(source);
                } catch (nextError) {
                    refused = String(nextError).includes('Could not format this source');
                }
                if (!refused) {
                    require(path ===
                        'examples/platforms/tea-ui/platform/Driver.lm', `Formatter acceptance: ${path}`);
                    const formatted = formatSource(source);
                    require(equal(
                        semantic(grammar.parseSource('File', readSourceLayout(source).root)),
                        semantic(grammar.parseSource('File', readSourceLayout(formatted).root)),
                    ), `Newly formatted AST: ${path}`);
                    require(formatSource(formatted) ===
                        formatted, `Newly formatted idempotence: ${path}`);
                    count('lm:formatter-newly-accepted');
                    note('formatting', {
                        path,
                        previous: 'refused',
                        next: 'accepted; semantic AST preserved',
                    });
                } else count('lm:formatter-refused');
            }
            if (formatted !== undefined) {
                require(formatSource(source) === formatted, `Formatter output: ${path}`);
                require(formatSource(formatted) === formatted, `Formatter idempotence: ${path}`);
                count('lm:exact-formatting');
            }
        }
    }
    console.log(
        JSON.stringify(
            {
                baseline,
                counts,
                changed,
                timingsMs: Object.fromEntries(
                    Object.entries(timings).map(([name, ms]) => [name, Math.round(ms)]),
                ),
                elapsedMs: Math.round(performance.now() - start),
            },
            null,
            2,
        ),
    );
} finally {
    archived.dispose();
}
