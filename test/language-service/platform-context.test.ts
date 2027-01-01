// The language service analyzes platform modules, contracts, entries and workspace-owned
// helpers in their discovered project context, with editor ranges in the edited file.
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import * as nodeFs from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { documentSnapshot } from '@/src/language-service/documents.ts';
import { analyzeFileDocument, createFileAnalysisState } from '@/src/language-service/filesystem.ts';
import { inlayHints } from '@/src/language-service/inlay-hints.ts';
import {
    completionAt,
    prepareRename,
    referencesAt,
    renameAt,
    symbolAt,
} from '@/src/language-service/queries.ts';
import { semanticTokens } from '@/src/language-service/semantic-tokens.ts';

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const examples = join(repoRoot, 'examples/platforms');
const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): { root: string; write(relative: string, text: string): string } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-lsp-platform-')));
    roots.push(root);
    const write = (relative: string, text: string) => {
        const path = join(root, relative);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        return path;
    };
    return { root, write };
}

const snap = (path: string, text: string, version = 1) =>
    documentSnapshot(pathToFileURL(path).href, version, text);

function writePlatform(
    project: { write(relative: string, text: string): string },
    directory = 'pf',
    options: {
        modules?: readonly string[];
        entries?: readonly string[];
        requires?: string;
        moduleText?: string;
    } = {},
) {
    const modules = options.modules ?? ['Support'];
    project.write(
        `${directory}/platform.lm`,
        `platform "local:editor"
requires { ${options.requires ?? 'main :: () => ()'} }
exposes [${modules.join(', ')}]
`,
    );
    project.write(
        `${directory}/platform.json`,
        JSON.stringify({
            schemaVersion: 2,
            id: 'local:editor',
            modules,
            entries: options.entries ?? [],
            adapters: { 'c-native': { abiVersion: 1 } },
        }),
    );
    for (const module of modules) {
        project.write(
            `${directory}/${module}.lm`,
            options.moduleText ?? `type ${module} = {}\nimpl ${module} { fn answer() { 42 } }\n`,
        );
    }
}

const appSource = (platformPath = './pf', imports: readonly string[] = []) =>
    `app { pf: platform ${JSON.stringify(platformPath)} }
${imports.map((path) => `import ${path}\n`).join('')}fn main() { () }
`;

