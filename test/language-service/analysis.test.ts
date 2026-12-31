import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitOptions } from '../../src/check-options.ts';
import { CompileError } from '../../src/core/errors.ts';
import { builtinInfoByName, builtinInfoByTarget } from '../../src/frontend/builtin-docs.ts';
import { builtinSourceBindings } from '../../src/frontend/builtin-modules.ts';
import { ItemCache, sessionOf } from '../../src/item-cache.ts';
import { analyzeDocument } from '../../src/language-service/analyze.ts';
import { definitionTypes } from '../../src/language-service/definition-types.ts';
import { documentSnapshot, LineIndex } from '../../src/language-service/documents.ts';
import { analyzeFileDocument } from '../../src/language-service/filesystem.ts';
import { formatDocument } from '../../src/language-service/format.ts';
import { inlayHints } from '../../src/language-service/inlay-hints.ts';
import {
    builtinAt,
    completionAt,
    prepareRename,
    referencesAt,
    renameAt,
    signatureAt,
    symbolAt,
} from '../../src/language-service/queries.ts';
import { semanticTokens } from '../../src/language-service/semantic-tokens.ts';
import { MemoryModuleHost } from '../../src/module-graph.ts';
import { analyzeProgram, checkProgram } from '../../src/module-check.ts';
import { parseSource } from '../../src/parse.ts';

const source = { id: '/workspace/main.lm', path: '/workspace/main.lm' };
const standalone = (text: string, version = 1) =>
    analyzeDocument({
        document: documentSnapshot('untitled:main.lm', version, text),
        source,
        configurationRevision: 3,
    });

describe('document positions', () => {
    test('round trips line content in UTF-16 across newline styles and EOF', () => {
        const index = new LineIndex('🙂\tA\r\nø\rZ\n');
        const positions = [
            { line: 0, character: 0 },
            { line: 0, character: 1 },
            { line: 0, character: 2 },
            { line: 0, character: 3 },
            { line: 0, character: 4 },
            { line: 1, character: 0 },
            { line: 1, character: 1 },
            { line: 2, character: 0 },
            { line: 2, character: 1 },
            { line: 3, character: 0 },
        ];
        expect(positions.map((position) => index.offsetAt(position))).toEqual([
            0, 1, 2, 3, 4, 6, 7, 8, 9, 10,
        ]);
        for (const position of positions)
            expect(index.positionAt(index.offsetAt(position))).toEqual(position);
        expect(index.positionAt(5)).toEqual({ line: 0, character: 4 });
        expect(index.offsetAt({ line: 0, character: 50 })).toBe(4);
        expect(index.positionAt(100)).toEqual({ line: 3, character: 0 });
        expect(new LineIndex('').positionAt(0)).toEqual({ line: 0, character: 0 });
    });
});

test('exposes inferred CodeLens types only for checked, unsigned top-level values', () => {
    const text = [
        '/// Inferred definitions',
        'const answer = 42',
        'fn identity(value) {',
        '    let copy = value',
        '    copy',
        '}',
        'written :: (Int) => Int',
        'fn written(value) { value }',
        'type Counter = Int',
        'impl Counter { fn make(value: Int) { Counter.(value) } }',
        'fn broken() { missing }',
        'fn unfinished(',
    ].join('\r\n');
    const analysis = standalone(text);
    const types = definitionTypes(analysis, analysis.units[0]!);
    expect(types).toEqual([
        expect.objectContaining({
            offset: text.indexOf('const answer'),
            insertionOffset: 0,
            label: 'answer :: Int',
            signature: 'answer :: Int',
        }),
        expect.objectContaining({
            offset: text.indexOf('fn identity'),
            label: 'identity :: (a) ={![]}> a where Droppable(a), Copyable(a)',
            signature: 'identity :: (a) ={![]}> a',
        }),
    ]);
    for (const definition of types) {
        const { insertionOffset, signature } = definition;
        const annotated = standalone(
            text.slice(0, insertionOffset) + signature + '\r\n' + text.slice(insertionOffset),
        );
        expect(annotated.declarations).toContainEqual(
            expect.objectContaining({ kind: 'signature', trust: 'checked', target: definition.id }),
        );
        expect(annotated.diagnostics.map(({ code }) => code)).toEqual(
            analysis.diagnostics.map(({ code }) => code),
        );
    }
});

