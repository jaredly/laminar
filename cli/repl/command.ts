/**
 * `laminar repl [file] [--target reference|ts|wasm|native|go]`. With a file and an engine that
 * can attach to a running program this is `run --repl`; otherwise each cell runs from scratch, on
 * top of the file's declarations when there is one.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CompileError } from '../../src/frontend.ts';
import { runCellCli } from '../../src/hot/cell-cli.ts';
import {
    cliDocumentChecker,
    mountDocument,
    renderDiagnostics,
    runHotCommand,
} from '../../src/hot/cli-runner.ts';
import { readKeyOrUndefined, readLineOrUndefined } from '../../src/hot/node-terminal.ts';
import {
    attachesEngine,
    referenceEngine,
    replEngineIds,
    tsEngine,
    type ReplEngine,
    type ReplEngineId,
} from '../../src/repl-engines.ts';
import type { ReplChecker } from '../../src/repl.ts';
import { compiledEngine, timedWasmEngine } from './native-engines.ts';

export const replUsage = `usage: laminar repl [file] [--target reference|ts|wasm|native|go] [--pure]`;

/** Every engine as this process runs it. */
export const cliReplEngines: Record<ReplEngineId, () => ReplEngine> = {
    reference: () => referenceEngine,
    ts: () => tsEngine,
    wasm: () => timedWasmEngine(),
    native: () => compiledEngine('native'),
    go: () => compiledEngine('go'),
};

const usageError = (message: string): CompileError =>
    new CompileError('usage', 'usage', `${message}\n${replUsage}`);

export function parseReplArgs(argv: readonly string[]) {
    let file: string | undefined;
    let target = 'reference';
    let pure = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--target') target = argv[++i] ?? '';
        else if (arg === '--pure') pure = true;
        else if (arg.startsWith('-')) throw usageError(`Unknown option ${arg}`);
        else if (file === undefined) file = arg;
        else throw usageError(`repl takes one file, not also ${arg}`);
    }
    if (target === 'c') target = 'native';
    if (!(replEngineIds as string[]).includes(target))
        throw usageError(`Unknown target ${target}; expected ${replEngineIds.join(', ')}`);
    return { file, target: target as ReplEngineId, pure };
}

/** The checker of a session whose cells do not run against a live program. */
function cellChecker(file: string | undefined, pure: boolean): ReplChecker {
    const options = { typeErrors: 'defer' as const, pure, onTypeErrors: () => {} };
    // With no file, cells see the default platform, as a new document would.
    if (file === undefined) return cliDocumentChecker.promptChecker('', options);
    const mount = mountDocument(file);
    mount.register();
    const source = readFileSync(file, 'utf8');
    // Deferred type errors are reported here, once, and by the cells that reach them.
    const checked = cliDocumentChecker.checkSource(source, {
        ...options,
        onTypeErrors: (errors: CompileError) => console.error(errors.render()),
        path: mount.path,
        cells: true,
    });
    if (checked.diagnostics.length) throw new Error(renderDiagnostics(source, checked));
    return cliDocumentChecker.promptChecker(checked.checkSource, { ...options, path: mount.path });
}

export async function runReplCommand(argv: readonly string[]): Promise<number> {
    const { file, target, pure } = parseReplArgs(argv);
    if (file !== undefined && attachesEngine(target))
        return runHotCommand({
            file,
            source: readFileSync(resolve(file), 'utf8'),
            repl: true,
            stayOpen: true,
            engine: target,
            openRepl: async () => (await import('./socket.ts')).openReplSocket(),
            pure,
        });
    const engine = cliReplEngines[target]();
    const check = cellChecker(file, pure);
    if (file !== undefined)
        process.stdout.write(
            `${engine.label} cells see ${file}'s declarations; the program is not run.\n`,
        );
    return runCellCli({
        engine,
        check,
        input: { line: readLineOrUndefined, key: readKeyOrUndefined },
        output: {
            write: (text) => process.stdout.write(text),
            error: (text) => process.stderr.write(text),
        },
        optimizationMemo: cliDocumentChecker.session.optimization,
    });
}