describe('language server project contexts', () => {
    test('analyzes an example platform module under package authority', async () => {
        const file = join(examples, 'game-2d/platform/Draw.lm');
        const text = readFileSync(file, 'utf8');
        const document = snap(file, text);
        const analysis = analyzeFileDocument(document, [], {
            workspaceRoot: join(repoRoot, 'examples'),
        });
        expect(analysis.diagnostics).toEqual([]);
        const unit = analysis.units.find((candidate) => candidate.id === file);
        expect(unit).toMatchObject({ status: 'checked', loaded: true });
        expect(unit?.document).toBe(document);
        const declaration = analysis.declarations.find(
            (candidate) => candidate.sourceId === file && candidate.name === 'textWidth',
        );
        expect(declaration?.trust).toBe('checked');
        const call = text.indexOf('textScale(size)');
        const symbol = symbolAt(analysis, file, call + 1);
        expect(symbol?.declaration?.sourceId).toBe(file);
        expect(symbol?.declaration?.selection.start).toBe(text.indexOf('fn textScale') + 3);
        const references = referencesAt(analysis, unit!, call + 1, true);
        expect(references.length).toBeGreaterThanOrEqual(2);
        expect(references.some((span) => span.start === call)).toBe(true);
        expect(
            semanticTokens(analysis, unit!).some(
                (token) => token.span.start === call && token.type === 'function',
            ),
        ).toBe(true);
    });

    test('validates a platform contract and reports its package diagnostics', () => {
        const project = workspace();
        writePlatform(project);
        const contract = join(project.root, 'pf/platform.lm');
        const disk = readFileSync(contract, 'utf8');
        const valid = analyzeFileDocument(snap(contract, disk), [], {
            workspaceRoot: project.root,
        });
        expect(valid.diagnostics).toEqual([]);
        expect(valid.units.find((unit) => unit.id === contract)).toMatchObject({
            status: 'checked',
        });

        const brokenText = disk.replace(
            'requires { main :: () => () }',
            'requires { main :: () => ()\n    main :: () => () }',
        );
        const broken = analyzeFileDocument(snap(contract, brokenText, 2), [], {
            workspaceRoot: project.root,
        });
        expect(
            broken.diagnostics.some(
                (diagnostic) =>
                    diagnostic.code === 'platform/duplicate-binding' &&
                    diagnostic.primary?.sourceId === contract,
            ),
        ).toBe(true);
        expect(broken.declarations).toEqual([]);

        const manifest = join(project.root, 'pf/platform.json');
        const manifestText = readFileSync(manifest, 'utf8');
        const mismatched = analyzeFileDocument(
            snap(contract, disk),
            [snap(manifest, manifestText.replace('local:editor', 'local:changed'), 2)],
            { workspaceRoot: project.root },
        );
        expect(mismatched.diagnostics.length).toBeGreaterThan(0);
    });

    test('reports entry diagnostics in the edited entry offsets', () => {
        const project = workspace();
        writePlatform(project, 'pf', { entries: ['platformRun'] });
        const entry = project.write(
            'pf/entry.lm',
            'fn platformRun() { () }\nfn broken() { 1 + true }\n',
        );
        project.write('apps/main.lm', appSource('../pf'));
        const text = readFileSync(entry, 'utf8');
        const entryDocument = snap(entry, text);
        const analysis = analyzeFileDocument(entryDocument, [], {
            workspaceRoot: project.root,
        });
        const diagnostic = analysis.diagnostics.find(
            (candidate) => candidate.code === 'type-mismatch',
        );
        expect(diagnostic?.primary).toMatchObject({ sourceId: entry });
        expect(text.slice(diagnostic!.primary!.span.start, diagnostic!.primary!.span.end)).toBe(
            'true',
        );
        const unit = analysis.units.find((candidate) => candidate.id === entry);
        expect(unit).toMatchObject({ loaded: true, status: 'type-error' });
        expect(unit?.document).toBe(entryDocument);
        // The application root owns the check, but the diagnostic is not placed there.
        expect(
            analysis.diagnostics.some(
                (candidate) => candidate.primary?.sourceId === join(project.root, 'apps/main.lm'),
            ),
        ).toBe(false);
    });

    test('maps hover, definition, references, completion, rename, tokens and hints to entry offsets', () => {
        const project = workspace();
        writePlatform(project, 'pf', { entries: ['platformRun'] });
        const text = `/// Entry helper
fn platformRun() {
    let value = gather(1)
    gather(value)
}
fn gather(n: Int) { n + 1 }
`;
        const entry = project.write('pf/entry.lm', text);
        project.write('apps/main.lm', appSource('../pf'));
        const analysis = analyzeFileDocument(snap(entry, text), [], {
            workspaceRoot: project.root,
        });
        expect(analysis.diagnostics).toEqual([]);
        const unit = analysis.units.find((candidate) => candidate.id === entry);
        expect(unit).toMatchObject({ loaded: true, status: 'checked' });
        if (!unit) throw new Error('Expected the entry unit');

        const call = text.indexOf('gather(1)');
        const nextCall = text.indexOf('gather(value)');
        const declarationAt = text.indexOf('fn gather') + 3;
        const symbol = symbolAt(analysis, entry, call + 1);
        expect(symbol?.occurrence?.span).toEqual({ start: call, end: call + 'gather'.length });
        expect(symbol?.declaration?.sourceId).toBe(entry);
        expect(symbol?.declaration?.selection.start).toBe(declarationAt);
        expect(symbol?.type).toContain('Int');

        const references = referencesAt(analysis, unit, call + 1, true).map(({ start, end }) => ({
            start,
            end,
        }));
        expect(references).toEqual([
            { start: call, end: call + 'gather'.length },
            { start: nextCall, end: nextCall + 'gather'.length },
            { start: declarationAt, end: declarationAt + 'gather'.length },
        ]);

        const completions = completionAt(analysis, unit, call + 2);
        expect(completions.map(({ name }) => name)).toContain('gather');
        expect(completions.find(({ name }) => name === 'gather')?.span).toEqual({
            start: call,
            end: call + 'gather'.length,
        });

        const prepare = prepareRename(analysis, unit, call + 1);
        expect(prepare.declaration.selection.start).toBe(declarationAt);
        const edits = renameAt(analysis, unit, call + 1, 'collect', 1);
        expect(edits.map(({ span }) => span.start)).toEqual([call, nextCall, declarationAt]);
        expect(edits.every(({ newText }) => newText === 'collect')).toBe(true);

        const tokens = semanticTokens(analysis, unit);
        expect(tokens.every(({ span }) => span.start >= 0 && span.end <= text.length)).toBe(true);
        const declarationToken = tokens.find(
            ({ span }) => span.start <= declarationAt && declarationAt < span.end,
        );
        expect(declarationToken).toMatchObject({ type: 'function' });
        expect(declarationToken?.modifiers).toContain('declaration');

        const valueEnd = text.indexOf('value') + 'value'.length;
        expect(
            inlayHints(analysis, unit).find(
                (hint) => hint.kind === 'type' && hint.offset === valueEnd,
            ),
        ).toMatchObject({ label: ': Int' });
    });

    test('honors unsaved entry, app and contract overlays', () => {
        const project = workspace();
        writePlatform(project, 'pf', {
            entries: ['platformRun'],
            modules: ['Support'],
            moduleText: 'type Support = {}\nimpl Support { fn answer(text: String) { text } }\n',
        });
        const entryText = 'fn platformRun() { () }\n';
        const entry = project.write('pf/entry.lm', entryText);
        const appPath = project.write('apps/main.lm', appSource('../pf'));
        const config = { workspaceRoot: project.root, sourceRoot: project.root };

        const brokenEntry = 'fn platformRun() { 1 + true }\n';
        const entryAnalysis = analyzeFileDocument(snap(entry, brokenEntry, 2), [], config);
        expect(
            entryAnalysis.diagnostics.some(
                (diagnostic) =>
                    diagnostic.code === 'type-mismatch' &&
                    diagnostic.primary?.sourceId === entry &&
                    brokenEntry.slice(
                        diagnostic.primary.span.start,
                        diagnostic.primary.span.end,
                    ) === 'true',
            ),
        ).toBe(true);

        const helperText =
            'import pf.Support\ntype Use = {}\nimpl Use { fn read() { Support.answer("ok") } }\n';
        const helper = project.write('lib/Use.lm', helperText);
        const goodApp = appSource('../pf', ['../lib/Use']);
        project.write('apps/other.lm', appSource('../pf'));
        const helperAnalysis = analyzeFileDocument(
            snap(helper, helperText),
            [snap(appPath, goodApp, 3)],
            config,
        );
        expect(helperAnalysis.diagnostics).toEqual([]);
        const badApp = appSource('../pf');
        const changed = analyzeFileDocument(
            snap(helper, helperText),
            [snap(appPath, badApp, 4)],
            config,
        );
        expect(changed.diagnostics.some((diagnostic) => diagnostic.code === 'import-path')).toBe(
            true,
        );

        const contract = join(project.root, 'pf/platform.lm');
        const diskContract = readFileSync(contract, 'utf8');
        const badContract = diskContract.replace(
            'requires { main :: () => () }',
            'requires { main :: () => ()\n    main :: () => () }',
        );
        const module = join(project.root, 'pf/Support.lm');
        const moduleText = readFileSync(module, 'utf8');
        const contractRecheck = analyzeFileDocument(
            snap(module, moduleText),
            [snap(contract, badContract, 2)],
            config,
        );
        expect(
            contractRecheck.diagnostics.some(
                (diagnostic) =>
                    diagnostic.code === 'platform/duplicate-binding' &&
                    diagnostic.primary?.sourceId === contract,
            ),
        ).toBe(true);
    });

    test('rechecks an open helper when its owner application overlay changes', () => {
        const project = workspace();
        writePlatform(project);
        const helperText =
            'import pf.Support\ntype Helper = {}\nimpl Helper { fn use() { Support.answer() } }\n';
        const helper = project.write('lib/Helper.lm', helperText);
        const app = project.write('main.lm', appSource('./pf', ['./lib/Helper']));
        const state = createFileAnalysisState();
        const config = { workspaceRoot: project.root, sourceRoot: project.root };
        const appText = readFileSync(app, 'utf8');
        const openHelper = snap(helper, helperText);
        const clean = analyzeFileDocument(
            openHelper,
            [snap(app, appText, 1)],
            config,
            undefined,
            state,
        );
        expect(clean.diagnostics).toEqual([]);
        expect(clean.rootId).toBe(app);
        const changedApp = appText.replace('import ./lib/Helper\n', '');
        const changed = analyzeFileDocument(
            openHelper,
            [snap(app, changedApp, 2)],
            config,
            undefined,
            state,
        );
        expect(changed.diagnostics.some((diagnostic) => diagnostic.code === 'import-path')).toBe(
            true,
        );
    });

    test('finds a workspace-owned helper module and analyzes it through its owner app', () => {
        const project = workspace();
        writePlatform(project);
        const helperText =
            'import pf.Support\ntype Helper = {}\nimpl Helper { fn use() { Support.answer() } }\n';
        const helper = project.write('shared/Helper.lm', helperText);
        const app = project.write('apps/main.lm', appSource('../pf', ['../shared/Helper']));
        const config = { workspaceRoot: project.root, sourceRoot: project.root };
        const analysis = analyzeFileDocument(snap(helper, helperText), [], config);
        expect(analysis.diagnostics).toEqual([]);
        expect(analysis.rootId).toBe(app);
        expect(analysis.units.find((unit) => unit.id === helper)).toMatchObject({
            loaded: true,
            status: 'checked',
        });
        // Without an owning application, the platform import is not authorized.
        rmSync(app);
        const standalone = analyzeFileDocument(snap(helper, helperText), [], config);
        expect(standalone.diagnostics.some((diagnostic) => diagnostic.code === 'import-path')).toBe(
            true,
        );
    });

    test('honors the explicit application setting for a shared helper', () => {
        const project = workspace();
        writePlatform(project, 'platform-a', {
            modules: ['Console'],
            moduleText: 'type Console = {}\nimpl Console { fn line(text: String) { () } }\n',
        });
        writePlatform(project, 'platform-b', {
            modules: ['Console'],
            moduleText: 'type Console = {}\nimpl Console { fn line(text: Int) { () } }\n',
        });
        // The generated manifest always identifies local:editor; make the two identities distinct.
        project.write(
            'platform-b/platform.lm',
            readFileSync(join(project.root, 'platform-b/platform.lm'), 'utf8').replace(
                'local:editor',
                'local:editor-b',
            ),
        );
        project.write(
            'platform-b/platform.json',
            readFileSync(join(project.root, 'platform-b/platform.json'), 'utf8').replace(
                'local:editor',
                'local:editor-b',
            ),
        );
        const helperText = `import pf.Console
type Special = {}
impl Special { fn use() { Console.line("ok") } }
`;
        const helper = project.write('shared/Special.lm', helperText);
        const a = project.write('apps/a.lm', appSource('../platform-a', ['../shared/Special']));
        const b = project.write('apps/b.lm', appSource('../platform-b', ['../shared/Special']));
        const base = { workspaceRoot: project.root, sourceRoot: project.root };
        const selected = (application: string) =>
            analyzeFileDocument(snap(helper, helperText), [], { ...base, application });
        expect(selected(a).diagnostics).toEqual([]);
        expect(
            selected(b).diagnostics.some((diagnostic) => diagnostic.code === 'type-mismatch'),
        ).toBe(true);
    });

    test('does not scan the workspace for app and package-local files', () => {
        const project = workspace();
        writePlatform(project);
        const contract = join(project.root, 'pf/platform.lm');
        const module = join(project.root, 'pf/Support.lm');
        const helperText = 'type Helper = {}\nimpl Helper { fn answer() { 42 } }\n';
        const helper = project.write('Helper.lm', helperText);
        const app = project.write('main.lm', appSource('./pf', ['./Helper']));
        // An unrelated application outside the local directories would only be read by the
        // workspace application index.
        project.write('unrelated/app.lm', appSource('../pf', []));
        const original = nodeFs.readdirSync;
        const listed: string[] = [];
        const spy = spyOn(nodeFs, 'readdirSync').mockImplementation(((
            path: Parameters<typeof nodeFs.readdirSync>[0],
            options?: Parameters<typeof nodeFs.readdirSync>[1],
        ) => {
            listed.push(String(path).replaceAll('\\', '/'));
            return (original as (...args: unknown[]) => unknown)(path, options);
        }) as typeof nodeFs.readdirSync);
        try {
            const config = { workspaceRoot: project.root };
            for (const [path, text] of [
                [contract, readFileSync(contract, 'utf8')],
                [module, readFileSync(module, 'utf8')],
                [app, readFileSync(app, 'utf8')],
                [helper, helperText],
            ] as const) {
                analyzeFileDocument(snap(path, text), [], config);
            }
            expect(listed.length).toBeGreaterThan(0);
            expect(listed.some((path) => path.includes('/unrelated'))).toBe(false);
            expect(listed.some((path) => path.endsWith('/unrelated/app.lm'))).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });
});
