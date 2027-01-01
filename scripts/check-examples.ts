// Corpus gate for `examples/**/*.lm`: every file is resolved in its inferred project context and
// checked strictly, and valid default-mode examples are analyzed by the language service too.
// Only the data table in `test/support/example-check-expectations.ts` classifies pure-mode files,
// deliberate failures with their diagnostic codes, and explicit application anchors for shared
// libraries. Stale or missing expectations fail the gate.
import { Glob } from 'bun';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkApplication } from '../cli/distribution/prepare.ts';
import { defaultPlatformSelection, usesDefaultPlatform } from '../src/default-platform.ts';
import {
    createFileContextResolver,
    type FileContextFilesystem,
    type PlatformPackageContext,
} from '../src/file-context.ts';
import { CompileError, checkSource } from '../src/compiler.ts';
import type { Diagnostic } from '../src/diagnostics.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { documentSnapshot } from '../src/language-service/documents.ts';
import {
    analyzeFileDocumentDiagnostics,
    createFileAnalysisState,
} from '../src/language-service/filesystem.ts';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { toModulePath, typeIdentifier } from '../src/module-path.ts';
import { analyzePlatformPackage, validatePlatformPackage } from '../src/platform/check-package.ts';
import {
    contractCheckTarget,
    packageLoader,
    platformApplicationAdapters,
    targetForProfile,
    type PlatformProjectRequest,
} from '../src/platform-project.ts';
import { filterCompileError, primarySourcePath, remapCompileError } from '../src/source-origin.ts';
import {
    applicationAnchors,
    expectedErrorExamples,
    pureExamples,
} from '../test/support/example-check-expectations.ts';

const repoRoot = realpathSync(join(import.meta.dir, '..'));
const examplesRoot = join(repoRoot, 'examples');

export type ExampleCheckOutcome = {
    /** Path relative to `examples/`, using slashes. */
    file: string;
    ok: boolean;
    codes: string[];
    error?: string;
};

type Session = ReturnType<typeof sessionOf>;

const filesystem: FileContextFilesystem = {
    exists: (path) => existsSync(path),
    read: (path) => readFileSync(path, 'utf8'),
    readdir: (path) => readdirSync(path),
    realpath: (path) => toModulePath(realpathSync(path)),
};

function canonical(path: string): string {
    return toModulePath(realpathSync(resolve(path)));
}

function samePath(left: string | undefined, right: string): boolean {
    return left !== undefined && toModulePath(left) === toModulePath(right);
}

function codesOf(error: CompileError): string[] {
    return [...new Set(error.diagnostics.map((diagnostic) => diagnostic.code))].sort();
}

function applicationSelectsPlatform(
    appPath: string,
    appText: string,
    packageRoot: string,
    session: Session,
): boolean {
    const parse = session.parse;
    const item = parse(appText).items.find(
        (entry) => entry.kind === 'valid' && entry.value.type === 'app-header',
    );
    if (!item || item.kind !== 'valid' || item.value.type !== 'app-header') return false;
    const path = item.value.path;
    if (!path.startsWith('./') && !path.startsWith('../')) return false;
    return samePath(canonical(join(dirname(appPath), path)), packageRoot);
}

function checkApplicationSource(options: {
    appPath: string;
    appText: string;
    bundled: boolean;
    pure?: boolean;
    entryText?: string;
    session: Session;
}): Array<{ profile?: string; error: CompileError }> {
    const { appPath, appText, bundled, session } = options;
    const sourceId = canonical(appPath);
    const profiles = bundled
        ? []
        : (platformApplicationAdapters(appPath, appText, session.parse)?.profiles ?? []);
    const targets: Array<{ target: string; profile?: string }> = bundled
        ? [{ target: 'native' }]
        : profiles.length > 1
          ? profiles.map((profile) => ({ target: targetForProfile(profile), profile }))
          : profiles.length === 1
            ? [{ target: targetForProfile(profiles[0]!) }]
            : [{ target: 'native' }];
    const failures: Array<{ profile?: string; error: CompileError }> = [];
    for (const { target, profile } of targets) {
        const request: PlatformProjectRequest = {
            file: appPath,
            text: appText,
            sourceId,
            target,
            defaultPlatform: bundled,
            resolveTarget: contractCheckTarget,
            typeErrors: 'strict',
            pure: options.pure,
            session,
            ...(options.entryText === undefined ? {} : { entryText: options.entryText }),
        };
        try {
            checkApplication(request);
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            failures.push(profile ? { profile, error } : { error });
        }
    }
    return failures;
}

