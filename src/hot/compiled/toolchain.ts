/** What the compiled hot targets share: finding a toolchain, and saying what it failed at. */
import type { AssemblyDiagnostic, AssemblyDriver } from '@/src/backend/boundary-assemble.ts';
import {
    localToolchainResolver,
    ToolchainError,
    type ResolvedToolchain,
} from '@/src/boundary/assemble/toolchain.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { CompileError } from '@/src/core/errors.ts';

/** The compiler, and the libraries that the platform asks for. */
export function resolveToolchain(
    { profile, recipe, target }: EmittedBoundary,
    driver: AssemblyDriver,
    environment: NodeJS.ProcessEnv,
): ResolvedToolchain {
    const pkgConfig = recipe.profile === 'c-native' ? recipe.pkgConfig : undefined;
    // Only c-native links through pkg-config; c-android uses prepared androidLibraries.
    try {
        return localToolchainResolver({ profile, target, environment, driver, pkgConfig });
    } catch (error) {
        if (!(error instanceof ToolchainError)) throw error;
        const code = error.code ?? 'assembly/toolchain-unavailable';
        throw new CompileError('build', code, error.message);
    }
}

export function checkBuild(problem: AssemblyDiagnostic | undefined): void {
    if (problem) throw new CompileError('build', 'assembly', `${problem.code}: ${problem.message}`);
}