test('uses exact written ranges and checked identities for forward calls and shadowed bindings', () => {
    const text = `/// A public description 🙂
fn caller(a: Int) {
    let first = later(a)
    let a = true
    (first, a)
}

fn later(a: Int) { a }

test "a unicode 🙂 label" { () }
`;
    const result = standalone(text);
    expect(result.document.uri).toBe('untitled:main.lm');
    expect(result.configurationRevision).toBe(3);
    expect(result.diagnostics).toEqual([]);
    expect(result.units[0]?.status).toBe('checked');
    expect(Object.isFrozen(result.units[0]?.parse.items)).toBe(true);
    const declarationAt = (offset: number) => symbolAt(result, source.id, offset)?.declaration;
    const call = text.indexOf('later(');
    const later = text.indexOf('later(', call + 1);
    expect(declarationAt(call)?.selection).toEqual({ start: later, end: later + 'later'.length });
    const parameter = text.indexOf('a: Int');
    const outerUse = text.indexOf('(a)') + 1;
    const innerUse = text.indexOf(', a)') + 2;
    expect(declarationAt(outerUse)?.selection).toEqual({ start: parameter, end: parameter + 1 });
    expect(declarationAt(innerUse)?.selection.start).toBe(text.indexOf('a = true'));
    expect(symbolAt(result, source.id, outerUse)?.type).toContain('Int');
    expect(symbolAt(result, source.id, innerUse)?.type).toContain('Bool');
    expect(result.declarations.find((entry) => entry.name === 'caller')?.documentation).toBe(
        'A public description 🙂',
    );
    const testDeclaration = result.declarations.find((entry) => entry.kind === 'test');
    expect(text.slice(testDeclaration?.selection.start, testDeclaration?.selection.end)).toBe(
        'a unicode 🙂 label',
    );
});

test('preserves compiler diagnostics and syntax outlines across document versions', () => {
    const errors = 'fn first() { missingOne }\nfn second() { missingTwo }\n';
    let strict: CompileError | undefined;
    try {
        analyzeProgram({ ...source, text: errors }, splitOptions({}));
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        strict = error;
    }
    const result = standalone(errors);
    if (strict === undefined) throw new Error('Expected strict compilation to reject the source');
    expect(result.diagnostics).toEqual(strict.diagnostics);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.units[0]?.status).toBe('type-error');
    expect(standalone(errors.replace('missingOne', '1'), 2).diagnostics).toHaveLength(1);
    expect(
        standalone(errors.replace('missingOne', '1').replace('missingTwo', '2'), 3).diagnostics,
    ).toEqual([]);

    const malformed = 'fn intact() { 1 }\nfn unfinished(\n';
    const damaged = standalone(malformed, 4);
    expect(damaged.units[0]?.status).toBe('syntax-error');
    expect(damaged.diagnostics[0]?.stage).toBe('parse');
    expect(damaged.declarations.map((decl) => decl.name)).toEqual(['intact']);
    expect(damaged.occurrences).toEqual([]);
    expect(() => checkProgram({ ...source, text: malformed }, splitOptions({}))).toThrow(
        CompileError,
    );
});

test('excludes generated names and retains occurrence-specific types across mutations', () => {
    const text = `fn caller() {
    let mut value = 1
    let before = !value
    value = true
    (before, !value)
}
`;
    const result = standalone(text);
    expect(result.diagnostics).toEqual([]);
    const first = text.indexOf('!value') + 1;
    const last = text.lastIndexOf('!value') + 1;
    expect(symbolAt(result, source.id, first)?.type).toContain('Int');
    expect(symbolAt(result, source.id, last)?.type).toContain('Bool');
    expect(symbolAt(result, source.id, first - 1)).toBeUndefined();
    expect(symbolAt(result, source.id, first)?.declaration?.id).toBe(
        symbolAt(result, source.id, last)?.declaration?.id,
    );
    expect(result.declarations.map((decl) => decl.name).sort()).toEqual([
        'before',
        'caller',
        'value',
    ]);
});

test('rebases written selections when a session reuses cached checking results', () => {
    const cache = new ItemCache();
    const session = sessionOf(cache);
    const analyze = (text: string, version: number) =>
        analyzeDocument({
            document: documentSnapshot('untitled:main.lm', version, text),
            source,
            session,
        });
    const initial = 'fn twice(x: Int) { x + x }\nfn result() { twice(2) }\n';
    expect(analyze(initial, 1).diagnostics).toEqual([]);
    const edited = '// 🙂 Move all definitions down\n\n' + initial.replace('x + x', 'x   +   x');
    const result = analyze(edited, 2);
    expect(result.diagnostics).toEqual([]);
    expect(cache.stats.rebased).toBeGreaterThan(0);
    const lastX = edited.indexOf('x }');
    const call = edited.indexOf('twice(2)');
    expect(symbolAt(result, source.id, lastX)?.occurrence?.span).toEqual({
        start: lastX,
        end: lastX + 1,
    });
    expect(symbolAt(result, source.id, lastX)?.declaration?.selection.start).toBe(
        edited.indexOf('x: Int'),
    );
    expect(symbolAt(result, source.id, call)?.declaration?.selection.start).toBe(
        edited.indexOf('twice('),
    );
});

