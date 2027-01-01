#!/usr/bin/env bun
import {
    compileLeanSource,
    compileLinearProgram,
    compileWasmProgram,
    compileWasmSource,
} from '../src/compiler-core.ts';
import { defaultPlatformSelection, usesDefaultPlatform } from '../src/default-platform.ts';
import { blankExpressions, splitDocumentCells } from '../src/document-cells.ts';
import { describeError } from '../src/describe-error.ts';
import { parseSource } from '../src/parse.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { basename, dirname, relative, resolve } from 'node:path';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { typeIdentifier, toModulePath } from '../src/module-path.ts';
/**
 * Laminar compiler command.
 *
 *   laminar lsp [--stdio]
 *   laminar dev   <file> [--port <n>] [--page <file.html>] [--no-cache]
 *   laminar check <file> [--published] [--application <file>]
 *   laminar emit  <file> [--target native|android|wasm|go|ts|ts-browser|wasm-direct-browser] [-o <path>]
 *                        [--export <name,...> --header <path>] [--concrete]
 *                        [--specialize-lenses <name,...|*>]
 *   laminar test  <file> [--target reference|native|go] [--filter <text>]
 *                        [--optimize] [--sanitize]
 *   laminar run   <file> [--target native|android|wasm|go|reference|js|ts] [--optimize] [--sanitize]
 *                        [--ints default|exact] [--time] [--serial <serial> for android]
 *   laminar run   <file> --hot-reload [--target reference|ts|native|go] | --repl
 *   laminar repl  [file] [--target reference|ts|wasm|native|go]
 *   laminar attach <socket>
 *   printf 'xyz' | laminar run <file> --target ts   (piped stdin reaches the application)
 *   laminar cache stats [--json] | clear [<store>...]
 *   laminar emit  <file> --target linear|js|ts [-o <path>] [--runtime ./some/runtime.ts] [--ints default|exact]
 *   laminar emit  <file> --target lean --definition <name> [-o <path>]
 *
 * `emit` writes C (native) or Go source without invoking a compiler. With
 * `--target android`, `emit` writes the `c-android` C/recipe artifact, `build` compiles with NDK
 * clang and packages a debug APK (or a signed release AAB when `android.json` sets
 * `"artifact": "aab"`), and `run` builds, installs with adb, and launches MainActivity; see the
 * usage text for the Android toolchain and `--serial` options.
 * With
 * `--export`, it writes a C library exporting those definitions, and its header;
 * `--concrete` prints the verified concrete IR instead of target source.
 * By default a headerless application uses laminar:default: its top-level expressions run
 * as REPL cells, and it prints only what it writes to Console. Use --platform <directory>
 * to check or compile a headerless file against another platform, such as the bundled
 * examples/platforms/test-platform for compiler tests.
 * The value-passing backend has no target configuration: `emit --target linear`
 * prints its verified linear IR (and, if verification fails, prints the IR to
 * stderr), `emit --target js` its JavaScript, and `run --target js` runs that here.
 * `test` runs each `test` item and `rejects` block, and exits with 1 if any fails. Tests run
 * on the reference evaluator unless a compiled `--target` is given.
 * `--target ts` emits the generic TypeScript module (inlining the runtime) or runs it;
 * `--ints exact` selects 64-bit bigint integers there.
 * `laminar run` forwards piped stdin to a platform application (for example
 * `printf 'xyz' | laminar run app.lm --target ts`); a terminal run inherits the terminal instead.
 * `check --published` checks each type module as a published library, whose exports must
 * state every part of their types.
 * `check` discovers the project context that owns a file: an application root, an enclosing
 * platform package (contract, module or entry fragment), or the applications that load a free
 * module, falling back to standalone checking. It is source-only and does not read or require
 * adapter host files; build, emit, run and compiled test validate assembly.
 * `check --application <file>` checks a file in the context of the named application root, to
 * pin an ambiguous shared library or to choose the application for an entry fragment.
 * `--type-errors defer`, the default of `run`, `build`, `emit` and `test`, reports type errors
 * on stderr and compiles anyway; reaching invalid code is then a fatal trap. In defer mode a
 * top-level expression and a platform `main` may throw beyond their declared rows; the error
 * escapes, is reported, and aborts the run, and no `try` catches it. `strict` refuses such a
 * program, as `check` always does.
 * `--runtime` skips prepending the runtime to the output source, instead importing from the provided path. Should be a directory containing a runtime.ts and a numeric.ts
 * (runtime.ts imports the shared `src/runtime/errors.ts` by its in-repo relative path, so a copied runtime needs that import repointed).
 */