function checkModuleThroughApplications(
    appPaths: readonly string[],
    requestedPath: string,
    session: Session,
): string[] {
    const codes = new Set<string>();
    for (const appPath of appPaths) {
        const appText = readFileSync(appPath, 'utf8');
        const bundled = usesDefaultPlatform(appText, true, session.parse);
        const failures = checkApplicationSource({ appPath, appText, bundled, session });
        for (const failure of failures) {
            const remapped = remapCompileError(failure.error);
            const filtered = filterCompileError(remapped, (diagnostic: Diagnostic) =>
                samePath(primarySourcePath(remapped, diagnostic), requestedPath),
            );
            if (!filtered) continue;
            for (const code of codesOf(filtered)) codes.add(code);
        }
    }
    return [...codes].sort();
}

function checkPlatformPackage(
    context: PlatformPackageContext,
    resolver: ReturnType<typeof createFileContextResolver>,
    session: Session,
    explicitApplicationPath?: string,
): string[] {
    const source = (name: string) => {
        const path = canonical(join(context.packageRoot, name));
        return { id: path, path, text: readFileSync(path, 'utf8') };
    };
    const contract = source('platform.lm');
    const config = source('platform.json');
    const loadPackage = packageLoader();
    const host = createFilesystemModuleHost();
    try {
        if (context.role === 'contract') {
            validatePlatformPackage({ contract, config, host, loadPackage, session });
            return [];
        }
        if (context.role === 'module') {
            analyzePlatformPackage({
                contract,
                config,
                module: context.module!,
                host,
                loadPackage,
                session,
                typeErrors: 'strict',
            });
            return [];
        }
        const entryPath = context.path;
        const entryText = readFileSync(entryPath, 'utf8');
        let appPath = explicitApplicationPath;
        if (appPath !== undefined) {
            const appText = readFileSync(appPath, 'utf8');
            if (!applicationSelectsPlatform(appPath, appText, context.packageRoot, session))
                return ['platform/no-application'];
        } else {
            const selecting = resolver.applicationsSelecting(context.packageRoot);
            if (!selecting.length) return ['platform/no-application'];
            appPath = selecting[0]!;
        }
        const appText = readFileSync(appPath, 'utf8');
        const bundled = usesDefaultPlatform(appText, true, session.parse);
        const failures = checkApplicationSource({
            appPath,
            appText,
            bundled,
            entryText,
            session,
        });
        const codes = new Set<string>();
        for (const failure of failures) {
            const remapped = remapCompileError(failure.error);
            const filtered = filterCompileError(remapped, (diagnostic: Diagnostic) =>
                samePath(primarySourcePath(remapped, diagnostic), entryPath),
            );
            if (!filtered) continue;
            for (const code of codesOf(filtered)) codes.add(code);
        }
        return [...codes].sort();
    } catch (error) {
        if (error instanceof CompileError) return codesOf(error);
        throw error;
    }
}

/** Check one example using the same context dispatch and strict source checking as `laminar check`. */
export function checkExampleFile(
    relative: string,
    options: {
        resolver: ReturnType<typeof createFileContextResolver>;
        session: Session;
        anchor?: string;
    },
): string[] {
    const file = canonical(join(examplesRoot, relative));
    const anchor =
        options.anchor === undefined ? undefined : canonical(join(examplesRoot, options.anchor));
    const { resolver, session } = options;
    const resolved = resolver.resolve(file, anchor);
    let requested = resolved;
    let explicitApplicationPath: string | undefined;
    if (anchor !== undefined && resolved.kind === 'application' && resolved.path !== file) {
        explicitApplicationPath = resolved.path;
        const base = resolver.resolve(file);
        if (base.kind === 'platform-package') requested = base;
    }
    if (requested.kind === 'platform-package')
        return checkPlatformPackage(requested, resolver, session, explicitApplicationPath);
    if (resolved.kind === 'application') {
        if (resolved.path !== file)
            return checkModuleThroughApplications([resolved.path], file, session);
        const text = readFileSync(file, 'utf8');
        const bundled = usesDefaultPlatform(text, true, session.parse);
        const failures = checkApplicationSource({ appPath: file, appText: text, bundled, session });
        return [...new Set(failures.flatMap((failure) => codesOf(failure.error)))].sort();
    }
    if (resolved.kind === 'module' && resolved.applications.length)
        return checkModuleThroughApplications(resolved.applications, file, session);
    const text = readFileSync(file, 'utf8');
    if (typeIdentifier.test(basename(file, '.lm'))) {
        try {
            checkSource(text, {
                typeErrors: 'strict',
                source: { id: file, path: file },
                host: createFilesystemModuleHost(),
                platform: defaultPlatformSelection(),
                session,
            });
            return [];
        } catch (error) {
            if (error instanceof CompileError) return codesOf(error);
            throw error;
        }
    }
    const failures = checkApplicationSource({
        appPath: file,
        appText: text,
        bundled: true,
        session,
    });
    return [...new Set(failures.flatMap((failure) => codesOf(failure.error)))].sort();
}

