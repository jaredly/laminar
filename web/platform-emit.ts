// Native source for a bundled-platform application. The playground has no toolchain and no
// authored host code, so this is the boundary emitter's text only: the generated program and its
// bindings, labeled by their paths relative to the host module.
import { isReferenceAbi, type BoundaryProfile } from '../src/boundary/types.ts';
import { emitCBoundarySource, emitCReferenceSource } from '../src/backends/c/boundary.ts';
import { emitGoBoundarySource, emitGoReferenceSource } from '../src/backends/go/boundary.ts';
import { CompileError } from '../src/frontend.ts';
import type { CheckOptions } from '../src/check-options.ts';
import type { OptimizedProgram } from '../src/optimized-ir/optimized-ir.ts';
import type { ConcreteProgram } from '../src/concrete-ir/concrete-ir.ts';
import {
    playgroundMainPath,
    prepareBundledPlatform,
    selectedBundledPlatform,
} from './bundled-platforms.ts';
import type { Backend } from './backends.ts';

/** The boundary profile each text-emitting playground backend selects. */
const profiles: Partial<Record<Backend, BoundaryProfile>> = {
    c: 'c-native',
    go: 'go-native',
};

export type PlatformEmission = {
    code: string;
    optimized: OptimizedProgram;
    concrete: ConcreteProgram;
};

const banner = (comment: string, file: string, text: string) =>
    `${comment} ==== ${file} ====${comment === '/*' ? ' */' : ''}\n${text.trimEnd()}\n`;

/**
 * Emit the C or Go source of the bundled-platform application in `source` for `backend`. The
 * adapter is selected as `prepareProject` does, so a platform with no adapter for the backend's
 * profile fails with the same diagnostic as the CLI.
 */
export function emitPlatformSource(
    source: string,
    backend: Backend,
    options: Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'> & {
        /** The document's authored virtual path; defaults to `/playground/main.lm`. */
        path?: string;
    } = {},
): PlatformEmission {
    const profile = profiles[backend];
    const { path = playgroundMainPath, ...prepare } = options;
    const bundled = selectedBundledPlatform(source, path);
    if (!profile || bundled === undefined)
        throw new CompileError(
            'backend',
            'unsupported-platform',
            `${backend} cannot emit a platform application here`,
        );
    const project = prepareBundledPlatform({ id: path, path, text: source }, bundled, {
        ...prepare,
        profile,
    });
    const validated = project.validate();
    if (!validated.ok)
        throw new CompileError(
            'build',
            'boundary',
            validated.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
        );
    const generation = { optimization: { optimize: false } };
    const reference = isReferenceAbi(validated.value.abiVersion);
    if (profile === 'go-native') {
        const go = (reference ? emitGoReferenceSource : emitGoBoundarySource)(
            validated.value,
            generation,
        );
        return {
            code:
                banner('//', 'laminar_generated/bindings/bindings.go', go.bindings) +
                '\n' +
                banner('//', 'laminar_generated/bindings/program.go', go.program),
            optimized: go.optimized,
            concrete: go.concrete,
        };
    }
    const c = (reference ? emitCReferenceSource : emitCBoundarySource)(validated.value, generation);
    return {
        code: [
            banner('/*', 'laminar_generated/bindings.h', c.header),
            banner('/*', 'laminar_generated/bindings_internal.h', c.internalHeader),
            banner('/*', 'laminar_generated/bindings.c', c.bindings),
            banner('/*', 'laminar_generated/program.c', c.program),
        ].join('\n'),
        optimized: c.optimized,
        concrete: c.concrete,
    };
}