test('keeps the active document outline and syntax diagnostics if its project fails early', () => {
    const text = 'fn intact() { 1 }\nfn unfinished(\n';
    const result = analyzeDocument({
        document: documentSnapshot('untitled:main.lm', 3, text),
        source,
        application: { id: '/workspace/app.lm', path: '/workspace/app.lm', text: 'fn malformed(' },
    });
    const active = result.units.find((unit) => unit.id === source.id);
    expect(active?.loaded).toBe(false);
    expect(active?.status).toBe('syntax-error');
    expect(result.declarations.some((declaration) => declaration.name === 'intact')).toBe(true);
    expect(
        result.diagnostics.filter((diagnostic) => diagnostic.primary?.sourceId === source.id),
    ).toHaveLength(1);
});

test('resolves the bundled platform without an application host', () => {
    const text = 'app { pf: platform "laminar:default" }\nfn main() { () }\n';
    const result = analyzeFileDocument(documentSnapshot('file:///virtual/main.lm', 1, text));
    expect(result.diagnostics).toEqual([]);
    expect(
        result.declarations
            .filter((decl) => decl.sourceId === result.rootId)
            .map((decl) => decl.name),
    ).toEqual(['main']);
});

test('discovers a multi-module platform application and overlays unsaved dependencies and link source', () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-editor-')));
    const write = (name: string, text: string) => {
        const path = join(workspace, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        return path;
    };
    const snap = (path: string, text: string, version = 1) =>
        documentSnapshot(pathToFileURL(path).href, version, text);
    try {
        const main = `app { pf: platform "./platform" }
import helpers/Helper

fn main() {
    Helper.answer()
    ()
}
`;
        const appPath = write('main.lm', main);
        const helper = 'type Helper = {}\nimpl Helper { fn answer() { 42 } }\n';
        const helperPath = write('helpers/Helper.lm', helper);
        const app = snap(appPath, main);
        const openHelper = snap(helperPath, helper);
        const contractPath = write(
            'platform/platform.lm',
            `platform "local:editor"
requires { main :: () => () }
exposes [Support]
`,
        );
        const linkPath = write('platform/entry.lm', 'fn run() { Support.boot(main) }\nrun()\n');
        write(
            'platform/Support.lm',
            'type Support = {}\nimpl Support { fn boot(main: () => ()) { main() } }\n',
        );
        write(
            'platform/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:editor',
                modules: ['Support'],
                entries: ['run'],
                linkImports: ['Support'],
                adapters: { 'c-native': { assembly: { sources: ['unavailable.c'] } } },
            }),
        );
        const config = { workspaceRoot: workspace, revision: 5 };
        const clean = analyzeFileDocument(openHelper, [], config);
        expect(clean.rootId).toBe(appPath);
        expect(clean.diagnostics).toEqual([]);
        expect(clean.configurationRevision).toBe(5);
        expect(clean.units.find((unit) => unit.id === helperPath)?.document).toBe(openHelper);
        const call = main.indexOf('answer');
        const symbol = symbolAt(clean, appPath, call + 1);
        expect(symbol?.occurrence?.span).toEqual({ start: call, end: call + 6 });
        expect(symbol?.declaration?.sourceId).toBe(helperPath);
        expect(symbol?.declaration?.selection.start).toBe(helper.indexOf('answer'));
        expect(
            clean.declarations.some((decl) => decl.sourceId === appPath && decl.name === 'run'),
        ).toBe(false);

        const broken = snap(helperPath, helper.replace('42', 'missing'), 2);
        const changed = analyzeFileDocument(app, [broken], config);
        expect(
            changed.diagnostics.some(
                (diagnostic) =>
                    diagnostic.code === 'unbound-name' &&
                    diagnostic.primary?.sourceId === helperPath,
            ),
        ).toBe(true);
        expect(
            changed.diagnostics.some((diagnostic) =>
                diagnostic.related.some(
                    (mark) =>
                        mark.sourceId === appPath &&
                        main.slice(mark.span.start).startsWith('import helpers/Helper'),
                ),
            ),
        ).toBe(true);
        expect(analyzeFileDocument(app, [], config).diagnostics).toEqual([]);
        expect(readFileSync(helperPath, 'utf8')).toBe(helper);

        const openLink = snap(linkPath, 'fn run() { missingLink() }\nrun()\n', 2);
        const linkError = analyzeFileDocument(app, [openLink], config);
        expect(linkError.diagnostics.some((diagnostic) => diagnostic.code === 'unbound-name')).toBe(
            true,
        );
        expect(
            linkError.diagnostics.some((diagnostic) => diagnostic.primary?.sourceId === appPath),
        ).toBe(false);

        const openContract = snap(contractPath, 'broken contract', 2);
        const contractError = analyzeFileDocument(app, [openContract], config);
        expect(
            contractError.diagnostics.some(
                (diagnostic) => diagnostic.primary?.sourceId === contractPath,
            ),
        ).toBe(true);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test('keeps checked groups across syntax and type damage without attaching an interrupted signature', () => {
    const text = `interrupted :: (Bool) => Bool
@ damaged
fn interrupted(x: Int) { x }

fn first(x: Int) { second(x) }
fn second(x: Int) { (first(x), missing) }
fn unrelated(n: Int) { n }
`;
    const analysis = standalone(text);
    expect(analysis.diagnostics.some(({ stage }) => stage === 'parse')).toBe(true);
    expect(analysis.diagnostics.some(({ code }) => code === 'unbound-name')).toBe(true);
    expect(symbolAt(analysis, source.id, text.indexOf('interrupted'))?.declaration?.trust).toBe(
        'signature-only',
    );
    expect(symbolAt(analysis, source.id, text.indexOf('interrupted'))?.type).toContain('Bool');
    expect(symbolAt(analysis, source.id, text.indexOf('interrupted(x'))?.type).toContain('Int');
    expect(symbolAt(analysis, source.id, text.indexOf('second(x)'))).toBeUndefined();
    expect(symbolAt(analysis, source.id, text.lastIndexOf('n }'))?.type).toContain('Int');
    expect(() => analyzeProgram({ ...source, text }, splitOptions({}))).toThrow(CompileError);
});

test('checks intact dependency units when a sibling import is damaged', () => {
    const text = 'import Good\nimport Broken\nfn main() { Good.answer() }\n';
    const analysis = analyzeDocument({
        document: documentSnapshot('untitled:main.lm', 1, text),
        source,
        host: new MemoryModuleHost({
            '/workspace/Good.lm': 'type Good = {}\nimpl Good { fn answer() { 42 } }\n',
            '/workspace/Broken.lm': 'type Broken = {}\nfn unfinished(\n',
        }),
    });
    expect(analysis.units.find(({ path }) => path.endsWith('/Broken.lm'))?.status).toBe(
        'syntax-error',
    );
    expect(analysis.units.find(({ path }) => path.endsWith('/Good.lm'))?.status).toBe('checked');
    const answer = symbolAt(analysis, source.id, text.indexOf('answer'));
    expect(answer?.type).toContain('Int');
    expect(answer?.declaration?.sourceId).toBe('/workspace/Good.lm');
});

test('indexes closures, nominal constructors and annotations at their written tokens', () => {
    const text = `type Choice = [Yes(Int), No]
fn use(value: Choice) {
    let local = 2
    let apply = fn (local: Int) { local }
    match value {
        Choice.Yes(n) -> apply(n) + local
        Choice.No -> local
    }
}
fn make() { Choice.Yes(42) }
`;
    const result = standalone(text);
    expect(result.diagnostics).toEqual([]);
    const unit = result.units[0]!;
    const local = text.indexOf('local =');
    const captured = text.indexOf('+ local') + 2;
    expect(symbolAt(result, source.id, captured)?.declaration?.selection.start).toBe(local);
    const inner = text.indexOf('local }');
    expect(symbolAt(result, source.id, inner)?.declaration?.selection.start).toBe(
        text.indexOf('local: Int'),
    );
    const type = symbolAt(result, source.id, text.indexOf('Choice)'));
    expect(type?.declaration?.selection.start).toBe(text.indexOf('Choice ='));
    const yes = text.indexOf('Yes(Int)');
    expect(referencesAt(result, unit, yes, true).map(({ start }) => start)).toEqual([
        yes,
        text.indexOf('Yes(n)'),
        text.indexOf('Yes(42)'),
    ]);
});

test('completes unfinished bindings and fields and counts arguments through nested syntax', () => {
    const prefix = 'fn choose(first: Int, second: Int) { first + second }\n';
    const check = (tail: string) => {
        const result = standalone(prefix + tail);
        return { result, unit: result.units[0]!, offset: result.document.text.length };
    };
    {
        const { result, unit, offset } = check('fn work(outer: Int) {\n    let local = 1\n    lo');
        const options = completionAt(result, unit, offset);
        expect(options.find(({ name }) => name === 'local')).toMatchObject({
            span: { start: offset - 2, end: offset },
        });
        expect(options.find(({ name }) => name === 'local')?.type).toBeUndefined();
    }
    {
        const { result, unit, offset } = check(
            'fn work() {\n    let record = {alpha: 1, beta: 2}\n    record.a',
        );
        expect(completionAt(result, unit, offset).map(({ name }) => name)).toEqual(['alpha']);
    }
    {
        const { result, unit, offset } = check(
            'fn work() {\n    let mut record = {old: 1}\n    record := {fresh: 2}\n    record.',
        );
        expect(completionAt(result, unit, offset)).toEqual([]);
    }
    {
        const { result, unit, offset } = check(
            'fn work() { choose(choose(2, 3), /* , */ ("a,b", 1), ',
        );
        expect(signatureAt(result, unit, offset)).toMatchObject({
            activeParameter: 1,
            parameters: ['Int', 'Int'],
        });
    }
});

test('renames exact paired tokens, preserves fields and rejects capture, builtins, and stale edits', () => {
    const text = `choose :: (Int) => Int
fn choose(input) { input }
fn work(outer: Int) {
    let local = choose(outer)
    let closure = fn (inner: Int) { local + inner }
    let record = {local: 1}
    (local, closure(2), record.local, "local")
    // local
}
`;
    const analysis = standalone(text, 12);
    expect(analysis.diagnostics).toEqual([]);
    const unit = analysis.units[0]!;
    const call = text.indexOf('choose(outer');
    expect(prepareRename(analysis, unit, call).declaration.name).toBe('choose');
    expect(renameAt(analysis, unit, call, 'pick', 12).map(({ span }) => span.start)).toEqual([
        0,
        text.indexOf('choose(input'),
        call,
    ]);
    const captured = text.indexOf('local +');
    expect(renameAt(analysis, unit, captured, 'renamed', 12).map(({ span }) => span.start)).toEqual(
        [text.indexOf('local ='), captured, text.indexOf('local, closure')],
    );
    expect(() => renameAt(analysis, unit, captured, 'inner', 12)).toThrow('conflict');
    expect(() => renameAt(analysis, unit, captured, 'outer', 12)).toThrow('conflict');
    expect(() => renameAt(analysis, unit, captured, 'dup', 12)).toThrow('name');
    expect(() => renameAt(analysis, unit, captured, 'renamed', 11)).toThrow('changed');
    expect(() => prepareRename(analysis, unit, text.indexOf('record.local') + 7)).toThrow('safely');
});

test('indexes borrowed pattern bindings without exposing normalization temporaries', () => {
    const text = 'fn borrow(mut pair: (Int, Int)) {\n  let (a, b) = ~pair\n  (!a, !b)\n}\n';
    const analysis = standalone(text, 4);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.declarations.map(({ name }) => name).sort()).toEqual([
        'a',
        'b',
        'borrow',
        'pair',
    ]);
    const selection = text.indexOf('(a,') + 1;
    const use = text.indexOf('!a') + 1;
    expect(symbolAt(analysis, source.id, use)?.declaration?.selection.start).toBe(selection);
    expect(
        renameAt(analysis, analysis.units[0]!, use, 'left', 4).map(({ span }) => span.start),
    ).toEqual([selection, use]);
});