export function exampleFiles(): string[] {
    return [...new Glob('**/*.lm').scanSync({ cwd: examplesRoot, onlyFiles: true })]
        .map((path) => toModulePath(path))
        .sort();
}

function staleExpectations(files: readonly string[]): string[] {
    const present = new Set(files);
    const problems: string[] = [];
    const checkPath = (category: string, path: string) => {
        if (!present.has(path)) problems.push(`${category} names missing file ${path}`);
    };
    for (const path of pureExamples) checkPath('pure', path);
    for (const path of Object.keys(expectedErrorExamples)) checkPath('expected-error', path);
    for (const [path, anchor] of Object.entries(applicationAnchors)) {
        checkPath('anchor', path);
        checkPath(`anchor for ${path}`, anchor);
    }
    for (const path of pureExamples) {
        if (path in expectedErrorExamples)
            problems.push(`pure example ${path} also has an expected-error entry`);
        if (path in applicationAnchors) problems.push(`pure example ${path} also has an anchor`);
    }
    return problems;
}

export type ExamplesCheckReport = {
    outcomes: ExampleCheckOutcome[];
    problems: string[];
};

function checkExamplesRange(start: number, end: number): ExamplesCheckReport {
    const files = exampleFiles().slice(start, end);
    const pure = new Set<string>(pureExamples);
    const session = sessionOf(new ItemCache());
    const resolver = createFileContextResolver({
        filesystem,
        workspaceRoot: repoRoot,
        session,
    });
    const outcomes: ExampleCheckOutcome[] = [];
    const problems: string[] = [];
    for (const relative of files) {
        const expectedCodes = expectedErrorExamples[relative];
        const anchor = applicationAnchors[relative];
        if (pure.has(relative)) {
            const file = canonical(join(examplesRoot, relative));
            const text = readFileSync(file, 'utf8');
            const failures = checkApplicationSource({
                appPath: file,
                appText: text,
                bundled: true,
                pure: true,
                session,
            });
            const codes = [
                ...new Set(failures.flatMap((failure) => codesOf(failure.error))),
            ].sort();
            outcomes.push({ file: relative, ok: codes.length === 0, codes });
            if (codes.length)
                problems.push(`pure example ${relative} failed check --pure: ${codes.join(', ')}`);
            continue;
        }
        let codes: string[] = [];
        let thrown: string | undefined;
        try {
            codes = checkExampleFile(relative, { resolver, session, anchor });
        } catch (error) {
            thrown = error instanceof Error ? error.message : String(error);
        }
        const ok = thrown === undefined && codes.length === 0;
        outcomes.push({ file: relative, ok, codes, ...(thrown ? { error: thrown } : {}) });
        if (expectedCodes) {
            const actual = [...codes].sort();
            const wanted = [...expectedCodes].sort();
            if (thrown !== undefined)
                problems.push(`expected failure ${relative} threw: ${thrown}`);
            else if (!codes.length) problems.push(`expected failure ${relative} passed check`);
            else if (JSON.stringify(actual) !== JSON.stringify(wanted))
                problems.push(
                    `expected failure ${relative} reported ${actual.join(', ')}, expected ${wanted.join(', ')}`,
                );
        } else if (!ok) {
            problems.push(`unexpected failure ${relative}: ${thrown ?? codes.join(', ')}`);
        }
    }
    return { outcomes, problems };
}

function languageServerFiles(): string[] {
    const pure = new Set<string>(pureExamples);
    return exampleFiles().filter((file) => !pure.has(file) && !(file in expectedErrorExamples));
}

