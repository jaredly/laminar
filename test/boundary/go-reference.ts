// What the tests of ABI 3 on Go share: a platform around a program, its files, and Go hosts that
// are packages of their own beside the generated one.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { emitBoundary, type EmitOptions } from '@/src/boundary/index.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { goNativeTarget } from './helpers.ts';

export type Program = {
    /** The application, without its `main`. */
    app: string;
    exports: readonly string[];
    /** The one module of the platform. */
    module?: readonly [name: string, text: string];
    /** More of the adapter. */
    adapter?: Readonly<Record<string, unknown>>;
    typeErrors?: 'strict' | 'defer';
};

/** Validates a program on a platform of ABI 3 whose `exports` are its entries. */
export function validate({
    app,
    exports,
    module: [name, text] = ['Empty', 'type Empty = {}\n'],
    adapter = {},
    typeErrors = 'strict',
}: Program) {
    const unit = (path: string, contents: string) => ({ id: path, path, text: contents });
    return preparePlatformProject({
        root: unit('/app/main.lm', `app { pf: platform "./pf" }\n${app}\nfn main() { 0 }\n`),
        contract: unit(
            '/app/pf/platform.lm',
            `platform "local:reference"\nrequires {\n    main :: () => Int\n}\nexposes [${name}]\n`,
        ),
        config: unit(
            '/app/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:reference',
                adapters: {
                    'go-native': { abiVersion: 3, entryPolicy: 'repeatable', ...adapter },
                },
            }),
        ),
        host: new MemoryModuleHost({ [`/app/pf/${name}.lm`]: text }),
        modules: [name],
        exports: [...exports],
        profile: 'go-native',
        target: goNativeTarget,
        typeErrors,
    }).validate();
}

export function boundaryOf(program: Program) {
    const result = validate(program);
    if (!result.ok) throw Error(result.diagnostics.map((d) => d.message).join('\n'));
    return result.value;
}
export const emit = (program: Program, options: EmitOptions = {}) =>
    emitBoundary(boundaryOf(program), defaultBoundaryTargets, options);
/** The generated files. */
export const emitted = (program: Program, options?: EmitOptions): Record<string, string> =>
    Object.fromEntries(emit(program, options).files.map((file) => [file.path, file.text]));

export const BINDINGS = 'laminar_generated/bindings/bindings.go';
export const PROGRAM = 'laminar_generated/bindings/program.go';

const roots: string[] = [];
/** Removes every directory that `stage` made. */
export const removeStages = (): void => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
};
/** A new directory with `files`. */
export function stage(files: Readonly<Record<string, string>>): string {
    const root = mkdtempSync(join(tmpdir(), 'go-reference-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
        const path = join(root, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
    }
    return root;
}

export const run = (cwd: string, command: string, args: readonly string[], cgo = false) =>
    spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        env: {
            ...process.env,
            GOWORK: 'off',
            GOFLAGS: '',
            GOPROXY: 'off',
            GOSUMDB: 'off',
            CGO_ENABLED: cgo ? '1' : '0',
            GOTOOLCHAIN: 'local',
            // The race detector would wait a second for late reports.
            GORACE: 'atexit_sleep_ms=50',
        },
    });
export function checked(
    cwd: string,
    command: string,
    args: readonly string[],
    cgo?: boolean,
): string {
    const out = run(cwd, command, args, cgo);
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}

/**
 * Builds `host`, the text of a `main` package, with the program. Gives the directory of `host`.
 * `race` is for the race detector, which needs a C compiler. `endless` says that a function of the
 * program never returns, which leaves its `return` unreachable.
 */
export function build(
    files: Readonly<Record<string, string>>,
    host: string,
    { race = false, endless = false } = {},
): string {
    const root = stage({ ...files, 'go.mod': 'module host\n\ngo 1.24\n', 'main.go': host });
    checked(root, 'go', ['vet', ...(endless ? ['-unreachable=false'] : []), './...']);
    checked(root, 'go', ['build', ...(race ? ['-race'] : []), '-o', 'host', '.'], race);
    return root;
}
