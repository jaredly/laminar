import { createDocumentChecker } from '../../src/document-checker.ts';
// The browser's project adapter agrees with the playground's checker: the same project is
// selected for a document, and the editor reports the codes the inspection pane does.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CompileError } from '@/src/core/errors.ts';
import { documentSnapshot } from '@/src/language-service/documents.ts';
import { symbolAt } from '@/src/language-service/queries.ts';
import {
    analyzeVirtualDocument,
    virtualPath,
    virtualUri,
} from '@/src/language-service/virtual-project.ts';
import '@/web/bundled-platform-files.ts';
import { playgroundMainPath } from '@/web/bundled-platforms.ts';
import { browserPlatform } from '@/web/browser-platforms.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';

/** An example application, which the playground opens at its authored path. */
const example = (path: string) =>
    readFileSync(join(import.meta.dir, '../../examples', path), 'utf8');
const counterPath = '/playground/platforms/tea-ui/apps/counter/main.lm';
const counter = example('platforms/tea-ui/apps/counter/main.lm');

/** What the playground's checker reports for a document. */
function checkedCodes(source: string, path: string, pure: boolean): string[] {
    try {
        checkPlaygroundSource(source, { path, pure, typeErrors: 'strict' });
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map(({ code }) => code);
    }
    return [];
}

function analyze(
    source: string,
    { path = playgroundMainPath, pure = false, defaultPlatform = true } = {},
) {
    const analysis = analyzeVirtualDocument(documentSnapshot(virtualUri(path), 1, source), {
        pure,
        defaultPlatform,
        platformHost: browserPlatform,
    });
    const unit = analysis.units.find((candidate) => candidate.id === path)!;
    const codes = analysis.diagnostics.map(({ code }) => code);
    /** The declaration of the name at the start of `needle`, and the unit it is in. */
    const definition = (needle: string, skip = 0) => {
        const found = symbolAt(analysis, unit.id, source.indexOf(needle) + skip)?.declaration;
        const target = found && analysis.units.find((one) => one.id === found.sourceId);
        return target && { path: target.path, name: found.name, start: found.selection.start };
    };
    /** Each diagnostic's code with the authored text it marks in the document. */
    const marked = () =>
        analysis.diagnostics.map(({ code, primary }) => [
            code,
            primary?.sourceId === path
                ? source.slice(primary.span.start, primary.span.end)
                : primary?.sourceId,
        ]);
    return { analysis, codes, definition, marked };
}

/** The editor's and the checker's codes, which every case here expects to agree. */
function expectParity(source: string, options: { path?: string; pure?: boolean } = {}) {
    const result = analyze(source, options);
    expect(result.codes).toEqual(
        checkedCodes(source, options.path ?? playgroundMainPath, options.pure ?? false),
    );
    return result;
}

