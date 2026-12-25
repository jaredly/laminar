import { Declaration } from '@/src/backend/reachable.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { TranslationUnit } from '../syntax.ts';
import { countersLoaded, countersVariable } from './counters.ts';
import type { CLowering } from './module.ts';

/**
 * A constant's code, and the names of the function that reads it, the one that builds it, and the
 * variable that keeps it.
 */
export type Constant = {
    code: ConcreteProgram['code'][number];
    reader: string;
    build: string;
    pool: string;
};

/**
 * The code of each constant (`IRUnit.constant`). Its function builds the value, which is
 * built once, when the program is loaded, into storage that is never released: a read gives
 * one more reference to it, as a shared read of any value does, and its holders' drops
 * balance that and leave the loader's own reference. Everything the builder allocates is
 * made apart from the heap's accounting (`lm_permanent`) and with a count no holder can
 * bring to zero, so nothing ever frees it, nor reuses it in place, nor counts it as a leak,
 * and no instance of a host owns it.
 */
export function declareConstants(low: CLowering): Map<string, Constant> {
    const { program } = low.layouts;
    const { codes, refs, type } = low.names;
    const { declarations } = low.registry;
    const constantUnits = new Set(
        program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    const constantCodes = program.code.filter(
        (c) => c.function !== undefined && constantUnits.has(c.unit) && !c.parameters.length,
    );
    const constants = new Map(
        constantCodes.map((c) => {
            const name = codes.get(c.id)!;
            return [
                c.id,
                {
                    code: c,
                    reader: name,
                    build: low.names.package.unique(`${name}_build`),
                    pool: low.names.package.unique(`${name}_pool`),
                },
            ] as const;
        }),
    );
    // Each constant's storage is a variable of its own, set by the loader.
    for (const kept of constants.values())
        refs.within(kept.pool, () => {
            declarations.push(
                new Declaration(kept.pool, `static ${type(kept.code.body.layout)} ${kept.pool};`),
            );
        });
    return constants;
}

/**
 * The loader builds the constants that something reachable reads, before anything runs: at
 * load, when no instance is current and no thread has started. It runs the builders once.
 */
export function constantLoader(
    low: CLowering,
    constants: ReadonlyMap<string, Constant>,
): TranslationUnit['functions'] {
    const { refs, use } = low.names;
    const live = low.registry.retained();
    const loaded = [...constants.values()].filter((p) => live.has(p.reader));
    if (!loaded.length) return [];
    refs.within('lm_load_constants', () => {
        use('lm_permanent');
        if (low.counters) use(countersVariable);
        for (const p of loaded) {
            use(p.build);
            use(p.pool);
        }
    });
    use('lm_load_constants');
    return [
        {
            name: 'lm_load_constants',
            signature: '__attribute__((constructor)) static void lm_load_constants(void)',
            body: [
                'lm_permanent = 1;',
                ...loaded.map((p) => `${p.pool} = ${p.build}(NULL);`),
                'lm_permanent = 0;',
                ...(low.counters ? countersLoaded : []),
            ],
        },
    ];
}