import {
    readFileSync,
    readdirSync,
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
import { detectTarget, targetNames, type TargetName } from '../src/backend/host.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { readLine } from '../src/hot/node-terminal.ts';
import { nodeHost } from '../src/node-host.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { formatReports, runTests, runTestsSplit } from '../src/test-runner.ts';
import { runCompiledTests, runCompiledTestsSplit } from '../src/compiled-test-runner.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { emitJs, runJs } from '../src/backends/js/emit.ts';
import { lowerTs } from '../src/backends/ts/lower.ts';
import { writeSupportFiles } from '../src/backends/ts/build.ts';
import {
    mainRuntimeExportNames,
    numericRuntimeExportNames,
} from '../src/backends/ts/runtimeExportNames.ts';
import { format as formatTypeScript } from 'oxfmt';
import { runCacheCommand } from '../src/cache-command.ts';
import { endedBySignalMessage } from '../src/resource-limits.ts';
import { COMPILER_VERSION } from '../src/compiler-version.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { DirectoryItemBacking, itemStoreRoot } from '../src/cache/item-store.ts';
import {
    buildArtifact,
    contractCheckTarget,
    emitArtifact,
    isPlatformApplication,
    localPlatformSelection,
    packageLoader,
    platformApplicationAdapters,
    profileForTarget,
    targetForProfile,
    validateProject,
    runProject,
    type PlatformProjectRequest,
} from '../src/platform-project.ts';
import { compileConcreteBoundary } from '../src/boundary-targets.ts';
import {
    createFileContextResolver,
    type FileContext,
    type FileContextFilesystem,
    type PlatformPackageContext,
} from '../src/file-context.ts';
import { analyzePlatformPackage, validatePlatformPackage } from '../src/platform/check-package.ts';
import { remapCompileError, filterCompileError, primarySourcePath } from '../src/source-origin.ts';
import { SourceRegistry, type SourceUnit } from '../src/sources.ts';
import type { Diagnostic } from '../src/diagnostics.ts';

const usage = `usage: laminar check <file> [--published] [--application <file>]
       laminar emit <file> [--target native|android|wasm|go|linear|js|ts|ts-browser|wasm-direct-browser] [-o <path>]
       laminar emit <file> --target lean --definition <name> [-o <path>]
       laminar run <file> [--target native|android|wasm|go|reference|js|ts] [--optimize]
       laminar build <file> [--target native|android|wasm|go|js|ts|ts-browser|wasm-direct-browser] -o <path> [--optimize]
       laminar run <file> --target android [--serial <serial>]
       laminar test <file> [--target reference|native|go] [--filter <text>] [--dependencies]
       laminar deps <file> [--target go]   fetch and vendor a Go platform's third-party modules (uses the network)
       laminar run <file> --hot-reload [--target reference|ts|native|go] [--optimize]
       laminar run <file> --repl [--target reference|ts]
       laminar repl [file] [--target reference|ts|wasm|native|go]
                                      a prompt; with no file, or with wasm, native or go, each
                                      cell runs from scratch and no program runs
       laminar attach <socket>        attach a REPL to a waiting or running --repl program
       laminar lsp [--stdio]          start the editor language server
       laminar dev <file> [--port <n>] [--page <file.html>] [--no-cache]
                                      serve a ts-browser application on 127.0.0.1; each edit swaps or reloads the page
       laminar cache stats [--json]   what the on-disk stores hold
       laminar cache clear [<store>...]   empty them (build: native C and Go builds; items: checked items)
       --no-cache: check without the on-disk item store ($LAMINAR_CACHE, default node_modules/.cache/laminar)
       --hot-reload re-checks and swaps top-level definitions in the running program;
       --repl also attaches a terminal REPL; a platform that uses the terminal itself prints an
       \`laminar attach\` command to run in another one, and starts once it attaches. Both are
       in-process reference runs by default, or compiled TypeScript with --target ts, with the
       laminar:default, local:demo-io and local:text-game platform hosts. With --target native or
       go, --hot-reload runs the compiled program with any platform, on Linux and macOS (go needs
       a C compiler too); --repl needs reference or ts. Other targets are not hot-reloadable in
       the CLI.
       applications: files without a header select laminar:default; an app header takes precedence.
           For an explicit platform, --target may be left out when the platform declares one
           adapter: that adapter is used. A multi-adapter platform checks every declared profile
           for check, defaults test to the in-process reference evaluator, and requires --target
           for run, build and emit. Explicit-platform test blocks run on the reference evaluator
           with the selected adapter's contract and modules; hosted operations there need a host
           implementation (fakes), not a compiled test binary.
           Use Console.print or Console.write with a String; main returns () and is not displayed.
           emit/build use -o <artifact-directory> for assembled targets; direct Wasm and JS use files.
           Assembled run passes -- <args> through.
       --target android (c-android, platform applications only):
           emit writes the generated C/recipe artifact; build -o <dir> compiles with NDK clang and
           packages a debug APK (<app>.apk, kind android-apk) by default, or a signed release AAB
           (<app>.aab, kind android-aab) when the app's android.json sets "artifact": "aab".
           Optional android.json beside the app (or <app-name>.android.json for an app sharing a
           directory) supplies applicationId, label, version, SDK bounds, ABI list, orientation,
           icon and output format; development defaults derive from the app filename, and release
           AABs require an explicit applicationId. Release signing uses ANDROID_KEYSTORE,
           ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD (or Gradle
           properties); debug APKs use Gradle's debug keystore.
           Needs Android SDK (ANDROID_SDK_ROOT/ANDROID_HOME), NDK r27c+ (ANDROID_NDK_HOME/
           ANDROID_NDK_ROOT or ANDROID_NDK_CLANG), Gradle 8.11.1 (ANDROID_GRADLE or PATH), Java 17,
           adb and a prepared SDL2 root (run \`bun run android:prepare-sdl2\` once;
           ANDROID_SDL2_ROOT or $LAMINAR_CACHE/android-sdl2).
           run builds a temporary debug APK, runs \`adb install -r\` and starts MainActivity; pass
           --serial <serial> when several devices are attached. run does not accept AAB projects.
           run forwards piped stdin to a platform application:
             printf 'xyz' | laminar run app.lm --target ts
           A TTY run inherits the terminal instead.
       check discovers the project context that owns a file: an application root is checked as a
           platform application; a file in the nearest enclosing platform package (a directory
           with platform.json and platform.lm) is checked under package authority as its contract,
           module, or entry fragment; a free module is checked through every application that
           loads it; otherwise check falls back to standalone/default-platform checking.
           Entry fragments are linked through a selecting application and reported in entry.lm.
           check is source-only: it selects adapters and checks source/boundary rules without
           reading or requiring adapter host files; emit, build, run and compiled test validate
           assembly.
       --application <file>: check a file in the context of this application root (check only);
           pins an ambiguous shared library to its owning application, or selects the application
           for an entry fragment.
       --platform <directory>: the platform compiler parameter for a headerless file
           (default: laminar:default). Compiler commands (check --published, emit --export,
           emit --concrete, emit --target ts --runtime <directory>) use its compiler authority;
           an explicit \`app\` header selects a platform application as usual.
           Compiler switches include emit --concrete, emit --target ts --runtime <directory>,
           --specialize-lenses <names|*>, --sanitize and run --time (on supported targets).
           Direct Wasm applications also support emit --concrete and --specialize-lenses;
           bundled native/go tests support --optimize, and native tests support --sanitize.
       emit --export <name,...> --header <path>: emit a C library instead of an application.
       --target ts: [--ints default|exact]
       all: [--source-root <directory>] (default: entry directory)
            [--error-format full|short] (default: full)
            [--pure] (single-file teaching syntax)
       emit/build/run/test: [--type-errors strict|defer] (default: defer)
           defer: report type errors and compile anyway; invalid code traps if reached, and
             no \`try\` catches that. Success then does not mean that the program type checks.
             A top-level expression and a platform \`main\` may throw beyond their declared rows;
             the error escapes, is reported, and aborts the run; no \`try\` catches it.
             Syntax and import errors, usage errors, compiler bugs, unsupported backend
             features and exports without a valid signature still fail.
           strict: fail on any type error. \`check\` and \`rejects\` blocks are always strict.`;

/** The command that prepares this application's dependencies, for missing-dependency diagnostics. */
function prepareCommandOf(file: string, target: string): string {
    if (target === 'android') return 'bun run android:prepare-sdl2';
    const quoted = /[\s"'\\]/.test(file) ? JSON.stringify(file) : file;
    return `laminar deps ${quoted} --target ${target}`;
}

/** The target of a hot run. `reference` and `ts` run in this process and can take a prompt. */
function hotReloadTarget(given = 'reference', repl: boolean): 'reference' | 'ts' | 'native' | 'go' {
    const target = given === 'c' ? 'native' : given;
    if (repl && target !== 'reference' && target !== 'ts')
        throw new CompileError(
            'usage',
            'usage',
            `--repl runs the program in this process, so it needs --target reference or ts, not ${target}; \`laminar repl <file> --target ${target}\` runs cells without the program, and --hot-reload without --repl also takes native and go`,
        );
    if (target !== 'reference' && target !== 'ts' && target !== 'native' && target !== 'go')
        throw new CompileError(
            'usage',
            'usage',
            `--hot-reload takes --target reference, ts, native or go, not ${target}`,
        );
    return target;
}

function parseArgs(argv: string[]) {
    const [command, file, ...rest] = argv;
    const flags = {
        target: undefined as string | undefined,
        output: undefined as string | undefined,
        header: undefined as string | undefined,
        exports: [] as string[],
        definition: undefined as string | undefined,
        concrete: false,
        optimize: false,
        sanitize: false,
        specializeLenses: [] as string[],
        pure: false,
        filter: undefined as string | undefined,
        sourceRoot: undefined as string | undefined,
        dependencies: false,
        ints: undefined as 'default' | 'exact' | undefined,
        runtime: undefined as string | undefined,
        time: undefined as true | undefined,
        published: false,
        application: undefined as string | undefined,
        noCache: false,
        typeErrors: undefined as TypeErrorMode | undefined,
        platform: undefined as string | undefined,
        serial: undefined as string | undefined,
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
        if (arg === '--platform') {
            const path = rest[++i];
            if (!path || path.startsWith('--'))
                throw new CompileError('usage', 'usage', '--platform needs a platform directory');
            flags.platform = path;
        } else if (arg === '--serial') {
            const serial = rest[++i];
            if (!serial || serial.startsWith('--'))
                throw new CompileError('usage', 'usage', '--serial needs an adb device serial');
            flags.serial = serial;
        } else if (arg === '--source-root') {
            const root = rest[++i];
            if (!root || root.startsWith('--'))
                throw new CompileError('usage', 'usage', '--source-root needs a directory');
            flags.sourceRoot = resolve(root);
        } else if (arg === '--dependencies') flags.dependencies = true;
        else if (arg === '--target') flags.target = rest[++i] ?? '';
        else if (arg === '--definition') {
            flags.definition = rest[++i];
            if (!flags.definition || flags.definition.startsWith('-'))
                throw new CompileError('usage', 'usage', '--definition needs a name');
        } else if (arg === '-o') flags.output = rest[++i];
        else if (arg === '--filter') {
            flags.filter = rest[++i];
            if (flags.filter === undefined)
                throw new CompileError('usage', 'usage', `--filter needs a value\n${usage}`);
        } else if (arg === '--header') flags.header = rest[++i];
        else if (arg === '--concrete') flags.concrete = true;
        else if (arg === '--export')
            flags.exports.push(...(rest[++i] ?? '').split(',').filter(Boolean));
        else if (arg === '--pure') flags.pure = true;
        else if (arg === '--error-format') {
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
        } else if (arg === '--application') {
            const application = rest[++i];
            if (!application || application.startsWith('--'))
                throw new CompileError('usage', 'usage', '--application needs an application file');
            flags.application = resolve(application);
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
        } else if (arg === '--port' || arg === '--page') {
            throw new CompileError('usage', 'usage', `${arg} needs dev\n${usage}`);
        } else throw new CompileError('usage', 'usage', `Unknown option ${arg}\n${usage}`);
    }
    if (!command || !file || !['check', 'emit', 'build', 'run', 'test', 'deps'].includes(command))
        throw new CompileError('usage', 'usage', usage);
    if (command === 'deps') {
        const rejected = [
            flags.output !== undefined && '-o',
            flags.header !== undefined && '--header',
            flags.exports.length > 0 && '--export',
            flags.definition !== undefined && '--definition',
            flags.concrete && '--concrete',
            flags.optimize && '--optimize',
            flags.sanitize && '--sanitize',
            flags.specializeLenses.length > 0 && '--specialize-lenses',
            flags.pure && '--pure',
            flags.filter !== undefined && '--filter',
            flags.sourceRoot !== undefined && '--source-root',
            flags.dependencies && '--dependencies',
            flags.ints !== undefined && '--ints',
            flags.runtime !== undefined && '--runtime',
            flags.time && '--time',
            flags.published && '--published',
            flags.application !== undefined && '--application',
            flags.noCache && '--no-cache',
            flags.typeErrors !== undefined && '--type-errors',
            flags.platform !== undefined && '--platform',
            flags.hotReload && '--hot-reload',
            flags.repl && '--repl',
            flags.programArgs.length > 0 && 'program arguments after --',
        ].filter((one): one is string => typeof one === 'string');
        if (rejected.length)
            throw new CompileError('usage', 'usage', `deps takes no ${rejected.join(', ')}`);
    }
    // `--repl` is hot reload plus a prompt. It runs the reference evaluator in this process, as
    // `--hot-reload` does unless a compiled target is given.
    if (flags.repl) flags.hotReload = true;
    const hotTarget = flags.hotReload ? hotReloadTarget(flags.target, flags.repl) : undefined;
    if (flags.hotReload) {
        const hot = flags.repl ? '--repl' : '--hot-reload';
        if (command !== 'run')
            throw new CompileError('usage', 'usage', `${hot} needs run\n${usage}`);
        const inProcess = hotTarget === 'reference' || hotTarget === 'ts';
        const rejected = [
            inProcess && flags.optimize && '--optimize',
            flags.sanitize && '--sanitize',
            flags.time && '--time',
            flags.platform !== undefined && '--platform',
            flags.output !== undefined && '-o',
            inProcess && flags.programArgs.length > 0 && 'program arguments after --',
            inProcess && flags.sourceRoot !== undefined && '--source-root',
            !inProcess && flags.specializeLenses.length > 0 && '--specialize-lenses',
            flags.published && '--published',
            flags.application !== undefined && '--application',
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
    if (flags.application !== undefined && command !== 'check')
        throw new CompileError('usage', 'usage', `--application needs check\n${usage}`);
    if (flags.dependencies && command !== 'test')
        throw new CompileError('usage', 'usage', '--dependencies needs test');
    if (flags.filter !== undefined && command !== 'test')
        throw new CompileError('usage', 'usage', `--filter needs test\n${usage}`);
    const targets: string[] =
        command === 'deps'
            ? ['go']
            : command === 'test'
              ? [
                    'reference',
                    'native',
                    'android',
                    'go',
                    'ts',
                    'ts-browser',
                    'wasm',
                    'wasm-direct-browser',
                ]
              : [
                    ...targetNames,
                    'android',
                    'wasm',
                    ...(command === 'run' || command === 'emit' ? ['ts'] : []),
                    ...(command === 'run' ? ['reference', 'js'] : []),
                    ...(command === 'build' ? ['js', 'ts'] : []),
                    ...(command === 'check' ? ['ts'] : []),
                    // Browser products exist only for platform applications.
                    ...(command === 'emit' || command === 'build'
                        ? ['ts-browser', 'wasm-direct-browser']
                        : []),
                    ...(command === 'emit' ? ['linear', 'js', 'lean'] : []),
                ];
    let target =
        hotTarget ??
        flags.target ??
        (command === 'test' ? 'reference' : command === 'deps' ? 'go' : 'native');
    if (target === 'c') target = 'native';
    if (!targets.includes(target))
        throw new CompileError(
            'usage',
            'usage',
            `Unknown target ${target}; expected ${targets.join(', ')}`,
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
    // the generic TypeScript module path still rejects the flag below.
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
    if (target === 'lean' && !flags.definition)
        throw new CompileError('usage', 'usage', '--target lean needs --definition <name>');
    if (flags.definition && target !== 'lean')
        throw new CompileError('usage', 'usage', '--definition needs emit --target lean');
    if (
        target === 'lean' &&
        (flags.concrete ||
            flags.exports.length ||
            flags.specializeLenses.length ||
            flags.optimize ||
            flags.typeErrors === 'defer' ||
            flags.platform)
    )
        throw new CompileError(
            'usage',
            'usage',
            '--target lean extracts a strictly checked definition and takes no ABI, optimization, platform or defer options',
        );
    if (flags.sanitize && (target !== 'native' || !['run', 'test', 'build'].includes(command)))
        throw new CompileError('usage', 'usage', '--sanitize needs a native run, build or test');
    if (flags.serial !== undefined && (command !== 'run' || target !== 'android'))
        throw new CompileError('usage', 'usage', '--serial needs run --target android');
    return { command, file, ...flags, target, targetGiven: flags.target !== undefined };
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
    writeSupportFiles(directory);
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
    const shown = remapCompileError(error);
    if (argv[argv.indexOf('--error-format') + 1] === 'short' && argv.includes('--error-format'))
        return shown.format(file);
    return shown.render(file, { color: !!process.stderr.isTTY && !process.env.NO_COLOR });
}

/** Any error that a command ends with, as it prints it. */
function describe(error: unknown, file: string, argv: string[]): string {
    return describeError(error, file, (e) => report(e, file, argv));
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

const devUsage = 'usage: laminar dev <file> [--port <n>] [--page <file.html>] [--no-cache]';

/** The arguments of `laminar dev`: a single application, and the flags that apply to serving it. */
function parseDevArgs(argv: string[]) {
    const [file, ...rest] = argv;
    if (!file || file.startsWith('-')) throw new CompileError('usage', 'usage', devUsage);
    const args = {
        file,
        port: undefined as number | undefined,
        page: undefined as string | undefined,
        noCache: false,
    };
    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        // The value of a flag is the next argument, which may not itself be a flag.
        const value = (): string => {
            const next = rest[i + 1];
            i++;
            if (next === undefined || next.startsWith('-'))
                throw new CompileError('usage', 'usage', `${arg} needs a value\n${devUsage}`);
            return next;
        };
        if (arg === '--port') {
            const port = value();
            if (!/^\d{1,5}$/.test(port) || Number(port) > 65535)
                throw new CompileError(
                    'usage',
                    'usage',
                    `--port needs a port number from 0 to 65535, got ${port}`,
                );
            args.port = Number(port);
        } else if (arg === '--page') args.page = value();
        else if (arg === '--no-cache') args.noCache = true;
        else if (arg.startsWith('-'))
            throw new CompileError('usage', 'usage', `dev takes no ${arg}\n${devUsage}`);
        else
            throw new CompileError(
                'usage',
                'usage',
                `dev takes one application; ${arg} is extra\n${devUsage}`,
            );
    }
    return args;
}

/**
 * Serves an application for the browser until interrupted. The page is the platform's, or the one
 * given by `--page`; without either the build is refused before anything is served.
 */
async function runDev(argv: string[]): Promise<number> {
    const args = parseDevArgs(argv);
    const { DevSession } = await import('../src/dev/session.ts');
    const { startDevServer } = await import('./dev/server.ts');
    const { prepareApplication } = await import('./distribution/prepare.ts');
    const session = new DevSession({
        file: args.file,
        page: args.page,
        prepare: prepareApplication,
        session: args.noCache ? undefined : sessionOf(itemCacheForCommand()),
    });
    const server = await startDevServer({
        session,
        port: args.port,
        verify(build) {
            if (!build.page)
                throw new CompileError(
                    'usage',
                    'dev/page',
                    `The adapter ${build.project.adapter.id} declares no page; pass --page <file.html> to serve one`,
                );
        },
    });
    await new Promise<void>((stop) => {
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
    });
    await server.close();
    return 0;
}

const contextFilesystem: FileContextFilesystem = {
    exists: (path) => existsSync(path),
    read: (path) => readFileSync(path, 'utf8'),
    readdir: (path) => readdirSync(path),
    realpath: (path) => toModulePath(realpathSync(path)),
};

function existingCanonicalPath(path: string): string {
    try {
        return toModulePath(realpathSync(resolve(path)));
    } catch {
        return toModulePath(resolve(path));
    }
}

/** The workspace root for CLI context discovery, bounded by markers or the current directory. */
function contextWorkspaceRoot(file: string, sourceRoot?: string): string {
    if (sourceRoot) return existingCanonicalPath(sourceRoot);
    let directory = dirname(file);
    for (;;) {
        if (existsSync(join(directory, '.git')) || existsSync(join(directory, 'laminar.lock.json')))
            return existingCanonicalPath(directory);
        const parent = dirname(directory);
        if (parent === directory) break;
        directory = parent;
    }
    const cwd = existingCanonicalPath(process.cwd());
    if (file === cwd || file.startsWith(`${cwd.replace(/\/$/, '')}/`)) return cwd;
    const temporary = existingCanonicalPath(tmpdir()).replace(/\/$/, '');
    if (file.startsWith(`${temporary}/`)) {
        let directory = dirname(file);
        for (;;) {
            const parent = dirname(directory);
            if (parent === directory || parent === temporary) return directory;
            directory = parent;
        }
    }
    return dirname(file);
}

function sameContextPath(left: string | undefined, right: string): boolean {
    return left !== undefined && toModulePath(left) === toModulePath(right);
}

function applicationSelectsPlatform(
    appPath: string,
    appText: string,
    packageRoot: string,
    parse: typeof parseSource,
): boolean {
    const item = parse(appText).items.find(
        (entry) => entry.kind === 'valid' && entry.value.type === 'app-header',
    );
    if (!item || item.kind !== 'valid' || item.value.type !== 'app-header') return false;
    const path = item.value.path;
    if (!path.startsWith('./') && !path.startsWith('../')) return false;
    const selected = existingCanonicalPath(join(dirname(appPath), path));
    return sameContextPath(selected, packageRoot);
}

function noApplicationError(
    entry: SourceUnit,
    packageRoot: string,
    application?: string,
): CompileError {
    return CompileError.inSources(new SourceRegistry([entry]), [
        {
            stage: 'usage',
            code: 'platform/no-application',
            message: application
                ? `Entry fragment ${entry.path} needs an application selecting its platform ${packageRoot}; ${application} does not select it`
                : `Entry fragment ${entry.path} needs an application selecting its platform ${packageRoot}; add an app header selecting this package or pass --application <file>`,
            primary: { sourceId: entry.id, span: { start: 0, end: 1 } },
            related: [],
            help: [],
        },
    ]);
}

async function main(argv: string[]): Promise<number> {
    if (argv[0] === 'cache') return runCacheCommand(argv.slice(1));
    let file = '<source>';
    try {
        if (argv[0] === 'lsp') {
            if (argv.length > 2 || (argv[1] !== undefined && argv[1] !== '--stdio'))
                throw new Error('usage: laminar lsp [--stdio]');
            const { runStdio } = await import('../src/lsp/node.ts');
            return runStdio();
        }
        if (argv[0] === 'repl') {
            const { runReplCommand } = await import('./repl/command.ts');
            return await runReplCommand(argv.slice(1));
        }
        if (argv[0] === 'attach') {
            if (argv.length !== 2) throw new Error('usage: laminar attach <socket>');
            const { runReplClient } = await import('./repl/client.ts');
            return await runReplClient(argv[1]!);
        }
        if (argv[0] === 'dev') return await runDev(argv.slice(1));
        const args = parseArgs(argv);
        file = args.file;
        const source = readFileSync(file, 'utf8');
        const canonical = toModulePath(realpathSync(file));
        if (args.command === 'deps') {
            const { prepareGoDependencies } = await import('../src/go-deps.ts');
            const result = prepareGoDependencies({
                file,
                text: source,
                ...(args.targetGiven ? { target: args.target } : {}),
            });
            console.log(
                result.status === 'none'
                    ? `${result.moduleDir}: no third-party Go modules to vendor`
                    : result.status === 'current'
                      ? `${result.moduleDir}: Go modules already vendored`
                      : `${result.moduleDir}: Go modules vendored (${result.toolchainVersion})`,
            );
            return 0;
        }
        if (args.target === 'lean') {
            const code = compileLeanSource(source, args.definition!, {
                pure: args.pure,
                source: { id: canonical, path: toModulePath(resolve(file)) },
                host: createFilesystemModuleHost(),
                sourceRoot: args.sourceRoot,
                session: args.noCache ? undefined : sessionOf(itemCacheForCommand()),
            });
            if (args.output) writeFileSync(args.output, code);
            else process.stdout.write(code);
            return 0;
        }
        // The REPL, and hot reload by default, run the reference evaluator in this process, with
        // a terminal host; they never build a platform artifact.
        if (args.hotReload && (args.target === 'reference' || args.target === 'ts')) {
            const { runHotCommand } = await import('../src/hot/cli-runner.ts');
            return await runHotCommand({
                file,
                source,
                repl: args.repl,
                engine: args.target,
                openRepl: async () => (await import('./repl/socket.ts')).openReplSocket(),
                pure: args.pure,
            });
        }
        // Type modules are named by their file, not by a header. Published checks and C
        // library exports are also non-application commands, whatever the file is named.
        const standalone =
            args.published ||
            args.exports.length > 0 ||
            typeIdentifier.test(basename(canonical, '.lm'));
        const localPlatform =
            args.platform !== undefined && args.platform !== 'laminar:default'
                ? localPlatformSelection(args.platform)
                : undefined;
        const session = args.noCache ? undefined : sessionOf(itemCacheForCommand());
        const isBundled = (text: string) =>
            usesDefaultPlatform(text, !standalone && args.platform === undefined, session?.parse);
        const bundled = isBundled(source);
        const platformApp = bundled || isPlatformApplication(source, session?.parse);
        // `check` is strict; the commands that execute or emit defer unless told otherwise.
        const typeErrors = args.command === 'check' ? 'strict' : (args.typeErrors ?? 'defer');
        /** Deferred errors stay errors to whoever reads them, though the command goes on. */
        const onTypeErrors = (errors: CompileError) => console.error(report(errors, file, argv));
        const hostOptions = {
            typeErrors,
            onTypeErrors,
            pure: args.pure,
            source: { id: canonical, path: toModulePath(resolve(file)) },
            host: createFilesystemModuleHost(),
            sourceRoot: args.sourceRoot,
            session,
        };
        function platformCommandTarget(filePath: string, sourceText: string, bundledFlag: boolean) {
            const hasTarget = args.targetGiven;
            const declared = !bundledFlag
                ? platformApplicationAdapters(filePath, sourceText, session?.parse)
                : undefined;
            const profiles = declared?.profiles ?? [];
            const adapterTargets = profiles.map(targetForProfile);
            const supportedTargets = [
                'native',
                'android',
                'go',
                'ts',
                'ts-browser',
                // Direct Wasm with an authored Node host (the wasm-direct-node profile).
                'wasm',
                // Direct Wasm as an embedded browser product (the wasm-direct-browser profile).
                'wasm-direct-browser',
            ];
            const unsupportedTarget = (requested: string): never => {
                if (profiles.length)
                    throw new CompileError(
                        'usage',
                        'platform/unsupported-target',
                        `Platform ${declared!.id} has no adapter for --target ${requested}; supported: ${profiles
                            .map((profile) => `${profile} (--target ${targetForProfile(profile)})`)
                            .join(', ')}${args.command === 'test' ? ', reference' : ''}`,
                    );
                throw new CompileError(
                    'usage',
                    'platform/unsupported-target',
                    `Explicit platforms support --target native, go, ts, ts-browser, wasm, wasm-direct-browser or android, not ${requested}`,
                );
            };
            // The profile used for an in-process (reference) test run when no adapter is named:
            // prefer the TypeScript adapter, whose host matches the reference evaluator, then the
            // platform's first adapter.
            const referenceProfile =
                profiles.find((profile) => profile === 'ts-node') ?? profiles[0];
            let target = args.target;
            if (bundledFlag) {
                if (args.command === 'test' && !['reference', 'native', 'go'].includes(args.target))
                    throw new CompileError(
                        'usage',
                        'usage',
                        `Unknown target ${args.target}; expected reference, native, go`,
                    );
            } else if (hasTarget) {
                if (args.command === 'test' && args.target === 'reference') {
                    target = referenceProfile ? targetForProfile(referenceProfile) : 'native';
                } else if (profiles.length) {
                    if (!adapterTargets.includes(args.target)) unsupportedTarget(args.target);
                    target = args.target;
                } else if (!supportedTargets.includes(args.target)) {
                    unsupportedTarget(args.target);
                }
            } else if (profiles.length === 1) {
                target = adapterTargets[0]!;
            } else if (args.command === 'check' && profiles.length > 1) {
                // Check every declared profile; the multi-profile branch below runs each in turn.
                target = adapterTargets[0]!;
            } else if (args.command === 'test' && referenceProfile) {
                target = targetForProfile(referenceProfile);
            } else if (profiles.length > 1) {
                throw new CompileError(
                    'usage',
                    'platform/unsupported-target',
                    `Platform ${declared!.id} declares several adapters; pass --target with one of: ${profiles
                        .map((profile) => `${targetForProfile(profile)} (${profile})`)
                        .join(', ')}`,
                );
            }
            return { target, profiles, declared };
        }

        async function checkContextApplication(
            appPath: string,
            appText: string,
            bundledFlag: boolean,
            entryText?: string,
        ): Promise<Array<{ profile?: string; error: CompileError }>> {
            const { checkApplication } = await import('./distribution/prepare.ts');
            const { target, profiles } = platformCommandTarget(appPath, appText, bundledFlag);
            const sourceId = toModulePath(realpathSync(resolve(appPath)));
            const requestFor = (requestTarget: string): PlatformProjectRequest => ({
                file: appPath,
                text: appText,
                sourceId,
                target: requestTarget,
                defaultPlatform: bundledFlag,
                resolveTarget: contractCheckTarget,
                sourceRoot: args.sourceRoot,
                ints: args.ints,
                typeErrors: 'strict',
                pure: args.pure,
                optimize: args.optimize,
                onTypeErrors,
                session,
                ...(entryText === undefined ? {} : { entryText }),
            });
            const failures: Array<{ profile?: string; error: CompileError }> = [];
            const run = (requestTarget: string, profile?: string) => {
                try {
                    checkApplication(requestFor(requestTarget));
                } catch (error) {
                    if (!(error instanceof CompileError)) throw error;
                    failures.push(profile ? { profile, error } : { error });
                }
            };
            if (!bundledFlag && !args.targetGiven && profiles.length > 1) {
                for (const profile of profiles) run(targetForProfile(profile), profile);
            } else {
                run(target);
            }
            return failures;
        }

        async function checkPlatformPackageContext(
            context: PlatformPackageContext,
            resolver: ReturnType<typeof createFileContextResolver>,
            explicitApplicationPath?: string,
        ): Promise<number> {
            const readPackageSource = (name: string): SourceUnit => {
                const path = toModulePath(join(context.packageRoot, name));
                return { id: path, path, text: readFileSync(path, 'utf8') };
            };
            const contract = readPackageSource('platform.lm');
            const config = readPackageSource('platform.json');
            const loadPackage = packageLoader();
            if (context.role === 'contract') {
                validatePlatformPackage({
                    contract,
                    config,
                    host: createFilesystemModuleHost(),
                    loadPackage,
                    session,
                });
                console.log(`${file}: ok`);
                return 0;
            }
            if (context.role === 'module') {
                const profile = args.targetGiven ? profileForTarget(args.target) : undefined;
                analyzePlatformPackage({
                    contract,
                    config,
                    module: context.module!,
                    host: createFilesystemModuleHost(),
                    loadPackage,
                    session,
                    sourceRoot: args.sourceRoot,
                    pure: args.pure,
                    profile,
                    typeErrors: 'strict',
                });
                console.log(`${file}: ok`);
                return 0;
            }
            const entry: SourceUnit = { id: context.path, path: context.path, text: source };
            const parse = session?.parse ?? parseSource;
            let appPath = explicitApplicationPath;
            let appText: string;
            if (appPath !== undefined) {
                appText = readFileSync(appPath, 'utf8');
                if (!applicationSelectsPlatform(appPath, appText, context.packageRoot, parse))
                    throw noApplicationError(entry, context.packageRoot, appPath);
            } else {
                const selecting = resolver.applicationsSelecting(context.packageRoot);
                if (!selecting.length) throw noApplicationError(entry, context.packageRoot);
                appPath = selecting[0]!;
                appText = readFileSync(appPath, 'utf8');
            }
            const bundled = usesDefaultPlatform(appText, true, parse);
            const failures = await checkContextApplication(appPath, appText, bundled, source);
            const kept: Array<{ profile?: string; error: CompileError }> = [];
            for (const failure of failures) {
                const remapped = remapCompileError(failure.error);
                const filtered = filterCompileError(remapped, (diagnostic) =>
                    sameContextPath(primarySourcePath(remapped, diagnostic), context.path),
                );
                if (filtered)
                    kept.push(
                        failure.profile
                            ? { profile: failure.profile, error: filtered }
                            : { error: filtered },
                    );
            }
            if (!kept.length) {
                console.log(`${file}: ok`);
                return 0;
            }
            const rendered = kept.map(({ profile, error }) => {
                const text = describe(error, file, argv);
                return profile ? `profile ${profile}:\n${text}` : text;
            });
            console.error(rendered.join('\n'));
            return 1;
        }

        async function checkModuleInApplications(
            appPaths: readonly string[],
            requestedPath: string,
        ): Promise<number> {
            const diagnostics = new Map<string, Diagnostic>();
            const units = new Map<string, SourceUnit>();
            for (const appPath of appPaths) {
                const appText = readFileSync(appPath, 'utf8');
                const bundled = usesDefaultPlatform(appText, true, session?.parse);
                const failures = await checkContextApplication(appPath, appText, bundled);
                for (const failure of failures) {
                    const remapped = remapCompileError(failure.error);
                    const filtered = filterCompileError(remapped, (diagnostic) =>
                        sameContextPath(primarySourcePath(remapped, diagnostic), requestedPath),
                    );
                    if (!filtered) continue;
                    for (const diagnostic of filtered.diagnostics) {
                        const key = `${diagnostic.stage}\0${diagnostic.code}\0${diagnostic.message}\0${JSON.stringify(diagnostic.primary ?? null)}`;
                        if (!diagnostics.has(key)) diagnostics.set(key, diagnostic);
                    }
                    for (const unit of filtered.sources?.list() ?? []) {
                        if (!units.has(unit.id)) units.set(unit.id, unit);
                    }
                }
            }
            if (!diagnostics.size) {
                console.log(`${file}: ok`);
                return 0;
            }
            if (!units.size) {
                const path = toModulePath(realpathSync(resolve(requestedPath)));
                units.set(path, { id: path, path, text: readFileSync(path, 'utf8') });
            }
            const error = CompileError.inSources(new SourceRegistry(units.values()), [
                ...diagnostics.values(),
            ]);
            console.error(describe(error, file, argv));
            return 1;
        }

        async function runCheckCommand(): Promise<number | undefined> {
            const workspaceRoot = contextWorkspaceRoot(canonical, args.sourceRoot);
            const resolver = createFileContextResolver({
                filesystem: contextFilesystem,
                workspaceRoot,
                sourceRoot: args.sourceRoot,
                session,
            });
            const resolved = resolver.resolve(canonical, args.application);
            let requested: FileContext = resolved;
            let explicitApplicationPath: string | undefined;
            if (
                args.application !== undefined &&
                resolved.kind === 'application' &&
                resolved.path !== canonical
            ) {
                explicitApplicationPath = resolved.path;
                const base = resolver.resolve(canonical);
                if (base.kind === 'platform-package') requested = base;
            }
            if (requested.kind === 'platform-package')
                return await checkPlatformPackageContext(
                    requested,
                    resolver,
                    explicitApplicationPath,
                );
            if (resolved.kind === 'application') {
                if (resolved.path === canonical) return undefined;
                return await checkModuleInApplications([resolved.path], canonical);
            }
            if (resolved.kind !== 'module') return undefined;
            if (!resolved.applications.length) return undefined;
            return await checkModuleInApplications(resolved.applications, canonical);
        }

        if (args.command === 'check' && !args.published && args.platform === undefined) {
            const handled = await runCheckCommand();
            if (handled !== undefined) return handled;
        }
        async function runPlatformCommand(): Promise<number> {
            const { target, profiles } = platformCommandTarget(file, source, bundled);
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
                    `${unsupported.join(', ')} not supported for this platform command`,
                );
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
            // A main-less document's expressions run as REPL cells, in order, each showing its
            // result: the reference run and the playground behave the same way. (The compiled
            // targets run the same expressions as a synthesized entry, dropping every value.)
            // Flags the hot runner does not honour keep the program on the checked path.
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
                return await runHotCommand({
                    file,
                    source,
                    repl: false,
                    watch: false,
                    pure: args.pure,
                });
            }
            // Explicit platform `test` runs the test blocks in-process on the reference
            // evaluator, with the platform's contract and modules and the selected adapter's
            // profile checked. It does not assemble a compiled test binary.
            const checksOnly = (requestTarget: string) =>
                args.command === 'check' ||
                (!bundled && (args.command === 'test' || requestTarget === 'reference'));
            const requestFor = (text: string, requestTarget = target): PlatformProjectRequest => ({
                file,
                text,
                sourceId: canonical,
                target: requestTarget,
                defaultPlatform: isBundled(text),
                // Plain source checking and in-process platform tests need no target toolchain.
                resolveTarget: checksOnly(requestTarget) ? contractCheckTarget : undefined,
                sourceRoot: args.sourceRoot,
                ints: args.ints,
                typeErrors,
                pure: args.pure,
                optimize: args.optimize,
                onTypeErrors,
                session,
            });
            const { prepareApplication, checkApplication } =
                await import('./distribution/prepare.ts');
            const prepare = (text: string, options: Partial<PlatformProjectRequest> = {}) =>
                prepareApplication({ ...requestFor(text), ...options });
            if (args.command === 'check') {
                if (!bundled && !args.targetGiven && profiles.length > 1) {
                    const failures: string[] = [];
                    for (const profile of profiles) {
                        try {
                            checkApplication(requestFor(source, targetForProfile(profile)));
                        } catch (error) {
                            failures.push(`profile ${profile}:\n${describe(error, file, argv)}`);
                        }
                    }
                    if (failures.length) {
                        console.error(failures.join('\n'));
                        return 1;
                    }
                } else {
                    checkApplication(requestFor(source));
                }
                console.log(`${file}: ok`);
                return 0;
            }
            if (args.hotReload) {
                const { runCompiledHot } = await import('../src/hot/compiled/runner.ts');
                const { compiledHotTarget } = await import('../src/hot/compiled/targets.ts');
                return await runCompiledHot({
                    file,
                    source,
                    target: compiledHotTarget(args.target as 'native' | 'go', args),
                    optimize: args.optimize,
                    args: args.programArgs,
                    prepare: (text, options) =>
                        prepare(text, { ...options, writeGeneratedSources: false }),
                    describe: (error) => describe(error, file, argv),
                });
            }
            // `run --target android` installs debug APKs only; reject a release AAB project
            // before probing any Android toolchain.
            if (!bundled && target === 'android' && args.command === 'run') {
                const { loadAndroidAppConfig } =
                    await import('../src/backends/c/android-config-load.ts');
                if (loadAndroidAppConfig(canonical).artifact === 'aab')
                    throw new CompileError(
                        'usage',
                        'android/run',
                        `${file} sets "artifact": "aab" in android.json; \`laminar run --target android\` only installs debug APKs. Use \`laminar build --target android\` for the release AAB, or set "artifact": "apk" for an installable debug build.`,
                    );
            }
            // Test mode ignores top-level expressions entirely: blanks keep offsets, so the
            // project check never type-checks or runs them.
            const project = prepare(args.command === 'test' ? blankExpressions(source) : source);
            if (args.command === 'test') {
                const split = {
                    ...project.moduleOptions,
                    authority: {
                        ...project.moduleOptions.authority,
                        selection: project.selection,
                    },
                };
                const extras = {
                    source: { id: project.root.id, path: project.root.path },
                    linkStart: project.linkStart,
                    dependencies: args.dependencies,
                    filter: args.filter,
                };
                const { seed, writeFileSync, maxSteps } = nodeHost();
                const reports = compiledTest
                    ? runCompiledTestsSplit(project.root.text, split, {
                          ...extras,
                          target: project.spec.target,
                          optimize: args.optimize,
                          sanitize: args.sanitize,
                      })
                    : runTestsSplit(project.root.text, split, {
                          ...extras,
                          seed,
                          writeFileSync,
                          maxSteps,
                      });
                process.stdout.write(formatReports(reports, file));
                return reports.some((r) => r.failure) ? 1 : 0;
            }
            if (args.command === 'emit' && args.concrete && !directWasm) {
                const concrete = compileConcreteBoundary(validateProject(project), {
                    optimization: { optimize: args.optimize },
                    optimizationMemo: project.moduleOptions.optimization,
                });
                const text = printConcreteProgram(concrete) + '\n';
                if (args.output) writeFileSync(args.output, text);
                else process.stdout.write(text);
                return 0;
            }
            if (bundled && target === 'reference')
                return Number(
                    executeTypedProgram(project.program, { ...nodeHost(), maxSteps: Infinity }),
                );
            if (bundled && (target === 'js' || target === 'linear')) {
                const program = compileLinearProgram(
                    project.program,
                    project.checked.graph.sources,
                    {
                        optimizationMemo: project.moduleOptions.optimization,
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
                        optimizationMemo: project.moduleOptions.optimization,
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
                    const text = printConcreteProgram(compiled.concrete()) + '\n';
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
            if (args.command === 'run' && target === 'android') {
                if (project.androidApp?.artifact === 'aab')
                    throw new CompileError(
                        'usage',
                        'android/run',
                        `${file} sets "artifact": "aab" in android.json; \`laminar run --target android\` only installs debug APKs. Use \`laminar build --target android\` for the release AAB, or set "artifact": "apk" for an installable debug build.`,
                    );
                const { runAndroidArtifact } = await import('../src/backends/c/android-run.ts');
                const temporary = args.output
                    ? undefined
                    : mkdtempSync(join(tmpdir(), 'laminar-android-run-'));
                try {
                    const artifact = buildArtifact(project, {
                        optimize: args.optimize,
                        destination: args.output ?? join(temporary!, 'artifact'),
                        prepareCommand: prepareCommandOf(file, target),
                    });
                    const result = runAndroidArtifact(artifact, {
                        ...(args.serial !== undefined ? { serial: args.serial } : {}),
                    });
                    process.stdout.write(result.stdout);
                    process.stderr.write(result.stderr);
                    return result.status;
                } finally {
                    if (temporary) rmSync(temporary, { recursive: true, force: true });
                }
            }
            if (args.command === 'run') {
                // A terminal application (the text-game platform) must animate while it runs, so
                // a TTY run inherits the real terminal on stdin/stdout/stderr. Otherwise the child
                // gets this process's stdin and its output is captured. Nothing is read here: a
                // pipe that is left open would hang the run of a program that reads nothing.
                const interactive = process.stdin.isTTY === true;
                const result = runProject(project, {
                    optimize: args.optimize,
                    destination: args.output,
                    prepareCommand: prepareCommandOf(file, target),
                    args: args.programArgs,
                    inheritStdio: interactive,
                    inheritStdin: !interactive,
                });
                process.stdout.write(result.stdout);
                process.stderr.write(result.stderr);
                if (result.signal) console.error(endedBySignalMessage(result.signal));
                return result.status;
            }
            if (!args.output)
                throw new CompileError(
                    'usage',
                    'usage',
                    `${args.command} of a platform application needs -o <artifact-directory>`,
                );
            const options = {
                destination: args.output,
                optimize: args.optimize,
                prepareCommand: prepareCommandOf(file, target),
            };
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
        if (args.command === 'test' && !['reference', 'native', 'go'].includes(args.target))
            throw new CompileError(
                'usage',
                'usage',
                `Unknown target ${args.target}; expected reference, native, go`,
            );
        if (args.hotReload)
            throw new CompileError(
                'usage',
                'usage',
                `--hot-reload --target ${args.target} needs an application`,
            );
        if (
            args.target === 'ts-browser' ||
            args.target === 'wasm-direct-browser' ||
            args.target === 'android'
        )
            throw new CompileError(
                'usage',
                'usage',
                `--target ${args.target} needs a platform application`,
            );
        // Building the default selection checks a program, and an application never uses it.
        const programOptions = {
            ...hostOptions,
            platform: localPlatform ?? defaultPlatformSelection(),
        };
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
            // Every expression of a headerless script runs as part of its synthesized entry,
            // which drops each value: the run prints only what the program writes.
            executeTypedProgram(program, {
                ...nodeHost(),
                stdin: readLine,
                // A program runs as long as it takes; only a REPL cell has a step budget.
                maxSteps: Infinity,
            });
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
                const text = printConcreteProgram(compiled.concrete()) + '\n';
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
            }).program;
            if (args.runtime && args.command === 'emit') {
                const names = mainRuntimeExportNames();
                const nums = numericRuntimeExportNames();
                const lowered = lowerTs(program, {
                    runtimeExports: names.union(nums),
                    ints: args.ints,
                    optimizationMemo: session?.optimization,
                });
                const modulePath = (file: string) =>
                    join(args.runtime!, file).replaceAll('\\', '/');
                const code =
                    `import {${[...names].join(', ')}} from '${modulePath('runtime.ts')}';\n` +
                    `import {${[...nums].join(', ')}} from '${modulePath('numeric.ts')}';\n\n` +
                    (await refmtTS(lowered.code));
                if (args.output) writeFileSync(args.output, code);
                else process.stdout.write(code);
                return 0;
            }
            const compiled = compileTs(program, {
                ints: args.ints,
                optimizationMemo: session?.optimization,
            });
            if (args.command === 'emit') {
                const code = await refmtTS(compiled.code);
                // The module imports `./errors.ts`; with `-o` it is written beside the output.
                if (args.output) {
                    writeFileSync(args.output, code);
                    writeSupportFiles(dirname(args.output));
                } else process.stdout.write(code);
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
                writeSupportFiles(dirname(args.output));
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
                runJs(program, {
                    stdout: (text) => process.stdout.write(text),
                });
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
                ? printConcreteProgram(compiled.concrete()) + '\n'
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
                if (signal) console.error(endedBySignalMessage(signal));
                resolve(code ?? (signal ? 1 : 0));
            });
        });
    } catch (error) {
        console.error(describe(error, file, argv));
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
