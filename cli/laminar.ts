#!/usr/bin/env bun
import {
    compileLinearProgram,
    compileWasmProgram,
    compileWasmSource,
} from '../src/compiler-core.ts';
import { defaultPlatformSelection, usesDefaultPlatform } from '../src/default-platform.ts';
import { blankExpressions, splitDocumentCells } from '../src/document-cells.ts';
import { parseSource } from '../src/parse.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { typeIdentifier } from '../src/module-path.ts';
/**
 * Laminar compiler command.
 *
 *   laminar check <file> [--published]
 *   laminar emit  <file> [--target native|wasm32|wasm|go|ts|ts-browser|wasm-browser|wasm-direct-browser] [-o <path>]
 *                        [--export <name,...> --header <path>] [--concrete]
 *                        [--specialize-lenses <name,...|*>]
 *   laminar test  <file> [--target reference|native|go] [--filter <text>]
 *                        [--optimize] [--sanitize]
 *   laminar run   <file> [--target native|wasm32|wasm|go|reference|js|ts] [--optimize] [--sanitize]
 *                        [--ints default|exact] [--time]
 *   laminar run   <file> --hot-reload | --repl [--target reference]
 *   laminar cache stats [--json] | clear [<store>...]
 *   laminar emit  <file> --target linear|js|ts [-o <path>] [--runtime ./some/runtime.ts] [--ints default|exact]
 *
 * `emit` writes C (native, wasm32) or Go source without invoking a compiler. With
 * `--export`, it writes a C library exporting those definitions, and its header;
 * `--concrete` prints the verified concrete IR instead of target source.
 * By default a headerless application uses laminar:default. It prints only what it
 * writes to Console. Use --platform examples/platforms/test-platform (or its deprecated
 * --no-default-platform alias) to compile it as a pure standalone program, whose run
 * command displays the result as a JSON line.
 * The value-passing backend has no target configuration: `emit --target linear`
 * prints its verified linear IR (and, if verification fails, prints the IR to
 * stderr), `emit --target js` its JavaScript, and `run --target js` runs that here.
 * `test` runs each `test` item and `rejects` block, and exits with 1 if any fails. Tests run
 * on the reference evaluator unless a compiled `--target` is given.
 * `--target ts` emits the generic TypeScript module (inlining the runtime) or runs it;
 * `--ints exact` selects 64-bit bigint integers there.
 * `check --published` checks each type module as a published library, whose exports must
 * state every part of their types.
 * `--type-errors defer`, the default of `run`, `build`, `emit` and `test`, reports type errors
 * on stderr and compiles anyway; reaching invalid code is then a fatal trap. In defer mode a
 * top-level expression and a platform `main` may throw beyond their declared rows; the error
 * escapes, is reported, and aborts the run, and no `try` catches it. `strict` refuses such a
 * program, as `check` always does.
 * `--runtime` skips prepending the runtime to the output source, instead importing from the provided path. Should be a directory containing a runtime.ts and a numeric.ts
 */
import {
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
    mkdtempSync,
    existsSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    CompileError,
    buildCompiled,
    checkSource,
    checkSourceWithItems,
    compileLibrary,
    compileLinear,
    compileSource,
    compileTs,
} from '../src/compiler.ts';
import type { TypeErrorMode } from '../src/frontend.ts';
import {
    detectTarget,
    detectTsBrowserTarget,
    detectTsTarget,
    detectWasmBrowserTarget,
    targetNames,
    type TargetName,
} from '../src/backend/host.ts';
import { BackendDiagnostic } from '../src/backend/target.ts';
import { modes, type Mode } from '../src/frontend/mode.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { readLine } from '../src/hot/node-terminal.ts';
import { nodeHost } from '../src/node-host.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { formatReports, runTests } from '../src/test-runner.ts';
import { runCompiledTests } from '../src/compiled-test-runner.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { emitJs, runJs } from '../src/backends/js/emit.ts';
import { lowerTs } from '../src/backends/ts/lower.ts';
import {
    mainRuntimeExportNames,
    numericRuntimeExportNames,
    runtimeExportNames,
} from '../src/backends/ts/runtimeExportNames.ts';
import { format as formatTypeScript } from 'oxfmt';
import { runCacheCommand } from '../src/cache-command.ts';
import { COMPILER_VERSION } from '../src/compiler-version.ts';
import { ItemCache } from '../src/item-cache.ts';
import { DirectoryItemBacking, itemStoreRoot } from '../src/item-store.ts';
import {
    buildArtifact,
    contractCheckTarget,
    emitArtifact,
    isPlatformApplication,
    localPlatformSelection,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
} from '../src/platform-project.ts';
import { compileBoundary } from '../src/boundary/index.ts';

