/** Hot reload of C programs: the host is an executable, and each version a shared object. */
import type { AssemblyDiagnostic } from '@/src/backend/boundary-assemble.ts';
import { cAssemblyDriver, invokeC, type CFlagOptions } from '@/src/backends/c/assembly.ts';
import { hotHostFlags, hotModuleFlags } from '@/src/backends/c/hot-runtime.ts';
import {
    localToolchainResolver,
    sanitizeEnvironment,
    ToolchainError,
    type ResolvedToolchain,
} from '@/src/boundary/assemble/toolchain.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { CompileError } from '@/src/core/errors.ts';
import { join } from 'node:path';
import { placePath, writeEmitted, type CompiledHotTarget } from './target.ts';

/** The compiler, and the libraries that the platform asks for. */
function resolveToolchain(emitted: EmittedBoundary, environment: NodeJS.ProcessEnv) {
    const { recipe, profile, target } = emitted;
    try {
        return localToolchainResolver({
            profile,
            target,
            environment,
            driver: cAssemblyDriver,
            pkgConfig: recipe.profile === 'c-native' ? recipe.pkgConfig : undefined,
        });
    } catch (error) {
        if (!(error instanceof ToolchainError)) throw error;
        const code = error.code ?? 'assembly/toolchain-unavailable';
        throw new CompileError('build', code, error.message);
    }
}

function check(problem: AssemblyDiagnostic | undefined): void {
    if (problem) throw new CompileError('build', 'assembly', `${problem.code}: ${problem.message}`);
}

/** Without `optimize`, programs are built as `run --target native` builds them. */
export function cHotTarget({ optimize = false } = {}): CompiledHotTarget {
    const options: CFlagOptions = { optimization: optimize ? 2 : 0 };
    const { env } = sanitizeEnvironment(undefined);
    // Modules are built with the toolchain of the host that loads them.
    let toolchain: ResolvedToolchain;
    const compile = (
        emitted: EmittedBoundary,
        directory: string,
        output: string,
        flags: readonly string[],
    ): string => {
        check(invokeC(emitted, toolchain, env, directory, options, { output, flags }));
        return join(directory, output);
    };
    return {
        name: 'native',
        buildHost(emitted, directory) {
            toolchain = resolveToolchain(emitted, env);
            return compile(emitted, directory, emitted.recipe.executable, hotHostFlags);
        },
        buildModule(emitted, place) {
            const directory = placePath(place);
            writeEmitted(emitted, directory);
            return compile(emitted, directory, 'module.so', hotModuleFlags(process.platform));
        },
    };
}