test('overlays resolved semantic tokens and splits multiline lexical spans', () => {
    const text = [
        '/// A picker',
        'type Choice = [Yes(Int), No]',
        'type Point = {alpha: Int}',
        'fn pick(first, second: Int) {',
        '    let total = first + second',
        '    /* multi',
        '       line */',
        '    let label = "a\n  🙂 b"',
        '    let record = {alpha: total}',
        '    (Bool.not(false), Choice.Yes(total), String.charList(label), record)',
        '}',
        '',
    ].join('\n');
    const analysis = standalone(text);
    expect(analysis.diagnostics).toEqual([]);
    const tokens = semanticTokens(analysis, analysis.units[0]!);
    const tokenAt = (offset: number) =>
        tokens.find((one) => one.span.start <= offset && offset < one.span.end);
    expect(tokenAt(text.indexOf('pick('))).toMatchObject({ type: 'function' });
    expect(tokenAt(text.indexOf('pick('))?.modifiers).toContain('declaration');
    expect(tokenAt(text.indexOf('first'))).toMatchObject({ type: 'parameter' });
    expect(tokenAt(text.indexOf('first'))?.modifiers).toContain('declaration');
    expect(tokenAt(text.indexOf('total'))).toMatchObject({ type: 'variable' });
    expect(tokenAt(text.indexOf('total'))?.modifiers).toContain('declaration');
    expect(tokenAt(text.indexOf('Choice ='))).toMatchObject({ type: 'type' });
    expect(tokenAt(text.indexOf('Choice ='))?.modifiers).toContain('declaration');
    expect(tokenAt(text.indexOf('Yes(Int)'))).toMatchObject({ type: 'enumMember' });
    expect(tokenAt(text.indexOf('Yes(total)'))).toMatchObject({ type: 'enumMember' });
    expect(tokenAt(text.indexOf('not'))).toMatchObject({
        type: 'function',
        modifiers: ['defaultLibrary'],
    });
    expect(tokenAt(text.indexOf('charList'))).toMatchObject({
        type: 'function',
        modifiers: ['defaultLibrary'],
    });
    expect(tokenAt(text.indexOf('alpha: Int'))).toMatchObject({ type: 'property' });
    expect(tokenAt(text.indexOf('/// A picker'))).toMatchObject({
        type: 'comment',
        modifiers: ['documentation'],
    });
    expect(tokenAt(text.indexOf('Bool'))).toMatchObject({
        type: 'type',
        modifiers: ['defaultLibrary'],
    });
    for (const token of tokens)
        expect(text.slice(token.span.start, token.span.end)).not.toMatch(/[\r\n]/);
    for (let index = 1; index < tokens.length; index++)
        expect(tokens[index - 1]!.span.end).toBeLessThanOrEqual(tokens[index]!.span.start);
    const blockStart = text.indexOf('/* multi');
    const blockEnd = text.indexOf('line */') + 'line */'.length;
    expect(
        tokens
            .filter((token) => token.span.start >= blockStart && token.span.end <= blockEnd)
            .map((token) => text.slice(token.span.start, token.span.end)),
    ).toEqual(['/* multi', '       line */']);

    const damaged = 'fn intact(x: Int) { x }\nfn unfinished(\n';
    const broken = standalone(damaged);
    const brokenTokens = semanticTokens(broken, broken.units[0]!);
    const brokenTokenAt = (offset: number) =>
        brokenTokens.find((one) => one.span.start <= offset && offset < one.span.end);
    expect(brokenTokenAt(damaged.indexOf('intact'))).toMatchObject({ type: 'function' });
    expect(brokenTokenAt(damaged.indexOf('x'))).toMatchObject({ type: 'parameter' });
    expect(brokenTokenAt(damaged.indexOf('Int'))).toMatchObject({
        type: 'type',
        modifiers: ['defaultLibrary'],
    });
    for (let index = 1; index < brokenTokens.length; index++)
        expect(brokenTokens[index - 1]!.span.end).toBeLessThanOrEqual(
            brokenTokens[index]!.span.start,
        );
});