const usage = `usage: laminar check <file> [--published]
       laminar emit <file> [--target native|wasm32|wasm|go|linear|js|ts|ts-browser|wasm-browser|wasm-direct-browser] [-o <path>]
       laminar run <file> [--target native|wasm32|wasm|go|reference|js|ts] [--optimize]
       laminar build <file> [--target native|wasm32|wasm|go|js|ts|ts-browser|wasm-browser|wasm-direct-browser] -o <path> [--optimize]
       laminar test <file> [--target reference|native|go] [--filter <text>] [--dependencies]
       laminar run <file> --hot-reload | --repl [--target reference]
       laminar cache stats [--json]   what the on-disk stores hold
       laminar cache clear [<store>...]   empty them (build: native C and Go builds; items: checked items)
       --no-cache: check without the on-disk item store ($LAMINAR_CACHE, default node_modules/.cache/laminar)
       --hot-reload re-checks and swaps top-level definitions in the running program;
       --repl also attaches a terminal REPL. Both are in-process reference runs, with the
       laminar:default, local:demo-io and local:text-game platform hosts. Compiled C, Go and
       Wasm targets, and direct Wasm, are not hot-reloadable in the CLI.
       applications: files without a header select laminar:default; an app header takes precedence.
           Use Console.print or Console.write with a String; main returns () and is not displayed.
           emit/build use -o <artifact-directory> for assembled targets; direct Wasm and JS use files.
           Assembled run passes -- <args> through. Select an assembled adapter with --adapter <id>.
       --platform <directory>: the platform compiler parameter for a headerless file
           (default: laminar:default). Compiler commands (check --published, emit --export,
           emit --concrete, emit --target ts --runtime <directory>) use its compiler authority;
           an explicit \`app\` header selects a platform application as usual.
       --no-default-platform: deprecated alias for --platform examples/platforms/test-platform.
           Standalone run displays its result as JSON. Standalone compiler switches include
           emit --concrete, emit --target ts --runtime <directory>, --specialize-lenses <names|*>,
           --sanitize and run --time (on supported targets). Direct Wasm applications also support
           emit --concrete and --specialize-lenses; bundled native/go tests support --optimize,
           and native tests support --sanitize.
       --default-platform: explicitly request the default fallback (already on for applications).
       emit --export <name,...> --header <path>: emit a C library instead of an application.
       --target ts: [--ints default|exact]
       all: [--source-root <directory>] (default: entry directory)
            [--error-format full|short] (default: full)
            [--mode pure|dual] (default: pure, or the file's \`// laminar: <mode>\` pragma)
       emit/build/run/test: [--type-errors strict|defer] (default: defer)
           defer: report type errors and compile anyway; invalid code traps if reached, and
             no \`try\` catches that. Success then does not mean that the program type checks.
             A top-level expression and a platform \`main\` may throw beyond their declared rows;
             the error escapes, is reported, and aborts the run; no \`try\` catches it.
             Syntax and import errors, usage errors, compiler bugs, unsupported backend
             features and exports without a valid signature still fail.
           strict: fail on any type error. \`check\` and \`rejects\` blocks are always strict.`;

