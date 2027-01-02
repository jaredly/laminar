// Hashes what the compiler makes of every `.lm` and `.fl` file in `examples/` and `test/`, to compare
// two versions of it with a diff (docs/plans/shared-checked-types-plan.md, Phase 1):
//
//   bun scripts/hash-checked-output.ts > before.txt
//   bun scripts/hash-checked-output.ts > after.txt
//   diff before.txt after.txt
//
// `--canonical` passes each elaboration through `canonicalElaboration` first, and lowers the result,
// so that two versions that number bindings, places and variables differently compare equal.
// `--workers N` sets how many processes share the files (4). Arguments that are neither are the
// files to hash, relative to the repository, in place of all of them: with `--dump` the text that
// is hashed is printed too, to see what differs.
//
// Each file is one line, in the order of their paths:
//
//   <path> [<profiles>] elaborations=<count>:<hash> lowered=<units>:<hash> tests=<count>:<hash> diagnostics=<count>:<hash>
//
// A file is checked on its own, with type errors deferred and no cache: an application of an
// explicit platform for each of its adapters (one group for each different program they give),
// anything else with the bundled platform. One that gives no program has only its diagnostics, as
// do most modules of platform packages; those are in the output of the applications that use them.
// `elaborations` is every definition of the program, including those of the modules it imports;
// `tests` is those of its tests, each with its lowered unit.
//
// What is hashed is JSON, in the order of the keys, with a `Map`, a `Set` and the numbers that JSON
// has no form for written out. Objects that are shared are written each time, so sharing does not
// show. The path of the repository is replaced wherever it is written, in plain or encoded form.
import { Glob } from 'bun';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { splitOptions } from '../src/check-options.ts';
import { defaultPlatformSelection, usesDefaultPlatform } from '../src/default-platform.ts';
import { CompileError } from '../src/compiler.ts';
import { programSource } from '../src/frontend.ts';
import { canonicalElaboration } from '../src/frontend/canonical-elaboration.ts';
import { isElaboration, type AnalysisDefinition } from '../src/frontend/elaborated.ts';
import { analyzeProgram, lowerCheckedProgram, type CheckedProgram } from '../src/module-check.ts';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { toModulePath, typeIdentifier } from '../src/module-path.ts';
import { mergeImports } from '../src/module-check/metadata.ts';
import {
    checkProjectTargets,
    platformApplicationAdapters,
    targetForProfile,
} from '../src/platform-project.ts';
import { contractCheckTarget } from '../src/platform-target.ts';
import type { IRScheme } from '../src/typed-ir/typed-ir.ts';
import { lowerTypedUnit } from '../src/typed-ir/lower-typed.ts';
import { canonical as renumbered } from '../test/cache-equivalence.ts';

const root = toModulePath(realpathSync(resolve(import.meta.dir, '..')));

const args = process.argv.slice(2);
const flag = (name: string): boolean => {
    const at = args.indexOf(name);
    if (at >= 0) args.splice(at, 1);
    return at >= 0;
};
const option = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args.splice(at, 2)[1];
};
const canonical = flag('--canonical');
const dump = flag('--dump');
const workers = Number(option('--workers') ?? 4);
/** Set in a child process: which of the workers this is. */
const worker = option('--worker');
const unknown = args.find((arg) => arg.startsWith('--'));
if (unknown) throw new Error(`no option ${unknown}`);
if (!Number.isInteger(workers) || workers < 1) throw new Error('--workers must be at least 1');

const files = args.length
    ? args.map(toModulePath)
    : ['examples', 'test']
          .flatMap((directory) =>
              [
                  ...new Glob('**/*.{lm,fl}').scanSync({
                      cwd: join(root, directory),
                      onlyFiles: true,
                  }),
              ].map((path) => toModulePath(`${directory}/${path}`)),
          )
          .filter((path) => !path.includes('/node_modules/'))
          .sort();

/**
 * The path of the repository as it can be written in an id. An identity encodes the path of its
 * source, and one that holds another identity encodes that again.
 */
const rootSpellings = (() => {
    const spellings = [root];
    for (let i = 0; i < 3; i++)
        spellings.push(encodeURIComponent(spellings.at(-1)!).replaceAll('.', '%2E'));
    return spellings;
})();

/** JSON of `value` with nothing in it lost without a trace, and without where the repository is. */
function serialize(value: unknown): string {
    const text =
        JSON.stringify(value, (_key, child: unknown) => {
            if (typeof child === 'number')
                return Number.isFinite(child) && !Object.is(child, -0)
                    ? child
                    : { $number: Object.is(child, -0) ? '-0' : String(child) };
            if (typeof child === 'bigint') return { $bigint: String(child) };
            if (typeof child === 'function') throw new Error('a function in the checked output');
            if (child instanceof Map) return { $map: [...child] };
            if (child instanceof Set) return { $set: [...child] };
            return child;
        }) ?? 'undefined';
    return rootSpellings.reduce((found, spelling) => found.replaceAll(spelling, '<root>'), text);
}

/** `label=count:hash` of `values`, each serialized on its own. */
function digest(label: string, count: number, values: Iterable<unknown>): string {
    const hash = createHash('sha256');
    for (const value of values) {
        const text = serialize(value);
        if (dump) console.log(`${label} ${text}`);
        hash.update(text).update('\n');
    }
    return `${label}=${count}:${hash.digest('hex').slice(0, 16)}`;
}

const diagnosticsOf = (error: unknown): unknown[] =>
    error instanceof CompileError
        ? [...error.diagnostics]
        : [{ thrown: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }];