describe('the virtual project adapter', () => {
    test('virtual URIs round-trip paths', () => {
        const path = '/playground/a b/#1?.lm';
        expect(virtualPath(virtualUri(path))).toBe(path);
        expect(virtualUri(playgroundMainPath)).toBe('laminar://files/playground/main.lm');
        expect(virtualPath('file:///playground/main.lm')).toBeUndefined();
    });

    test('a default-platform document', () => {
        const source = `fn double(n: Int) { n * 2 }
fn main() { Console.print("\${double(2)}") }
`;
        const { codes, definition } = expectParity(source);
        expect(codes).toEqual([]);
        expect(definition('double(2)')).toEqual({
            path: playgroundMainPath,
            name: 'double',
            start: 3,
        });
        expect(definition('print', 0)?.path).toBe('/@laminar/default/Console.lm');
    });

    test('a pure document', () => {
        const source = `fn add(a: Int, b: Int) { a + b }
add(1, 2)
`;
        const { codes, definition } = expectParity(source, { pure: true });
        expect(codes).toEqual([]);
        expect(definition('add(1')?.name).toBe('add');
    });

    test('a bundled platform with an imported module', () => {
        const path = counterPath;
        const source = counter;
        const { codes, definition } = expectParity(source, { path });
        expect(codes).toEqual([]);
        expect(definition('Model.{count: 0')?.path).toBe(
            '/playground/platforms/tea-ui/apps/counter/Model.lm',
        );
        expect(definition('accepted(model, model.count + 1)')).toMatchObject({ path });
    });

    test('an open peer uses the entry project and closed edits', () => {
        const path = '/playground/platforms/tea-ui/apps/counter/Model.lm';
        const edited = example('platforms/tea-ui/apps/counter/Model.lm').replace(
            'count: Int',
            'count: String',
        );
        const project = {
            example: 'examples/platforms/tea-ui/apps/counter/main.lm',
            entryPath: counterPath,
            entrySource: counter,
            pure: false,
            overlay: { [path]: edited },
        };
        const peer = documentSnapshot(virtualUri(path), 7, edited);
        const active = analyzeVirtualDocument(peer, { project, platformHost: browserPlatform });
        expect(active.rootId).toBe(counterPath);
        expect(active.units.find((unit) => unit.document === peer)).toMatchObject({
            path,
            loaded: true,
            text: edited,
        });
        expect(active.units.some((unit) => unit.path.endsWith('/platform/entry.lm'))).toBe(true);

        const entry = documentSnapshot(virtualUri(counterPath), 8, counter);
        const closed = analyzeVirtualDocument(entry, { project, platformHost: browserPlatform });
        expect(closed.units.find((unit) => unit.path === path)?.text).toBe(edited);
        expect(closed.diagnostics.some(({ primary }) => primary?.sourceId === counterPath)).toBe(
            true,
        );
        const clean = analyzeVirtualDocument(entry, {
            project: { ...project, overlay: {} },
            platformHost: browserPlatform,
        });
        expect(clean.diagnostics).toEqual([]);
    });

    test('a successful project edit cannot replace the immutable check for bundled sources', () => {
        const path = '/playground/platforms/tea-ui/apps/counter/Model.lm';
        const original = example('platforms/tea-ui/apps/counter/Model.lm');
        const edited = original + '\n// a project-only edit\n';
        const checker = createDocumentChecker({
            fixedModules: true,
            platformHost: browserPlatform,
        });
        const document = documentSnapshot(virtualUri(counterPath), 1, counter);
        const changed = analyzeVirtualDocument(document, {
            project: {
                example: 'examples/platforms/tea-ui/apps/counter/main.lm',
                entryPath: counterPath,
                entrySource: counter,
                pure: false,
                overlay: { [path]: edited },
            },
            platformHost: browserPlatform,
            session: checker.session,
        });
        expect(changed.diagnostics).toEqual([]);
        expect(changed.units.find((unit) => unit.path === path)?.text).toBe(edited);

        const reverted = checker.checkSource(counter, { path: counterPath });
        expect(reverted.sources.byPath(path)?.text).toBe(original);
    });

    test('a bundled platform type error lands on the authored text', () => {
        const path = counterPath;
        const source = counter.replace('accepted(model, 0)', 'accepted(model, "zero")');
        const { codes, marked } = expectParity(source, { path });
        expect(codes).toHaveLength(1);
        expect(marked()[0]![1]).toBe('"zero"');
    });

    test('a syntax error', () => {
        const { codes } = expectParity(`fn main() { let = }\n`);
        expect(codes.length).toBeGreaterThan(0);
    });

    test('a type error', () => {
        const { codes, marked } = expectParity(`fn f(n: Int) { n }
fn g() { f("x") }
fn main() { () }
`);
        expect(codes).toHaveLength(1);
        expect(marked()[0]![1]).toBe('"x"');
    });

    test('a missing import', () => {
        const { codes } = expectParity(`import ./Nowhere
fn main() { () }
`);
        expect(codes.length).toBeGreaterThan(0);
    });

    test('a plain file, when the default platform is off', () => {
        const source = `fn one() { 1 }
fn two() { one() + one() }
`;
        const { analysis, codes } = analyze(source, { defaultPlatform: false });
        expect(codes).toEqual([]);
        expect(() => checkPlaygroundSource(source, {}, false)).not.toThrow();
        const unit = analysis.units.find((one) => one.id === playgroundMainPath)!;
        expect(symbolAt(analysis, unit.id, source.indexOf('one() +'))?.declaration?.name).toBe(
            'one',
        );
    });

    // The inspection pane folds top-level expressions into the platform entry; only the run
    // sessions check each as a cell, which holds the document to its declarations alone. The
    // editor reports what the pane does, so a broken expression is marked where it is written.
    test('top-level expressions that only check as REPL cells', () => {
        const source = `fn double(n: Int) { n * 2 }
double("a")
double(3)
`;
        expect(
            checkPlaygroundSource(source, { typeErrors: 'strict', cells: true }).cells,
        ).toHaveLength(2);
        const { marked } = expectParity(source);
        expect(marked()).toEqual([['type-mismatch', '"a"']]);
        const pane: string[] = [];
        checkPlaygroundSource(source, {
            typeErrors: 'defer',
            onTypeErrors: (errors) => pane.push(...errors.diagnostics.map(({ code }) => code)),
        });
        expect(new Set(pane)).toEqual(new Set(['type-mismatch']));
    });

    test('imports nothing from node or bun', async () => {
        const reached: string[] = [];
        const built = await Bun.build({
            entrypoints: [join(import.meta.dir, '../../src/language-service/virtual-project.ts')],
            target: 'browser',
            plugins: [
                {
                    name: 'no-runtime-imports',
                    setup(build) {
                        build.onResolve({ filter: /^(node|bun):/ }, ({ path, importer }) => {
                            reached.push(`${path} from ${importer}`);
                            return { path, external: true };
                        });
                    },
                },
            ],
        });
        expect(built.success).toBe(true);
        expect(reached).toEqual([]);
    });
});