function parseArgs(argv: string[]) {
    const [command, file, ...rest] = argv;
    const flags = {
        target: undefined as string | undefined,
        output: undefined as string | undefined,
        header: undefined as string | undefined,
        exports: [] as string[],
        concrete: false,
        optimize: false,
        sanitize: false,
        specializeLenses: [] as string[],
        mode: undefined as Mode | undefined,
        filter: undefined as string | undefined,
        sourceRoot: undefined as string | undefined,
        dependencies: false,
        ints: undefined as 'default' | 'exact' | undefined,
        runtime: undefined as string | undefined,
        time: undefined as true | undefined,
        published: false,
        noCache: false,
        typeErrors: undefined as TypeErrorMode | undefined,
        adapter: undefined as string | undefined,
        platform: undefined as string | undefined,
        defaultPlatform: undefined as boolean | undefined,
        hotReload: false,
        repl: false,
        programArgs: [] as string[],
    };
    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '--') {
            flags.programArgs = rest.slice(i + 1);
            break;
        }
        if (arg === '--adapter') {
            flags.adapter = rest[++i];
            if (!flags.adapter)
                throw new CompileError('usage', 'usage', `--adapter needs an adapter id\n${usage}`);
        } else if (arg === '--platform') {
            const path = rest[++i];
            if (!path || path.startsWith('--'))
                throw new CompileError('usage', 'usage', '--platform needs a platform directory');
            flags.platform = path;
        } else if (arg === '--default-platform' || arg === '--no-default-platform') {
            const enabled = arg === '--default-platform';
            if (flags.defaultPlatform !== undefined && flags.defaultPlatform !== enabled)
                throw new CompileError('usage', 'usage', 'Conflicting default platform flags');
            flags.defaultPlatform = enabled;
        } else if (arg === '--source-root') {
            const root = rest[++i];
            if (!root || root.startsWith('--'))
                throw new CompileError('usage', 'usage', '--source-root needs a directory');
            flags.sourceRoot = resolve(root);
        } else if (arg === '--dependencies') flags.dependencies = true;
        else if (arg === '--target') flags.target = rest[++i] ?? '';
        else if (arg === '-o') flags.output = rest[++i];
        else if (arg === '--filter') {
            flags.filter = rest[++i];
            if (flags.filter === undefined)
                throw new CompileError('usage', 'usage', `--filter needs a value\n${usage}`);
        } else if (arg === '--header') flags.header = rest[++i];
        else if (arg === '--concrete') flags.concrete = true;
        else if (arg === '--export')
            flags.exports.push(...(rest[++i] ?? '').split(',').filter(Boolean));
        else if (arg === '--mode') {
            const mode = rest[++i] ?? '';
            if (!(modes as readonly string[]).includes(mode))
                throw new CompileError(
                    'usage',
                    'usage',
                    `Unknown mode ${mode}; expected ${modes.join(', ')}`,
                );
            flags.mode = mode as Mode;
        } else if (arg === '--error-format') {
            const format = rest[++i] ?? '';
            if (format !== 'full' && format !== 'short')
                throw new CompileError(
                    'usage',
                    'usage',
                    `Unknown error format ${format}; expected full or short`,
                );
        } else if (arg === '--type-errors') {
            const typeErrors = rest[++i] ?? '';
            if (typeErrors !== 'strict' && typeErrors !== 'defer')
                throw new CompileError(
                    'usage',
                    'usage',
                    `Unknown type error mode ${typeErrors}; expected strict or defer`,
                );
            flags.typeErrors = typeErrors;
        } else if (arg === '--runtime') {
            const path = rest[++i] ?? '';
            flags.runtime = path;
        } else if (arg === '--published') {
            flags.published = true;
        } else if (arg === '--no-cache') {
            flags.noCache = true;
        } else if (arg === '--time') {
            flags.time = true;
        } else if (arg === '--ints') {
            const ints = rest[++i] ?? '';
            if (ints !== 'default' && ints !== 'exact')
                throw new CompileError(
                    'usage',
                    'usage',
                    `Unknown integer mode ${ints}; expected default or exact`,
                );
            flags.ints = ints;
        } else if (arg === '--hot-reload') flags.hotReload = true;
        else if (arg === '--repl') flags.repl = true;
        else if (arg === '--optimize') flags.optimize = true;
        else if (arg === '--sanitize') flags.sanitize = true;
        else if (arg === '--specialize-lenses') {
            const names = rest[++i];
            if (!names || names.startsWith('--') || names.split(',').some((n) => !n.trim()))
                throw new CompileError(
                    'usage',
                    'usage',
                    '--specialize-lenses requires definition names or *',
                );
            flags.specializeLenses.push(...names.split(',').map((n) => n.trim()));
        } else throw new CompileError('usage', 'usage', `Unknown option ${arg}\n${usage}`);
    }
    if (!command || !file || !['check', 'emit', 'build', 'run', 'test'].includes(command))
        throw new CompileError('usage', 'usage', usage);
    // `--repl` is hot reload plus a prompt; both run the reference evaluator in this process.
    if (flags.repl) flags.hotReload = true;
    if (flags.hotReload) {
        const hot = flags.repl ? '--repl' : '--hot-reload';
        if (command !== 'run')
            throw new CompileError('usage', 'usage', `${hot} needs run\n${usage}`);
        const rejected = [
            flags.optimize && '--optimize',
            flags.sanitize && '--sanitize',
            flags.time && '--time',
            flags.adapter !== undefined && '--adapter',
            flags.platform !== undefined && '--platform',
            flags.output !== undefined && '-o',
            flags.programArgs.length > 0 && 'program arguments after --',
            flags.sourceRoot !== undefined && '--source-root',
            flags.published && '--published',
            flags.dependencies && '--dependencies',
            flags.filter !== undefined && '--filter',
            flags.exports.length > 0 && '--export',
            flags.runtime !== undefined && '--runtime',
            flags.ints !== undefined && '--ints',
            flags.concrete && '--concrete',
        ].filter((one): one is string => typeof one === 'string');
        if (rejected.length)
            throw new CompileError(
                'usage',
                'usage',
                `${hot} takes no ${rejected.join(', ')}\n${usage}`,
            );
    }
    if (flags.typeErrors && command === 'check')
        throw new CompileError('usage', 'usage', `check is always strict\n${usage}`);
    if (flags.published && command !== 'check')
        throw new CompileError('usage', 'usage', `--published needs check\n${usage}`);
    if (flags.dependencies && command !== 'test')
        throw new CompileError('usage', 'usage', '--dependencies needs test');
    if (flags.filter !== undefined && command !== 'test')
        throw new CompileError('usage', 'usage', `--filter needs test\n${usage}`);
    const targets: string[] =
        command === 'test'
            ? ['reference', 'native', 'go']
            : [
                  ...targetNames,
                  'wasm',
                  ...(command === 'run' || command === 'emit' ? ['ts'] : []),
                  ...(command === 'run' ? ['reference', 'js'] : []),
                  ...(command === 'build' ? ['js', 'ts'] : []),
                  ...(command === 'check' ? ['ts'] : []),
                  // Browser products exist only for platform applications.
                  ...(command === 'emit' || command === 'build'
                      ? ['ts-browser', 'wasm-browser', 'wasm-direct-browser']
                      : []),
                  ...(command === 'emit' ? ['linear', 'js'] : []),
              ];
    let target = flags.target ?? (command === 'test' || flags.hotReload ? 'reference' : 'native');
    if (target === 'c') target = 'native';
    if (!targets.includes(target))
        throw new CompileError(
            'usage',
            'usage',
            `Unknown target ${target}; expected ${targets.join(', ')}`,
        );
    if (flags.hotReload && target !== 'reference')
        throw new CompileError(
            'usage',
            'usage',
            `hot reload runs in-process and supports only --target reference in this landing, not ${target}`,
        );
    if (flags.exports.length && (command !== 'emit' || !flags.header))
        throw new CompileError('usage', 'usage', `--export needs emit and --header\n${usage}`);
    if (flags.header && !flags.exports.length)
        throw new CompileError('usage', 'usage', '--header needs --export');
    if (flags.runtime !== undefined && (command !== 'emit' || target !== 'ts' || !flags.runtime))
        throw new CompileError('usage', 'usage', '--runtime <directory> needs emit --target ts');
    if (flags.concrete && command !== 'emit')
        throw new CompileError('usage', 'usage', '--concrete needs emit');
    if (flags.time && command !== 'run')
        throw new CompileError('usage', 'usage', '--time needs run');
    if (flags.programArgs.length && command !== 'run')
        throw new CompileError('usage', 'usage', 'Program arguments after -- need run');
    if (
        (target === 'linear' || target === 'js') &&
        (flags.concrete ||
            flags.exports.length ||
            flags.specializeLenses.length ||
            flags.optimize ||
            flags.sanitize)
    )
        throw new CompileError(
            'usage',
            'usage',
            `--target ${target} takes no --concrete, --export, --specialize-lenses, --optimize or --sanitize`,
        );
    // A platform application may optimize its TypeScript adapter like any other backend;
    // the standalone TypeScript module path still rejects the flag below.
    if (
        target === 'ts' &&
        (flags.concrete || flags.exports.length || flags.specializeLenses.length || flags.sanitize)
    )
        throw new CompileError(
            'usage',
            'usage',
            `--target ts takes no --concrete, --export, --specialize-lenses or --sanitize`,
        );
    if (flags.ints && target !== 'ts')
        throw new CompileError('usage', 'usage', `--ints needs --target ts\n${usage}`);
    if (flags.sanitize && (target !== 'native' || !['run', 'test', 'build'].includes(command)))
        throw new CompileError('usage', 'usage', '--sanitize needs a native run, build or test');
    return { command, file, ...flags, target };
}

