/**
 * The Node side of the CLI's `--hot-reload` and `--repl` (docs/plans/hot-reload.md, phase 3b).
 *
 * The hot loop itself lives in `./cli.ts` and is transport-neutral. This module supplies what a
 * process can: the document's directory mounted into the document checker's file tree at its real
 * path, the checker and prompt checker, a host for the platforms that have one, and the blocking
 * terminal. It is Node/Bun-only; nothing else in `src/hot` imports it.
 */
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompileError } from '../frontend.ts';
import type { ForeignOperation } from '../eval-typed.ts';
import { defaultPlatformId } from '../platform/manifest.ts';
import { createDocumentChecker, type CheckedDocument } from '../document-checker.ts';
import { playgroundRoot, registerPlaygroundFiles } from '../project-files.ts';
import {
    MemoryFiles,
    demoIoOperations,
    demoIoPlatformId,
} from '@/examples/platforms/demo-io/host/browser/host.ts';
import {
    textGameOperations,
    textGamePlatformId,
} from '@/examples/platforms/text-game/host/browser/host.ts';
import { createBrowserHostAdapter } from '../browser-host-adapter.ts';
import { createTsHotSession } from './ts-session.ts';
import { runHotCli, type HotCliHost, type HotReplLink } from './cli.ts';
import type { HotDocumentLoader, HotProgramInfo } from './session-core.ts';
import { readKeyOrUndefined, readLineOrUndefined } from './node-terminal.ts';
import { openTimedInput, parseSeedText, type TimedInput } from './timed-input.ts';

/**
 * A REPL served to another terminal. The CLI supplies it (`cli/repl`), since serving one listens
 * on a socket and nothing under `src` uses the network.
 */
export type ReplListener = HotReplLink & {
    /** The shell command that attaches to it. */
    readonly command: string;
    /** Resolve once a client is attached. Only this phase leaves the event loop running. */
    attached(): Promise<void>;
    /** Tell the client the program ended and stop listening. Idempotent. */
    close(): void;
};

export type HotCommandRequest = {
    /** The document path as the user gave it; re-read at every safe point. */
    file: string;
    /** Its initial text. */
    source: string;
    repl: boolean;
    /** Keep the prompt after the program ends. */
    stayOpen?: boolean;
    /** The engine that runs the program and its cells; the reference evaluator by default. */
    engine?: 'reference' | 'ts';
    /** Where the REPL goes when the program's platform uses this terminal. */
    openRepl?: () => Promise<ReplListener>;
    /** Re-read the file at safe points and hot-swap changes; implied by `repl`. Default true. */
    watch?: boolean;
    pure?: boolean;
};

/** The repository's `examples` directory, whose `platforms/` tree the virtual paths mirror. */
const examplesRoot = (() => {
    const path = fileURLToPath(new URL('../../examples/', import.meta.url));
    try {
        return realpathSync(path);
    } catch {
        return path;
    }
})();

/** Files larger than this are not worth mounting into the checker's virtual filesystem. */
const maxMountedFileBytes = 1024 * 1024;

/**
 * Every `.lm` and `.json` file under `root`, keyed by its `<virtualRoot>/<relative>` path. A
 * platform package's `platform.json` registers it, and an app's relative header resolves against
 * it exactly as it does in the web playground. Re-read on each load so edited imports are seen.
 */
function mountInventory(root: string, virtualRoot: string): Record<string, string> {
    const inventory: Record<string, string> = {};
    const visit = (directory: string, prefix: string): void => {
        let entries;
        try {
            entries = readdirSync(directory, { withFileTypes: true });
        } catch {
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
            const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
            const full = join(directory, entry.name);
            if (entry.isDirectory()) {
                visit(full, relativePath);
                continue;
            }
            if (!entry.isFile()) continue;
            if (!entry.name.endsWith('.lm') && !entry.name.endsWith('.json')) continue;
            try {
                if (statSync(full).size > maxMountedFileBytes) continue;
                inventory[`${virtualRoot}/${relativePath}`] = readFileSync(full, 'utf8');
            } catch {
                // A file that vanished mid-walk is simply not part of this mount.
            }
        }
    };
    visit(root, '');
    return inventory;
}

/** The document's authored diagnostics, rendered the way the web checker renders them. */
export function renderDiagnostics(
    source: string,
    checked: CheckedDocument,
): string {
    try {
        const sources = checked.sources;
        const error =
            typeof sources === 'string'
                ? CompileError.of(source, checked.diagnostics)
                : CompileError.inSources(sources, checked.diagnostics);
        return error.render();
    } catch {
        return checked.diagnostics.map((one) => one.message).join('\n');
    }
}

/**
 * Open a REPL for another terminal, say how to attach and wait until someone does. An interrupt
 * while waiting returns its exit status, after closing the listener.
 */
