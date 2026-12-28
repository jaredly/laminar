/** Hot reload of C programs: the host is an executable, and each version a shared object. */
import { cAssemblyDriver, invokeC, type CFlagOptions } from '@/src/backends/c/assembly.ts';
import { hotHostFlags, hotModuleFlags } from '@/src/backends/c/hot-runtime.ts';
import { sanitizeEnvironment, type ResolvedToolchain } from '@/src/boundary/assemble/toolchain.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { join } from 'node:path';
import { checkBuild, resolveToolchain } from './toolchain.ts';
import { placePath, writeEmitted, type CompiledHotTarget } from './target.ts';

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
        checkBuild(invokeC(emitted, toolchain, env, directory, options, { output, flags }));
        return join(directory, output);
    };
    return {
        name: 'native',
        buildHost(emitted, directory) {
            toolchain = resolveToolchain(emitted, cAssemblyDriver, env);
            return compile(emitted, directory, emitted.recipe.executable, hotHostFlags);
        },
        buildModule(emitted, place) {
            const directory = placePath(place);
            writeEmitted(emitted, directory);
            return compile(emitted, directory, 'module.so', hotModuleFlags(process.platform));
        },
    };
}
