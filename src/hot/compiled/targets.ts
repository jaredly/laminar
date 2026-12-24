/** The compiled targets that `run --hot-reload` can drive. */
import { CompileError } from '@/src/core/errors.ts';
import { cHotTarget } from './c.ts';
import type { CompiledHotTarget } from './target.ts';

const refuse = (message: string): never => {
    throw new CompileError('usage', 'usage', message);
};

export function compiledHotTarget(
    name: CompiledHotTarget['name'],
    options: { optimize?: boolean } = {},
): CompiledHotTarget {
    if (process.platform === 'win32')
        return refuse(`--hot-reload --target ${name} needs Linux or macOS`);
    // Phase 3 of docs/plans/hot-reload-compiled.md replaces this.
    if (name === 'go')
        return refuse('--hot-reload does not support --target go yet; use native or reference');
    return cHotTarget(options);
}