test('offers checked inlay hints for bindings and selected call parameters', () => {
    const text = [
        'fn add(first, second: Int) { first + second }',
        'fn pair(left, right) { (left, right) }',
        'fn same(left, right) { (left, right) }',
        'fn caller(left: Int) { same(left, 2) }',
        'fn main(value: Int) {',
        '    let total = add(value, 2)',
        '    let (a, b) = (1, 2)',
        '    let {alpha} = {alpha: 3}',
        '    let record = {alpha: 1}',
        '    pair(value, total)',
        '    (total, a, b, alpha, record)',
        '}',
        '',
    ].join('\n');
    const analysis = standalone(text);
    expect(analysis.diagnostics).toEqual([]);
    const unit = analysis.units[0]!;
    const hints = inlayHints(analysis, unit);
    const hintAt = (offset: number, kind?: string) =>
        hints.find((hint) => hint.offset === offset && (!kind || hint.kind === kind));
    const endOf = (needle: string) => text.indexOf(needle) + needle.length;
    expect(hintAt(endOf('first'), 'type')).toMatchObject({ label: ': Int', kind: 'type' });
    expect(hintAt(endOf('second'), 'type')).toBeUndefined();
    expect(hintAt(endOf('total'), 'type')).toMatchObject({ label: ': Int', kind: 'type' });
    expect(hintAt(endOf('value'), 'type')).toBeUndefined();
    expect(hintAt(text.indexOf('(a, b)') + 2, 'type')).toBeUndefined();
    expect(hintAt(text.indexOf('(a, b)') + 5, 'type')).toBeUndefined();
    const shorthand = text.indexOf('{alpha} =') + 1 + 'alpha'.length;
    expect(hintAt(shorthand, 'type')).toBeUndefined();

    const addCall = text.indexOf('add(value, 2)');
    expect(hintAt(addCall + 'add('.length, 'parameter')).toMatchObject({
        label: 'first:',
        kind: 'parameter',
        paddingRight: true,
    });
    expect(hintAt(addCall + 'add(value, '.length, 'parameter')).toMatchObject({
        label: 'second:',
        paddingRight: true,
    });
    const pairCall = text.indexOf('pair(value, total)');
    expect(hintAt(pairCall + 'pair('.length, 'parameter')).toMatchObject({ label: 'left:' });
    expect(hintAt(pairCall + 'pair(value, '.length, 'parameter')).toMatchObject({
        label: 'right:',
    });
    const sameCall = text.indexOf('same(left, 2)');
    // An argument already written with the parameter's name needs no label.
    expect(hintAt(sameCall + 'same('.length, 'parameter')).toBeUndefined();
    expect(hintAt(sameCall + 'same(left, '.length, 'parameter')).toMatchObject({
        label: 'right:',
    });

    expect(inlayHints(analysis, unit, false)).toEqual([]);
    expect(
        inlayHints(analysis, unit, { bindings: false }).every((hint) => hint.kind === 'parameter'),
    ).toBe(true);
    expect(
        inlayHints(analysis, unit, { parameters: false }).every((hint) => hint.kind === 'type'),
    ).toBe(true);
});

