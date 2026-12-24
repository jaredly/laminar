/** Hot reload of Go programs: the host is an executable, and each version a plugin. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
    GO_ENVIRONMENT_DEFAULTS,
    goAssemblyDriver,
    invokeGo,
    type GoBuildVariant,
} from '@/src/backends/go/assembly.ts';
import { withBindingsImport } from '@/src/backends/go/hot-runtime.ts';
import { write } from '@/src/backend/boundary-assemble.ts';
import { sanitizeEnvironment, type ResolvedToolchain } from '@/src/boundary/assemble/toolchain.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { CompileError } from '@/src/core/errors.ts';
import { checkBuild, resolveToolchain } from './toolchain.ts';
import type { CompiledHotTarget } from './target.ts';

/**
 * What a plugin and its host are both built with. Loading one needs cgo, which ordinary builds
 * go without: the tags keep the packages that have a cgo version on the one those use.
 */
const sharedFlags = ['-tags=netgo,osusergo'];

/** `hot.go` uses the package `weak` and `runtime.AddCleanup`, which came with Go 1.24. */
const oldestGo = 24;

/**
 * Whether the Go in use can build a program for hot reload. Plugins are loaded with the C
 * library, so building either part needs a C compiler.
 */
function requireTools(go: ResolvedToolchain, env: NodeJS.ProcessEnv): void {
    const asked = spawnSync(go.compiler, ['env', 'GOVERSION', 'CC'], { env, encoding: 'utf8' });
    const [version = '', command = 'cc'] = (asked.stdout ?? '').trim().split('\n');
    // A development build has no such version, and is taken to be new enough.
    const minor = /^go1\.(\d+)/.exec(version)?.[1];
    if (minor && Number(minor) < oldestGo)
        throw new CompileError(
            'build',
            'assembly/toolchain-unavailable',
            `--hot-reload --target go needs Go 1.${oldestGo} or later, and "${go.compiler}" is ${version}`,
        );
    // It may come with flags of its own.
    const [program, ...flags] = command.split(/\s+/);
    if (spawnSync(program!, [...flags, '--version'], { env }).status === 0) return;
    throw new CompileError(
        'build',
        'assembly/toolchain-unavailable',
        `--hot-reload --target go needs cgo and a C compiler, and Go's, "${command}", does not run; install one, or name another in CC`,
    );
}

/** Where the Go module of the platform is staged. */
function moduleRoot({ recipe }: EmittedBoundary): string {
    if (recipe.profile !== 'go-native') throw Error('A Go hot target got another recipe');
    return recipe.module;
}

/** The import path of a Go module, from its go.mod. */
function modulePath(directory: string): string {
    const text = readFileSync(join(directory, 'go.mod'), 'utf8');
    return /^\s*module\s+["`]?([^\s"`]+)/m.exec(text)![1]!;
}

export function goHotTarget(): CompiledHotTarget {
    const { env } = sanitizeEnvironment(undefined, {
        ...GO_ENVIRONMENT_DEFAULTS,
        CGO_ENABLED: '1',
    });
    // Modules are built with the toolchain of the host that loads them.
    let toolchain: ResolvedToolchain;
    const compile = (emitted: EmittedBoundary, stage: string, variant: GoBuildVariant): string => {
        const vendored = existsSync(join(stage, moduleRoot(emitted), 'vendor/modules.txt'));
        const flags = [...sharedFlags, ...(variant.flags ?? [])];
        checkBuild(invokeGo(emitted, toolchain, env, stage, vendored, { ...variant, flags }));
        return join(stage, variant.output ?? emitted.recipe.executable);
    };
    return {
        name: 'go',
        buildHost(emitted, directory) {
            toolchain = resolveToolchain(emitted, goAssemblyDriver, env);
            requireTools(toolchain, env);
            return compile(emitted, directory, {});
        },
        /** Only the program is new. It uses the bindings package that the host was built with. */
        buildModule(emitted, { host, directory }) {
            const root = moduleRoot(emitted);
            // The platform's own packages cannot be in this directory.
            const inModule = posix.join('laminar_generated', directory);
            const program = emitted.files.find(({ role }) => role === 'source')!;
            const text = withBindingsImport(program.text!, modulePath(join(host, root)));
            write(host, posix.join(root, inModule, 'program.go'), Buffer.from(text));
            return compile(emitted, host, {
                package: inModule,
                output: posix.join(root, inModule, 'module.so'),
                flags: ['-buildmode=plugin'],
            });
        },
        // The Go runtime catches every signal, so the process itself does not show it.
        handlesSignals: (executable) => readFileSync(executable).includes('os/signal.Notify'),
    };
}