function settle(definition: AnalysisDefinition): AnalysisDefinition {
    if (!canonical || !isElaboration(definition)) return definition;
    // A copy, since one that is marked as canonical already, as the bundled libraries' are, is
    // otherwise returned with whatever numbers it has.
    return canonicalElaboration({ ...definition });
}

/**
 * `definition` as it is hashed. One whose body was not checked holds its scheme as the solver has
 * it, whose variables are numbered by counters that every file checked before it advanced.
 */
const shown = (definition: AnalysisDefinition): unknown =>
    isElaboration(definition) ? definition : renumbered(definition);

function attempt<T>(run: () => T): { value: T } | { error: unknown } {
    try {
        return { value: run() };
    } catch (error) {
        return { error };
    }
}

/** What a checked program is, as one group of a line. */
function describeProgram(checked: CheckedProgram): string {
    const elaborations = checked.elaborations.map(settle);
    const lowering = attempt(() => lowerCheckedProgram({ ...checked, elaborations }));
    const lowered =
        'value' in lowering
            ? digest('lowered', lowering.value.units.length, parts(lowering.value))
            : digest('lowered', 0, diagnosticsOf(lowering.error));
    // A test holds every definition of its file, and then its body, which is all it adds.
    const tests = [...checked.analyses.values()].flatMap((analysis) =>
        analysis.tests.flatMap((test) => {
            if ('rejects' in test) return [];
            const body = settle(test.elaborations.at(-1)!);
            const unit = attempt(() => {
                const imports = new Map<string, IRScheme>();
                mergeImports(imports, [...checked.imports, ...test.imports], 'test IR');
                return lowerTypedUnit(body, [...imports.values()]);
            });
            return [
                test.name,
                shown(body),
                'value' in unit ? unit.value : diagnosticsOf(unit.error),
            ] as const;
        }),
    );
    return [
        digest('elaborations', elaborations.length, elaborations.map(shown)),
        lowered,
        digest('tests', tests.length / 3, tests),
        digest('diagnostics', checked.diagnostics.length, checked.diagnostics),
    ].join(' ');
}

/** A lowered program in pieces, so that no piece of text is the size of the whole. */
function* parts({ units, ...rest }: ReturnType<typeof lowerCheckedProgram>): Iterable<unknown> {
    yield* units;
    yield rest;
}

const describeFailure = (error: unknown): string => {
    const found = diagnosticsOf(error);
    return `failed ${digest('diagnostics', found.length, found)}`;
};

/** Each different program that `path` gives, or the diagnostics it fails with. */
function describeFile(path: string): string {
    const file = `${root}/${path}`;
    const text = readFileSync(file, 'utf8');
    const pure = path.startsWith('examples/pure/');
    const common = { pure, typeErrors: 'defer' as const };
    const bundled = usesDefaultPlatform(text, true);
    // A module has no entry, so it is not an application of the platform it is checked with.
    if (bundled && typeIdentifier.test(basename(path).replace(/\..*$/, ''))) {
        const source = { id: file, path: file };
        const options = {
            ...common,
            source,
            host: createFilesystemModuleHost(),
            platform: defaultPlatformSelection(),
        };
        const checked = attempt(() =>
            analyzeProgram(programSource(text, options), splitOptions(options)),
        );
        return 'value' in checked ? describeProgram(checked.value) : describeFailure(checked.error);
    }
    const profiles = bundled ? [] : (platformApplicationAdapters(file, text)?.profiles ?? []);
    const targets = profiles.length ? profiles.map(targetForProfile) : ['native'];
    const outcomes = attempt(() =>
        checkProjectTargets(
            {
                ...common,
                file,
                text,
                sourceId: file,
                defaultPlatform: bundled,
                resolveTarget: contractCheckTarget,
            },
            targets,
        ),
    );
    if ('error' in outcomes) return describeFailure(outcomes.error);
    // Most adapters of an application share one program.
    const programs = new Map<CheckedProgram, string[]>();
    const failures = new Map<string, string[]>();
    outcomes.value.forEach((outcome, i) => {
        const target = targets[i]!;
        if ('error' in outcome) {
            const failure = describeFailure(outcome.error);
            failures.set(failure, [...(failures.get(failure) ?? []), target]);
        } else {
            const { checked } = outcome.value;
            programs.set(checked, [...(programs.get(checked) ?? []), target]);
        }
    });
    return [
        ...[...programs].map(([checked, names]) => `[${names}] ${describeProgram(checked)}`),
        ...[...failures].map(([failure, names]) => `[${names}] ${failure}`),
    ].join(' ');
}

if (worker !== undefined || dump) {
    files.forEach((path, i) => {
        if (worker === undefined || i % workers === Number(worker))
            console.log(`${path} ${describeFile(path)}`);
    });
} else {
    const outputs = await Promise.all(
        Array.from({ length: workers }, async (_, i) => {
            const child = Bun.spawn({
                cmd: [
                    process.execPath,
                    import.meta.path,
                    ...(canonical ? ['--canonical'] : []),
                    '--workers',
                    String(workers),
                    '--worker',
                    String(i),
                    ...args,
                ],
                stdout: 'pipe',
                stderr: 'inherit',
            });
            const output = await new Response(child.stdout).text();
            const status = await child.exited;
            if (status !== 0) throw new Error(`worker ${i} failed with status ${status}`);
            return output.trimEnd().split('\n');
        }),
    );
    for (let i = 0; i < files.length; i++)
        console.log(outputs[i % workers]![Math.floor(i / workers)]);
}