test('shows the type of what a loop binds', () => {
    const text = [
        'fn f(names: List(String), mut ~counts: mut ~Vector(Int)) {',
        '    for name in names { name }',
        '    for ~count in ~counts { dup(~count) }',
        '    for (a, b) in [] { a }',
        '}',
    ].join('\n');
    const analysis = standalone(text);
    expect(analysis.diagnostics).toEqual([]);
    const at = (needle: string) => text.indexOf(needle) + needle.length;
    expect(inlayHints(analysis, analysis.units[0]!).filter((h) => h.kind === 'type')).toEqual([
        { offset: at('for name'), label: ': String', kind: 'type' },
        { offset: at('for ~count'), label: ': Int', kind: 'type' },
    ]);
});

test('keeps inlay hints out of unchecked regions and incomplete calls, and shares parameter names across modules', () => {
    const text = [
        'fn two(first, second) { (first, second) }',
        'fn broken() { let lost = missing }',
        'fn unresolved() { missing(1, 2) }',
        'fn fine() { let kept = 1',
        '    kept',
        '}',
        '',
    ].join('\n');
    const analysis = standalone(text);
    const hints = inlayHints(analysis, analysis.units[0]!);
    expect(hints.some((hint) => hint.offset === text.indexOf('lost') + 'lost'.length)).toBe(false);
    expect(
        hints.find((hint) => hint.offset === text.indexOf('kept') + 'kept'.length),
    ).toMatchObject({ label: ': Int', kind: 'type' });
    const missingCall = text.indexOf('missing(');
    expect(
        hints.some(
            (hint) =>
                hint.kind === 'parameter' &&
                hint.offset >= missingCall &&
                hint.offset <= missingCall + 'missing(1, 2)'.length,
        ),
    ).toBe(false);

    const damaged = 'fn two(first, second) { (first, second) }\nfn main() {\n    two(1, \n';
    const broken = standalone(damaged);
    expect(
        inlayHints(broken, broken.units[0]!).filter((hint) => hint.kind === 'parameter'),
    ).toEqual([]);

    const moduleText = 'import Good\nfn main() { let r = Good.pair(1, 2)\n r }\n';
    const modules = analyzeDocument({
        document: documentSnapshot('untitled:main.lm', 1, moduleText),
        source,
        host: new MemoryModuleHost({
            '/workspace/Good.lm':
                'type Good = {}\nimpl Good { fn pair(left: Int, right: Int) { (left, right) } }\n',
        }),
    });
    expect(modules.diagnostics).toEqual([]);
    const mainUnit = modules.units.find((unit) => unit.id === source.id)!;
    const moduleHints = inlayHints(modules, mainUnit);
    const call = moduleText.indexOf('Good.pair(') + 'Good.pair('.length;
    expect(moduleHints.find((hint) => hint.offset === call)).toMatchObject({
        label: 'left:',
        kind: 'parameter',
    });
    expect(moduleHints.find((hint) => hint.offset === moduleText.indexOf('2)'))).toMatchObject({
        label: 'right:',
        kind: 'parameter',
    });
});