function checkLanguageServerRange(start: number, end: number): string[] {
    const files = languageServerFiles().slice(start, end);
    const session = sessionOf(new ItemCache());
    const state = createFileAnalysisState();
    const problems: string[] = [];
    for (const relative of files) {
        const file = canonical(join(examplesRoot, relative));
        const text = readFileSync(file, 'utf8');
        const anchor = applicationAnchors[relative];
        const config = {
            workspaceRoot: repoRoot,
            defaultPlatform: true,
            ...(anchor === undefined ? {} : { application: canonical(join(examplesRoot, anchor)) }),
        };
        try {
            const analysis = analyzeFileDocumentDiagnostics(
                documentSnapshot(pathToFileURL(file).href, 1, text),
                [],
                config,
                session,
                state,
            );
            const own = analysis.diagnostics.filter(
                (diagnostic) =>
                    !diagnostic.primary?.sourceId || samePath(diagnostic.primary.sourceId, file),
            );
            const codes = [...new Set(own.map((diagnostic) => diagnostic.code))].sort();
            if (codes.length)
                problems.push(`language server analysis ${relative}: ${codes.join(', ')}`);
        } catch (error) {
            problems.push(
                `language server analysis ${relative} threw: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }
    return problems;
}

async function runWorker(
    flag: '--worker' | '--lsp-worker',
    start: number,
    end: number,
): Promise<ExamplesCheckReport> {
    const child = Bun.spawn({
        cmd: [process.execPath, import.meta.path, flag, String(start), String(end)],
        cwd: repoRoot,
        stdout: 'pipe',
        stderr: 'pipe',
    });
    const stdout = new Response(child.stdout).text();
    const stderr = new Response(child.stderr).text();
    const status = await child.exited;
    const [output, error] = await Promise.all([stdout, stderr]);
    if (status !== 0)
        throw Error(`examples corpus worker failed (${status}): ${error.trim() || output.trim()}`);
    return JSON.parse(output) as ExamplesCheckReport;
}

function workerChunks(count: number): Array<[number, number]> {
    const workers = Math.min(4, Math.max(1, availableParallelism()), count);
    return Array.from({ length: workers }, (_, index) => [
        Math.floor((index * count) / workers),
        Math.floor(((index + 1) * count) / workers),
    ]);
}

async function runRanges(
    flag: '--worker' | '--lsp-worker',
    count: number,
): Promise<ExamplesCheckReport> {
    const parts = await Promise.all(
        workerChunks(count).map(([start, end]) => runWorker(flag, start, end)),
    );
    return {
        outcomes: parts.flatMap((part) => part.outcomes),
        problems: parts.flatMap((part) => part.problems),
    };
}

/** Resolve and check every example, reporting mismatches against the expectation table. */
export function checkExamplesSync(): ExamplesCheckReport {
    const files = exampleFiles();
    const report = checkExamplesRange(0, files.length);
    return {
        outcomes: report.outcomes,
        problems: [...staleExpectations(files), ...report.problems],
    };
}

/** The full corpus gate: CLI-equivalent strict check plus language-server analysis. */
export async function checkExamples(): Promise<ExamplesCheckReport> {
    const files = exampleFiles();
    const cli = await runRanges('--worker', files.length);
    const lsp = await runRanges('--lsp-worker', languageServerFiles().length);
    const outcomes = [...cli.outcomes].sort((left, right) => left.file.localeCompare(right.file));
    const problems = [...staleExpectations(files), ...cli.problems, ...lsp.problems];
    return { outcomes, problems };
}

if (import.meta.main) {
    const mode = process.argv[2];
    if (mode === '--worker' || mode === '--lsp-worker') {
        const start = Number(process.argv[3]);
        const end = Number(process.argv[4]);
        const report =
            mode === '--worker'
                ? checkExamplesRange(start, end)
                : { outcomes: [], problems: checkLanguageServerRange(start, end) };
        process.stdout.write(JSON.stringify(report));
        process.exit(0);
    }
    const report = await checkExamples();
    for (const problem of report.problems) console.error(problem);
    if (report.problems.length) {
        console.error(`${report.problems.length} corpus problem(s)`);
        process.exitCode = 1;
    } else {
        const passed = report.outcomes.filter((outcome) => outcome.ok).length;
        const expectedFailures = report.outcomes.length - passed;
        const lspChecked = languageServerFiles().length;
        console.log(
            `examples: ${report.outcomes.length} checked (${passed} pass, ${expectedFailures} expected failures), ${lspChecked} language-server analyses passed`,
        );
    }
}
