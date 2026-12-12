#!/usr/bin/env bun
import {
    compileLinearProgram,
    compileWasmProgram,
    compileWasmSource,
} from '../src/compiler-core.ts';
import { usesDefaultPlatform } from '../src/default-platform.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { dirname, relative, resolve } from 'node:path';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
/**
 * Laminar compiler command.
 *
 *   laminar check <file> [--published]
 *   laminar emit  <file> [--target native|wasm32|wasm|go|ts|ts-browser|wasm-browser] [-o <path>]
 *                        [--export <name,...> --header <path>] [--concrete]
 *                        [--specialize-lenses <name,...|*>]
 *   laminar test  <file> [--target reference|native|go] [--filter <text>]
 *                        [--optimize] [--sanitize]
 *   laminar run   <file> [--target native|wasm32|wasm|go|reference|js|ts] [--optimize] [--sanitize]
 *                        [--ints default|exact] [--time]
 *   laminar emit  <file> --target linear|js|ts [-o <path>] [--runtime ./some/runtime.ts] [--ints default|exact]
 *
 * `emit` writes C (native, wasm32) or Go source without invoking a compiler. With
 * `--export`, it writes a C library exporting those definitions, and its header;
 * `--concrete` prints the verified concrete IR instead of target source.
 * `run` builds with the target's toolchain and executes; `--target reference` runs
 * the typed-IR evaluator instead. Program output and input pass through; the
 * entry's result is printed last, as a JSON line.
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
    readSync,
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
import {
    buildArtifact,
    emitArtifact,
    isPlatformApplication,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
} from '../src/platform-project.ts';

const usage = `usage: laminar check <file> [--published]
       laminar emit <file> [--target native|wasm32|wasm|go|ts|ts-browser|wasm-browser] [-o <path>] [--export <name,...> --header <path>] [--concrete]
       laminar emit <file> --target linear|js|ts [-o <path>] [--ints default|exact]
       laminar run <file> [--target native|wasm32|wasm|go|reference|js|ts] [--optimize] [--sanitize] [--time]
       laminar run <file> --target ts [--i ./some/runtime/dir] [--ints default|exact]
       laminar build <file> [--target native|wasm32|wasm|go|reference|js|ts-browser|wasm-browser] [--optimize] [--sanitize]
       laminar test <file> [--target reference|native|go] [--filter <text>] [--optimize] [--sanitize]
       explicit platform (an app header): [--target native|go] [--adapter <id>]
           [-o <artifact-directory>] (emit, build; absent or empty); run passes -- <args> through.
           check/test use the platform's checked contract; emit stages generated bindings, host
           snapshots and recipes without invoking a foreign tool; build/run assemble and cache.
       emit/build/run: [--specialize-lenses <definition,...|*>] (default: off)
       test: [--dependencies] (include reached modules once, dependency first)
       all: [--default-platform] (opt into laminar:default for files without an app header)
            [--source-root <directory>] (default: entry directory)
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
        typeErrors: undefined as TypeErrorMode | undefined,
        adapter: undefined as string | undefined,
        defaultPlatform: false,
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
        } else if (arg === '--default-platform') flags.defaultPlatform = true;
        else if (arg === '--source-root') {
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
        } else if (arg === '--optimize') flags.optimize = true;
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
                      ? ['ts-browser', 'wasm-browser']
                      : []),
                  ...(command === 'emit' ? ['linear', 'js'] : []),
              ];
    let target = flags.target ?? (command === 'test' ? 'reference' : 'native');
    if (target === 'c') target = 'native';
    if (!targets.includes(target))
        throw new CompileError(
            'usage',
            'usage',
            `Unknown target ${target}; expected ${targets.join(', ')}`,
        );
    if (flags.exports.length && (command !== 'emit' || !flags.header))
        throw new CompileError('usage', 'usage', `--export needs emit and --header\n${usage}`);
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
    return { command, file, ...flags, target };
}

/** One stdin line without its newline, read synchronously; end of input ends the line. */
function readLine(): string {
    const bytes: number[] = [],
        byte = Buffer.alloc(1);
    while (readSync(0, byte, 0, 1, null) === 1 && byte[0] !== 10) bytes.push(byte[0]!);
    return Buffer.from(bytes).toString('utf8');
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

async function main(argv: string[]): Promise<number> {
    let file = '<source>';
    try {
        const args = parseArgs(argv);
        file = args.file;
        const source = readFileSync(file, 'utf8');
        const canonical = realpathSync(file);
        const bundled = usesDefaultPlatform(source, args.defaultPlatform);
        const platformApp = bundled || isPlatformApplication(source);
        if (args.adapter && !platformApp)
            throw new CompileError(
                'usage',
                'usage',
                '--adapter needs an app header or --default-platform',
            );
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
        };
        /** Explicit platforms: the package selects the host, so no compatibility globals apply. */
        async function runPlatformCommand(): Promise<number> {
            if (args.published)
                throw new CompileError(
                    'usage',
                    'usage',
                    '--published is not supported for platform applications',
                );
            const supported = ['native', 'wasm32', 'go', 'ts', 'ts-browser', 'wasm-browser'];
            const target = args.command === 'test' && !bundled ? 'native' : args.target;
            if (!bundled && !supported.includes(target))
                throw new CompileError(
                    'usage',
                    'platform/unsupported-target',
                    `Explicit platforms support --target native, wasm32, go, ts, ts-browser or wasm-browser, not ${target}`,
                );
            const plainRequest: PlatformProjectRequest = {
                file,
                text: source,
                sourceId: canonical,
                target,
                adapterId: args.adapter,
                defaultPlatform: args.defaultPlatform,
                sourceRoot: args.sourceRoot,
                ints: args.ints,
                typeErrors,
                mode: args.mode,
                optimize: args.optimize,
                onTypeErrors,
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
                    dependencies: args.dependencies,
                    filter: args.filter,
                    ...nodeHost(),
                };
                const reports =
                    bundled && target !== 'reference'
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
            if (bundled && target === 'wasm') {
                if (args.exports.length || args.sanitize)
                    throw new CompileError(
                        'usage',
                        'usage',
                        '--target wasm takes no --export or --sanitize',
                    );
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
                    const result = runWasm(compiled.bytes);
                    process.stdout.write(result.output);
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
        if (args.target === 'ts-browser' || args.target === 'wasm-browser')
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