async function awaitRepl(
    platform: string,
    open: () => Promise<ReplListener>,
): Promise<{ link: ReplListener } | { status: number }> {
    const link = await open();
    const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
    const remove: (() => void)[] = [];
    // These handlers must not outlive the wait: the hot loop never yields to run them, and a
    // signal with a handler no longer stops the process.
    const interrupted = new Promise<{ status: number }>((resolve) => {
        for (const [signal, status] of Object.entries(signals)) {
            const handler = (): void => resolve({ status });
            process.once(signal, handler);
            remove.push(() => process.off(signal, handler));
        }
    });
    process.stderr.write(
        `${platform} uses this terminal, so the REPL needs its own. In a new terminal, run:\n\n` +
            `  ${link.command}\n\n` +
            'The program starts when the REPL attaches.\n',
    );
    try {
        const result = await Promise.race([link.attached().then(() => ({ link })), interrupted]);
        if ('status' in result) link.close();
        return result;
    } catch (error) {
        link.close();
        throw error;
    } finally {
        for (const one of remove) one();
    }
}

/** Where a document and the files beside it are in the checker's file tree. */
export type DocumentMount = {
    /** The document's path there. */
    path: string;
    /** Mount, or re-mount, the files so that edited imports are seen. */
    register(): void;
};

/**
 * Mount a document's directory, or the whole `examples` tree when it is in there so that
 * `./platforms/<name>` headers keep working. The tree has the files' real paths, so messages name
 * real files.
 */
export function mountDocument(documentFile: string): DocumentMount {
    const file = resolve(documentFile);
    const canonical = (() => {
        try {
            return realpathSync(file);
        } catch {
            return file;
        }
    })();
    const underExamples = relative(examplesRoot, canonical);
    const inExamples =
        !!underExamples && !underExamples.startsWith('..') && !isAbsolute(underExamples);
    const mountRoot = (inExamples ? examplesRoot : dirname(file)).replace(/[\\/]+$/, '');
    const relativePath = inExamples ? underExamples.split('\\').join('/') : basename(file);
    // The tree takes `/` paths only; a path with a drive letter is mounted under a virtual root.
    const virtualRoot = mountRoot.startsWith('/') ? mountRoot : playgroundRoot;
    return {
        path: `${virtualRoot}/${relativePath}`,
        register: () => registerPlaygroundFiles(mountInventory(mountRoot, virtualRoot)),
    };
}

/** The CLI has no view, so no platform has an entry call of its own. */
export const cliDocumentChecker = createDocumentChecker();

/**
 * Run one document with hot reload and, optionally, a terminal REPL. Returns the process status.
 */