test('shares builtin signatures and descriptions for hover, completion and lookup', () => {
    const dup = builtinInfoByName('dup');
    expect(dup?.description).toContain('Deep copy');
    expect(dup?.signature).toContain('Copyable');
    const not = builtinInfoByTarget('native/not');
    expect(not).toMatchObject({ name: 'Bool.not', description: 'Boolean negation.' });
    expect(not?.signature).toContain('Bool');
    expect(builtinInfoByName('Vector.size')?.description).toContain('elements');
    expect(builtinInfoByName('String.charList')?.description).toContain('code points');
    expect(builtinInfoByName('List')?.kind).toBe('type');
    expect(builtinInfoByName('List')?.description).toContain('linked list');
    for (const name of builtinSourceBindings().keys())
        if (/^[A-Za-z_][\w.]*$/.test(name))
            expect(builtinInfoByName(name)?.description).toBeTruthy();

    const globalText = 'fn work() {\n    let copy = du\n}\n';
    const globalAnalysis = standalone(globalText);
    expect(
        completionAt(globalAnalysis, globalAnalysis.units[0]!, globalText.indexOf('du') + 2).find(
            ({ name }) => name === 'dup',
        ),
    ).toMatchObject({
        type: expect.stringContaining('Copyable'),
        documentation: expect.stringContaining('Deep copy'),
    });
    const qualifiedText = 'fn work() {\n    Bool.\n}\n';
    const qualifiedAnalysis = standalone(qualifiedText);
    expect(
        completionAt(
            qualifiedAnalysis,
            qualifiedAnalysis.units[0]!,
            qualifiedText.indexOf('Bool.') + 5,
        ).find(({ name }) => name === 'not'),
    ).toMatchObject({
        type: expect.stringContaining('Bool'),
        documentation: 'Boolean negation.',
    });

    const sourceText = 'fn work() { Bool.not(true) }\n';
    const sourceAnalysis = standalone(sourceText);
    const unit = sourceAnalysis.units[0]!;
    expect(builtinAt(unit, sourceText.indexOf('Bool') + 1)?.info).toMatchObject({
        name: 'Bool',
        kind: 'type',
    });
    expect(builtinAt(unit, sourceText.indexOf('not') + 1)?.info).toMatchObject({
        name: 'Bool.not',
        kind: 'function',
    });
});

