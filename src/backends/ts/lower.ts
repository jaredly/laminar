import { verifyIR } from '@/src/verification.ts';
import { refuseTableLoops } from '@/src/typed-ir/place-semantics.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import type { EmitKind } from '@/src/emit-cache.ts';
import { assembleModule, lowerDefinitions, lowerEntry } from './lower/assemble.ts';
import { lowerExports } from './lower/exports.ts';
import { prepareModule, type TsLowered, type TsOptions } from './lower/module.ts';

export function lowerTs(program: TypedProgram, options: TsOptions = {}): TsLowered {
    refuseTableLoops(program.units, options.javascript ? 'JavaScript' : 'TypeScript');
    return lowerOptimizedTs(
        prepareProgram(program, options.optimization, options.optimizationMemo),
        options,
    );
}

/** Internal lowering consumes the explicit verified generic optimization stage. */
export function lowerOptimizedTs(optimized: OptimizedProgram, options: TsOptions = {}): TsLowered {
    const { emitCache, optimizationMemo, ...emitted } = options;
    if (!emitCache) return emitOptimizedTs(optimized, emitted);
    const text = emitCache.memo(
        tsKind,
        optimized,
        emitted,
        () => {
            const { code, castCount, suspending } = emitOptimizedTs(optimized, emitted);
            return { code, castCount, suspending };
        },
        optimizationMemo,
    );
    return { ...text, optimized };
}

const tsKind: EmitKind<Omit<TsLowered, 'optimized'>> = {
    domain: 'ts',
    size: (text) => text.code.length,
};

function emitOptimizedTs(optimized: OptimizedProgram, options: TsOptions): TsLowered {
    if (verifyIR) verifyOptimizedProgram(optimized);
    const m = prepareModule(optimized, options);
    const exported = lowerExports(m);
    const definitions = lowerDefinitions(m);
    const entry = lowerEntry(m);
    const code = assembleModule(m, { ...exported, definitions, entry });
    return { code, castCount: m.casts.count, suspending: m.suspending, optimized };
}