export async function runHotCommand(request: HotCommandRequest): Promise<number> {
    const file = resolve(request.file);
    const mount = mountDocument(file);
    const { path } = mount;
    const engine = request.engine ?? 'reference';

    const files = new MemoryFiles();
    const seed = parseSeedText(process.env.LAMINAR_SEED);

    /** One map for the session's lifetime; its entries change only when the platform does. */
    const foreign = new Map<string, ForeignOperation>();
    /** The same operations for the TypeScript engine, by adapter symbol. */
    const hostOperations: Record<string, (...args: any[]) => unknown> = {};
    let foreignKey: string | undefined;

    /**
     * `local:text-game` frames replace the previous frame on the terminal. The game owns the
     * screen directly; no console pane or line output is involved (design decision 6).
     */
    const showFrame = (text: string): void => {
        // This is a synchronous write -- if it fails, it's a fatal error (exit 70).
        process.stdout.write(`\x1b[H\x1b[2J${text}`);
    };

    const selectForeign = (
        platform: string,
        checked: CheckedDocument,
    ): void => {
        const operations = checked.hosted?.operations;
        // The same host keeps its random stream across a swap; its file store lives in `files`.
        // A contract edit that adds or removes an operation does rebuild it, because the map is
        // keyed by canonical operation identity.
        const key = `${platform}\0${(operations ?? []).map((one) => one.id).join(',')}`;
        if (key === foreignKey) return;
        foreignKey = key;
        foreign.clear();
        for (const symbol of Object.keys(hostOperations)) delete hostOperations[symbol];
        if (!checked.hosted) return;
        const platformOperations =
            platform === demoIoPlatformId
                ? demoIoOperations((text) => void process.stdout.write(text), files, { seed })
                : platform === textGamePlatformId
                  ? textGameOperations(
                        showFrame,
                        (kind, payload) => ({ op: 'platform', kind, payload }),
                        { seed },
                    )
                  : undefined;
        if (!platformOperations) return;
        const adapter = createBrowserHostAdapter(platformOperations, {
            hosted: checked.hosted,
            program: checked.program,
        });
        for (const [id, operation] of adapter.foreign) foreign.set(id, operation);
        Object.assign(hostOperations, adapter.hostOperations);
    };

    /** The REPL's own terminal, once one is attached. */
    let link: ReplListener | undefined;
    /** Whether the document's platform uses stdio, from the latest check. */
    let usesStdio = false;

    const checkOptions = (documentPath: string) => ({
        typeErrors: 'defer' as const,
        path: documentPath,
        // A main-less document's expressions run as REPL cells, not as an implicit `main`.
        cells: true,
        onTypeErrors: (errors: CompileError): void => {
            const text = `${errors.render()}\n`;
            if (link) link.error(text);
            else process.stderr.write(text);
        },
        pure: request.pure,
    });

    const loadDocument: HotDocumentLoader = (source, documentPath) => {
        const at = documentPath ?? path;
        mount.register();
        let checked: CheckedDocument;
        try {
            checked = cliDocumentChecker.checkSource(source, checkOptions(at));
        } catch (error) {
            if (error instanceof CompileError) return { ok: false, message: error.render() };
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
        if (checked.diagnostics.length)
            return { ok: false, message: renderDiagnostics(source, checked) };

        const platform = checked.hosted?.platform ?? defaultPlatformId;
        if (
            platform !== defaultPlatformId &&
            platform !== demoIoPlatformId &&
            platform !== textGamePlatformId
        )
            return {
                ok: false,
                message: `hot reload needs a Node host for ${platform}; only ${defaultPlatformId}, ${demoIoPlatformId} and ${textGamePlatformId} are available in this landing`,
            };
        selectForeign(platform, checked);
        usesStdio = checked.hosted?.usesStdio ?? false;

        const entry =
            checked.cells.length > 0 ||
            (checked.program.units.some((unit) => !unit.definition) &&
                (checked.linkedEntry || checked.items.some((item) => item.name === 'main')));
        const info: HotProgramInfo = {
            program: checked.program,
            sources: checked.sources,
            platform,
            ...(checked.hosted
                ? {
                      hosted: {
                          platform,
                          operations: checked.hosted.operations,
                          hostOperations: checked.hosted.hostOperations,
                      },
                  }
                : {}),
            entry,
            ...(checked.cells.length
                ? { cells: checked.cells, checkSource: checked.checkSource }
                : {}),
        };
        return { ok: true, info };
    };

    // The first load says which platform this is, before anything runs; the session then takes
    // that same result.
    let first: ReturnType<HotDocumentLoader> | undefined = loadDocument(request.source, path);
    if (request.repl && first.ok && usesStdio) {
        const platform = first.info.platform ?? defaultPlatformId;
        if (!request.openRepl) throw new Error(`${platform} needs a REPL in another terminal`);
        const waited = await awaitRepl(platform, request.openRepl);
        if ('status' in waited) return waited.status;
        link = waited.link;
    }

    const host: HotCliHost = {
        loadDocument: (source, documentPath) => {
            const loaded = first ?? loadDocument(source, documentPath);
            first = undefined;
            return loaded;
        },
        makeCellChecker: (source, documentPath) =>
            // A cell's deferred type error is reported as that cell's outcome when it runs, so the
            // checker need not also print it, once for every check of every later cell.
            cliDocumentChecker.promptChecker(source, {
                ...checkOptions(documentPath ?? path),
                onTypeErrors: () => {},
            }),
        foreign,
        ...(engine === 'ts'
            ? {
                  createSession: (core) =>
                      createTsHotSession({
                          ...core,
                          hostOperations,
                          emitCache: cliDocumentChecker.session.emit,
                          optimizationMemo: cliDocumentChecker.session.optimization,
                      }),
              }
            : {}),
        readSource: () => readFileSync(file, 'utf8'),
        sourceVersion: () => statSync(file).mtimeMs,
    };

    // A text-game frame suspension needs timed terminal input. Open it only if a frame is
    // actually requested, so a plain hot run never places the terminal in raw mode.
    let timedInput: TimedInput | undefined;
    const frame = (milliseconds: number): string[] | undefined =>
        (timedInput ??= openTimedInput()).readEvents(milliseconds);

    try {
        return runHotCli({
            file,
            path,
            source: request.source,
            host,
            input: { line: readLineOrUndefined, key: readKeyOrUndefined, frame },
            output: {
                write: (text) => process.stdout.write(text),
                error: (text) => process.stderr.write(text),
            },
            ...(link ? { link } : {}),
            repl: request.repl,
            ...(request.stayOpen ? { stayOpen: true } : {}),
            hotReload: request.watch ?? true,
        });
    } finally {
        // Restore the terminal even if the loop exits through Ctrl-C or an error.
        timedInput?.close();
        link?.close();
    }
}