test('formats while preserving comments, meaning and idempotence', () => {
    const sourceText = [
        '// leading note',
        'fn  add( x, y ) {',
        '    x + y // trailing note',
        '}',
        '/* block',
        '   comment */',
        'fn use() { add(1, 2) }',
        '',
    ].join('\n');
    const formatted = formatDocument(sourceText);
    expect(formatted).toBeTruthy();
    for (const comment of ['// leading note', '// trailing note', '/* block', '   comment */'])
        expect(formatted).toContain(comment);
    expect(formatDocument(formatted!)).toBe(formatted);
    expect(formatDocument('fn broken(x) {')).toBeNull();
    expect(formatDocument('')).toBe('');

    const before = standalone(sourceText);
    const after = standalone(formatted!);
    expect(before.diagnostics).toEqual([]);
    expect(after.diagnostics).toEqual([]);
    expect(parseSource(formatted!).diagnostics).toEqual([]);
    const outline = (analysis: ReturnType<typeof standalone>) =>
        analysis.declarations
            .filter((declaration) => declaration.kind !== 'binding')
            .map((declaration) => ({
                name: declaration.name,
                kind: declaration.kind,
                type: declaration.type,
            }))
            .sort((left, right) => left.name.localeCompare(right.name));
    expect(outline(after)).toEqual(outline(before));
});

test('carries structured fixes only for proven local corrections', () => {
    const text = 'fn work() {\n    let count = 1\n    cuont\n}\n';
    const analysis = standalone(text);
    const diagnostic = analysis.diagnostics.find(({ code }) => code === 'unbound-name');
    const misspelled = text.indexOf('cuont');
    expect(diagnostic?.primary?.span).toEqual({ start: misspelled, end: misspelled + 5 });
    expect(diagnostic?.fixes).toEqual([
        {
            title: 'Change to `count`',
            code: 'unbound-name',
            edits: [
                {
                    span: { start: misspelled, end: misspelled + 5 },
                    text: 'count',
                    sourceId: source.id,
                },
            ],
        },
    ]);

    const movedText = 'fn work() { size }\n';
    const moved = standalone(movedText);
    expect(moved.diagnostics[0]?.fixes).toEqual([
        {
            title: 'Write `Vector.size`',
            code: 'unbound-name',
            edits: [
                {
                    span: { start: 12, end: 16 },
                    text: 'Vector.size',
                    sourceId: source.id,
                },
            ],
        },
    ]);

    const ambiguous = standalone('fn work() { let bat = 1\n let cot = 2\n cat }\n');
    expect(ambiguous.diagnostics[0]?.code).toBe('unbound-name');
    expect(ambiguous.diagnostics[0]?.fixes).toBeUndefined();

    const explained = standalone('fn work() { 1 = 2 }\n');
    const help = explained.diagnostics.find(({ help }) => help.length > 0);
    expect(help).toBeDefined();
    expect(help?.fixes).toBeUndefined();
});