/**
 * The item cache of one command: checked items are kept on disk between runs (the store is
 * `$LAMINAR_CACHE/items`), and an entry from another compiler is never found, since the compiler
 * version is in every key. `LAMINAR_CACHE_STATS=1` prints the hit and miss counts at exit.
 */
function itemCacheForCommand(): ItemCache {
    const cache = new ItemCache({
        version: COMPILER_VERSION,
        backing: new DirectoryItemBacking(itemStoreRoot()),
    });
    if (process.env.LAMINAR_CACHE_STATS)
        process.on('exit', () => {
            const { hits, misses, stores, rebased, evictions } = cache.stats;
            console.error(
                `item cache: ${hits} hits, ${misses} misses, ${stores} stores, ${rebased} rebased, ${evictions} evicted`,
            );
        });
    return cache;
}

/** A result as a JSON line. */
function printResult(result: unknown): void {
    // A large Int or U64 is a bigint, printed in full as compiled programs print it.
    const printed = JSON.stringify(result, (_, v) =>
        typeof v === 'bigint'
            ? (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(String(v))
            : v,
    );
    process.stdout.write(printed + '\n');
}

const tsRuntime = (host: string) => `
import { nodeHost } from ${JSON.stringify(host)};
// Report an exact Int the way the reference does: as a number when it fits exactly.
const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (Object.keys(record).length === 1 && typeof record.bigint === 'string') {
            const number = BigInt(record.bigint);
            return Number.isSafeInteger(Number(number)) ? Number(number) : record;
        }
        return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, canonical(item)]));
    }
    return value;
};
try {
    const result = main(nodeHost());
    process.stdout.write(JSON.stringify(canonical(resultProtocol(result))) + '\\n');
} catch (error) {
    if (error instanceof LaminarUncaught) {
        process.stderr.write('laminar uncaught error: ' + scalarDescribe(error.value) + '\\n');
        process.exitCode = 1;
    } else if (error instanceof LaminarTrap) {
        const at = error.source;
        process.stderr.write(
            at
                ? 'laminar trap [' + error.code + ']: ' + error.message + '\\n' +
                      at.file + ':' + at.span.start + '-' + at.span.end + '\\n'
                : 'trap ' + error.code + '\\n',
        );
        process.exitCode = 1;
    } else throw error;
}
`;

/** Run a generated module through its host and print the result protocol. */
function runTs(code: string, time = false): number {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-ts-run-'));
    const host = new URL('../src/backends/ts/hosts/node.ts', import.meta.url).href;
    writeFileSync(join(directory, 'program.ts'), code);
    writeFileSync(
        join(directory, 'runner.ts'),
        `import { main, resultProtocol, LaminarTrap, LaminarUncaught, scalarDescribe } from './program.ts';
${tsRuntime(host)}
`,
    );
    const start = Date.now();
    const result = spawnSync(process.execPath, [join(directory, 'runner.ts')], {
        stdio: 'inherit',
    });
    if (time) {
        console.log(`Time: ${Date.now() - start}ms`);
    }
    rmSync(directory, { recursive: true, force: true });
    return result.status ?? 1;
}

/** An error with its source, or on one line for tools that read `--error-format short`. */
function report(error: CompileError, file: string, argv: string[]): string {
    if (argv[argv.indexOf('--error-format') + 1] === 'short' && argv.includes('--error-format'))
        return error.format(file);
    return error.render(file, { color: !!process.stderr.isTTY && !process.env.NO_COLOR });
}

/**
 * The hot runner mounts the document's own directory, so a document whose imports reach outside
 * it (`../x`, an absolute path) keeps the filesystem-backed checked path.
 */
function mountableImports(source: string): boolean {
    return parseSource(source).items.every(
        (item) =>
            item.kind !== 'valid' ||
            item.value.type !== 'import' ||
            !/^(\.\.|\/)/.test(item.value.path),
    );
}

async function main(argv: string[]): Promise<number> {
    if (argv[0] === 'cache') return runCacheCommand(argv.slice(1));
    let file = '<source>';
    try {
        const args = parseArgs(argv);
        file = args.file;
        const source = readFileSync(file, 'utf8');
        const canonical = realpathSync(file);
        // Hot reload and the REPL run the reference evaluator in this process, with a terminal
        // host; they never build a platform artifact.
        if (args.repl || args.hotReload) {
            const { runHotCommand } = await import('../src/hot/cli-runner.ts');
            return runHotCommand({
                file,
                source,
                repl: args.repl,
                standalone: args.defaultPlatform === false,
                mode: args.mode,
            });
        }
        // Type modules are named by their file, not by a header. Published checks and C
        // library exports are also non-application commands, whatever the file is named.
        const standalone =
            args.published ||
            args.exports.length > 0 ||
            typeIdentifier.test(basename(canonical, '.lm'));
        const compilerPlatform =
            args.platform !== undefined
                ? args.platform === 'laminar:default'
                    ? defaultPlatformSelection(args.mode)
                    : localPlatformSelection(args.platform)
                : args.defaultPlatform === false
                  ? localPlatformSelection(
                        fileURLToPath(
                            new URL('../examples/platforms/test-platform', import.meta.url),
                        ),
                    )
                  : defaultPlatformSelection(args.mode);
        const bundled = usesDefaultPlatform(
            source,
            !standalone && args.platform === undefined && (args.defaultPlatform ?? true),
        );
        const platformApp = bundled || isPlatformApplication(source);
        if (args.adapter && !platformApp)
            throw new CompileError('usage', 'usage', '--adapter needs a platform application');
        // `check` is strict; the commands that execute or emit defer unless told otherwise.
        const typeErrors = args.command === 'check' ? 'strict' : (args.typeErrors ?? 'defer');
        /** Deferred errors stay errors to whoever reads them, though the command goes on. */
        const onTypeErrors = (errors: CompileError) => console.error(report(errors, file, argv));
        const programOptions = {
            typeErrors,
            onTypeErrors,
            mode: args.mode,
            source: { id: canonical, path: resolve(file) },
            host: createFilesystemModuleHost(),
            sourceRoot: args.sourceRoot,
            itemCache: args.noCache ? undefined : itemCacheForCommand(),
            platform: compilerPlatform,
        };
        async function runPlatformCommand(): Promise<number> {
            const target = args.command === 'test' && !bundled ? 'native' : args.target;
            const directWasm = bundled && target === 'wasm';
            const inProcess = bundled && ['reference', 'linear', 'js', 'wasm'].includes(target);
            const compiledTest = bundled && args.command === 'test' && target !== 'reference';
            const unsupported = [
                args.published && '--published',
                args.exports.length > 0 && '--export',
                args.runtime !== undefined && '--runtime',
                args.specializeLenses.length > 0 && !directWasm && '--specialize-lenses',
                args.sanitize && !compiledTest && '--sanitize',
                args.time && '--time',
            ].filter(Boolean);
            if (unsupported.length)
                throw new CompileError(
                    'usage',
                    'usage',
                    `${unsupported.join(', ')} not supported for this platform command` +
                        (isPlatformApplication(source)
                            ? ''
                            : '; use --no-default-platform (deprecated alias for --platform <directory>) for standalone compilation'),
                );
            if (args.adapter && inProcess)
                throw new CompileError('usage', 'usage', '--adapter needs an assembled target');
            if (inProcess && args.command === 'run' && (args.output || args.programArgs.length))
                throw new CompileError(
                    'usage',
                    'usage',
                    `--target ${target} run takes no -o or program arguments`,
                );
            if (
                args.optimize &&
                (target === 'reference' || (args.command === 'test' && !compiledTest))
            )
                throw new CompileError('usage', 'usage', '--optimize needs a compiled target');
            const supported = [
                'native',
                'wasm32',
                'go',
                'ts',
                'ts-browser',
                'wasm-browser',
                // Direct Wasm with an authored Node host (the wasm-direct-node profile).
                'wasm',
                // Direct Wasm as an embedded browser product (the wasm-direct-browser profile).
                'wasm-direct-browser',
            ];
            if (!bundled && !supported.includes(target))
                throw new CompileError(
                    'usage',
                    'platform/unsupported-target',
                    `Explicit platforms support --target native, wasm32, go, ts, ts-browser, wasm-browser, wasm or wasm-direct-browser, not ${target}`,
                );
            // A main-less document's expressions run as REPL cells, in order, each showing its
            // result: the reference run and the playground behave the same way. (The compiled
            // targets still fold the expressions into an implicit `main`.) Flags the hot runner
            // does not honour keep the program on the checked path.
            if (
                bundled &&
                target === 'reference' &&
                args.command === 'run' &&
                !args.sourceRoot &&
                !args.ints &&
                typeErrors === 'defer' &&
                !existsSync(join(dirname(canonical), 'laminar.lock.json')) &&
                mountableImports(source) &&
                splitDocumentCells(source)
            ) {
                const { runHotCommand } = await import('../src/hot/cli-runner.ts');
                return runHotCommand({
                    file,
                    source,
                    repl: false,
                    watch: false,
                    standalone: false,
                    mode: args.mode,
                });
            }
            const plainRequest: PlatformProjectRequest = {
                file,
                // Test mode ignores top-level expressions entirely: blanks keep offsets, so the
                // project check never type-checks or runs them.
                text: args.command === 'test' ? blankExpressions(source) : source,
                sourceId: canonical,
                target,
                adapterId: args.adapter,
                defaultPlatform: bundled,
                // Plain source checking previously needed no installed target toolchain.
                resolveTarget: args.command === 'check' ? contractCheckTarget : undefined,
                sourceRoot: args.sourceRoot,
                ints: args.ints,
                typeErrors,
                mode: args.mode,
                optimize: args.optimize,
                onTypeErrors,
                itemCache: programOptions.itemCache,
            };
            // A lockfile beside the application mounts the locked packages (cli/distribution):
            // the installed tree is re-verified against the lock before anything is checked.
            const locked = existsSync(join(dirname(canonical), 'laminar.lock.json'))
                ? await import('./distribution/index.ts')
                : undefined;
            const resolution = locked?.loadResolution(dirname(canonical));
            const request = resolution
                ? locked!.lockedRequest(resolution, plainRequest)
                : plainRequest;
            const prepare = (r: PlatformProjectRequest) => {
                try {
                    const prepared = prepareProject(r);
                    return resolution ? locked!.withDistribution(prepared, resolution) : prepared;
                } catch (error) {
                    throw resolution && error instanceof CompileError
                        ? locked!.explainDiagnostics(error, resolution)
                        : error;
                }
            };
            const project = prepare(request);
            if (args.command === 'test') {
                const options = {
                    ...project.moduleOptions,
                    platformSelection: project.selection,
                    source: { id: project.root.id, path: project.root.path },
                    linkStart: project.linkStart,
                    dependencies: args.dependencies,
                    filter: args.filter,
                    ...nodeHost(),
                };
                const reports = compiledTest
                    ? runCompiledTests(project.root.text, {
                          ...options,
                          target: project.spec.target,
                          optimize: args.optimize,
                          sanitize: args.sanitize,
                      })
                    : runTests(project.root.text, options);
                process.stdout.write(formatReports(reports, file));
                return reports.some((r) => r.failure) ? 1 : 0;
            }
            if (args.command === 'check') {
                console.log(`${file}: ok`);
                return 0;
            }
            if (args.command === 'emit' && args.concrete && !directWasm) {
                const validated = project.validate();
                if (!validated.ok)
                    throw new CompileError(
                        'build',
                        'boundary',
                        validated.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
                    );
                const concrete = compileBoundary(validated.value, {
                    optimization: { optimize: args.optimize },
                }).concrete;
                const text = printConcreteProgram(concrete) + '\n';
                if (args.output) writeFileSync(args.output, text);
                else process.stdout.write(text);
                return 0;
            }
            if (bundled && target === 'reference')
                return Number(executeTypedProgram(project.program, nodeHost()));
            if (bundled && (target === 'js' || target === 'linear')) {
                const program = compileLinearProgram(
                    project.program,
                    project.checked.graph.sources,
                    {
                        mode: project.checked.graph.policy.mode,
                        onInvalid: (invalid) => console.error(printLinearProgram(invalid)),
                    },
                );
                if (args.command === 'run')
                    return Number(runJs(program, { stdout: (text) => process.stdout.write(text) }));
                const text =
                    target === 'linear' ? printLinearProgram(program) + '\n' : emitJs(program);
                if (args.output) writeFileSync(args.output, text);
                else process.stdout.write(text);
                return 0;
            }
            if (directWasm) {
                const compiled = compileWasmProgram(
                    project.program,
                    project.checked.graph.sources,
                    {
                        exitCode: true,
                        optimization: { optimize: args.optimize },
                        specializeLenses: args.specializeLenses.map(
                            (name) => project.checked.rootScope.values.get(name) ?? name,
                        ),
                    },
                );
                if (args.command === 'run') {
                    const result = runWasm(compiled.bytes, {
                        stdout: (fragment) => process.stdout.write(fragment),
                    });
                    return result.status ?? 70;
                }
                if (args.command === 'emit' && args.concrete) {
                    const text = printConcreteProgram(compiled.concrete) + '\n';
                    if (args.output) writeFileSync(args.output, text);
                    else process.stdout.write(text);
                } else {
                    if (!args.output)
                        throw new CompileError(
                            'usage',
                            'usage',
                            'Binary Wasm output needs -o <module.wasm>',
                        );
                    writeFileSync(args.output, compiled.bytes);
                }
                return 0;
            }
            if (args.command === 'run') {
                const result = runProject(project, {
                    optimize: args.optimize,
                    destination: args.output,
                    args: args.programArgs,
                    // A terminal application (the text-game platform) must animate while it runs.
                    // spawnSync otherwise captures output until the child exits and closes stdin.
                    inheritStdio: process.stdin.isTTY === true,
                });
                process.stdout.write(result.stdout);
                process.stderr.write(result.stderr);
                return result.status;
            }
            if (!args.output)
                throw new CompileError(
                    'usage',
                    'usage',
                    `${args.command} of a platform application needs -o <artifact-directory>`,
                );
            const options = { destination: args.output, optimize: args.optimize };
            const artifact =
                args.command === 'emit'
                    ? emitArtifact(project, options)
                    : buildArtifact(project, options);
            console.log(
                `${artifact.root} (${artifact.description.state}, cache ${artifact.cacheStatus ?? 'disabled'})`,
            );
            return 0;
        }
        if (platformApp) return await runPlatformCommand();
        if (
            args.target === 'ts-browser' ||
            args.target === 'wasm-browser' ||
            args.target === 'wasm-direct-browser'
        )
            throw new CompileError(
                'usage',
                'usage',
                `--target ${args.target} needs a platform application`,
            );
        if (args.command === 'check') {
            checkSource(source, { ...programOptions, published: args.published });
            console.log(`${file}: ok`);
            return 0;
        }
        if (args.command === 'test') {
            const { seed, writeFileSync } = nodeHost();
            const options = {
                ...programOptions,
                dependencies: args.dependencies,
                filter: args.filter,
                seed,
                writeFileSync,
            };
            const reports =
                args.target === 'reference'
                    ? runTests(source, options)
                    : runCompiledTests(source, {
                          ...options,
                          target: detectTarget(args.target as TargetName),
                          optimize: args.optimize,
                          sanitize: args.sanitize,
                      });
            process.stdout.write(formatReports(reports, file));
            return reports.some((r) => r.failure) ? 1 : 0;
        }
        if (args.command === 'run' && args.target === 'reference') {
            const program = checkSource(source, programOptions);
            const result = executeTypedProgram(program, {
                ...nodeHost(),
                stdin: readLine,
            });
            // A platformless program is a script: its final expression is the result, printed
            // by the reference host as a JSON line. A definition-only file prints nothing.
            if (program.units.some((unit) => !unit.definition)) printResult(result);
            return 0;
        }
        if (args.target === 'wasm') {
            if (args.exports.length || args.sanitize)
                throw new CompileError(
                    'usage',
                    'usage',
                    '--target wasm takes no --export or --sanitize',
                );
            const compiled = compileWasmSource(source, {
                ...programOptions,
                specializeLenses: args.specializeLenses,
            });
            if (args.command === 'emit' && args.concrete) {
                const text = printConcreteProgram(compiled.concrete) + '\n';
                if (args.output) writeFileSync(args.output, text);
                else process.stdout.write(text);
            } else if (args.command === 'emit' || args.command === 'build') {
                if (!args.output)
                    throw new CompileError(
                        'usage',
                        'usage',
                        'Binary Wasm output needs -o <module.wasm>',
                    );
                writeFileSync(args.output, compiled.bytes);
            } else {
                const start = Date.now();
                process.stdout.write(
                    runWasm(compiled.bytes, {
                        seed:
                            process.env.LAMINAR_SEED === undefined
                                ? undefined
                                : Number(process.env.LAMINAR_SEED),
                    }).text.replaceAll('\x1e', ''),
                );
                if (args.time) console.log(`Time: ${Date.now() - start}ms`);
            }
            return 0;
        }
        // The typed-IR TypeScript backend has no target configuration or concrete IR.
        if (args.target === 'ts') {
            if (args.optimize)
                throw new CompileError(
                    'usage',
                    'usage',
                    '--target ts takes no --optimize unless the file selects a platform',
                );
            const program = checkSourceWithItems(source, {
                ...programOptions,
                ints: args.ints,
                trapFile: resolve(file),
            }).program;
            if (args.runtime && args.command === 'emit') {
                const names = mainRuntimeExportNames();
                const nums = numericRuntimeExportNames();
                const lowered = lowerTs(program, {
                    runtimeExports: names.union(nums),
                    ints: args.ints,
                });
                const code =
                    `import {${[...names].join(', ')}} from '${join(args.runtime, 'runtime.ts')}';\n` +
                    `import {${[...nums].join(', ')}} from '${join(args.runtime, 'numeric.ts')}';\n\n` +
                    (await refmtTS(lowered.code));
                if (args.output) writeFileSync(args.output, code);
                else process.stdout.write(code);
                return 0;
            }
            const compiled = compileTs(program, {
                ints: args.ints,
            });
            if (args.command === 'emit') {
                const code = await refmtTS(compiled.code);
                if (args.output) writeFileSync(args.output, code);
                else process.stdout.write(code);
                return 0;
            }
            if (args.command === 'build') {
                const host = new URL('../src/backends/ts/hosts/node.ts', import.meta.url).pathname;
                if (!args.output)
                    throw new CompileError(
                        'build',
                        'build',
                        `Must provide output when building ts so imports can be resolved.`,
                    );
                writeFileSync(
                    args.output,
                    `${compiled.code}\n\n${tsRuntime('./' + relative(dirname(args.output), host))}`,
                );
                return 0;
            }
            return runTs(compiled.code, args.time);
        }
        // The value-passing backend branches off here too: it has no ABI or layout.
        if (args.target === 'linear' || (args.command !== 'test' && args.target === 'js')) {
            const program = compileLinear(source, {
                ...programOptions,
                onInvalid: (invalid) => console.error(printLinearProgram(invalid)),
            });
            if (args.command === 'run') {
                printResult(
                    runJs(program, {
                        stdout: (text) => process.stdout.write(text),
                        writeFile(fname, text) {
                            writeFileSync(fname, text);
                        },
                    }),
                );
                return 0;
            }
            const text =
                args.target === 'linear' ? printLinearProgram(program) + '\n' : emitJs(program);
            if (args.output) writeFileSync(args.output, text);
            else process.stdout.write(text);
            return 0;
        }
        const target = detectTarget(args.target as TargetName);
        if (args.exports.length) {
            const library = compileLibrary(source, {
                target,
                exports: args.exports.map((name) => ({ name })),
                specializeLenses: args.specializeLenses,
                ...programOptions,
            });
            writeFileSync(args.header!, library.header);
            if (args.output) writeFileSync(args.output, library.code);
            else process.stdout.write(library.code);
            return 0;
        }
        const compiled = compileSource(source, {
            target,
            specializeLenses: args.specializeLenses,
            ...programOptions,
        });
        if (args.command === 'emit') {
            const text = args.concrete
                ? printConcreteProgram(compiled.concrete) + '\n'
                : compiled.code;
            if (args.output) writeFileSync(args.output, text);
            else process.stdout.write(text);
            return 0;
        }
        const built = buildCompiled(compiled, target, args);
        if (args.command === 'build') {
            console.log(built.command, built.args);
            return 0;
        }
        return await new Promise<number>((resolve) => {
            const start = Date.now();
            const child = spawn(built.command, built.args, {
                stdio: ['inherit', 'pipe', 'inherit'],
            });
            // The record separator only delimits results for test runners.
            child.stdout.on('data', (chunk: Buffer) =>
                process.stdout.write(chunk.filter((byte) => byte !== 0x1e)),
            );
            child.on('close', (code, signal) => {
                rmSync(built.directory, { recursive: true, force: true });
                if (args.time) {
                    console.log(`Time: ${Date.now() - start}ms`);
                }
                resolve(code ?? (signal ? 1 : 0));
            });
        });
    } catch (error) {
        if (error instanceof CompileError && error.stage === 'usage' && !error.sources)
            console.error(error.message);
        else if (error instanceof CompileError) console.error(report(error, file, argv));
        else if (error instanceof BackendDiagnostic && error.source)
            // A reached trap in process reads as it does from a compiled program.
            console.error(
                `laminar trap [${error.code}]: ${error.message}\n${error.source.file}:${error.source.span.start}-${error.source.span.end}`,
            );
        else if (error instanceof BackendDiagnostic)
            console.error(`${file}: error [${error.code}]: ${error.message}`);
        else if (error instanceof Error && error.name === 'DistributionError')
            console.error(
                `${file}: error [${(error as Error & { code: string }).code}]: ${error.message}`,
            );
        else console.error(`${file}: ${(error as Error).message}`);
        return 1;
    }
}

const refmtTS = async (code: string) => {
    const formatted = await formatTypeScript('program.ts', code, {
        tabWidth: 4,
        singleQuote: true,
    });
    if (formatted.errors.length)
        throw new Error(formatted.errors.map((error) => error.message).join('\n'));
    return formatted.code;
};

process.exit(await main(process.argv.slice(2)));
