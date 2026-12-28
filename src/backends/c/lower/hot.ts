/**
 * Hot reload in generated C: the statements a replaceable function starts with, and the table
 * of the program's replaceable functions. `../hot-runtime.ts` has the declarations and the
 * thread that loads new versions.
 */
import type { HotSlot, HotVersion } from '@/src/backend/hot.ts';
import type { ConcreteCode, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import type { CLowering } from './module.ts';

/**
 * Fixed names that the program's own must avoid, and what `hot.c` calls that no other program does:
 * a function of the program called `read` would be the one that it gets.
 */
export const hotReserved = [
    'lm_hot_fn',
    'lm_hot_table',
    'lm_hot_count',
    'lm_hot_current',
    'lm_hot_own',
    'lm_hot_cell',
    'lm_hot_module',
    'lm_hot_next',
    ...['close', 'dlerror', 'dlopen', 'dlsym', 'fcntl', 'read', 'sigfillset', 'write'],
    ...[
        'attr_destroy',
        'attr_init',
        'attr_setdetachstate',
        'attr_setstacksize',
        'create',
        'sigmask',
    ].map((name) => `pthread_${name}`),
];

/** The version being emitted, and the slot of each replaceable code. */
export type CHot = { version: HotVersion; slots: ReadonlyMap<string, HotSlot> };

export const startHot = (version: HotVersion, program: ConcreteProgram): CHot => ({
    version,
    slots: version.assign(program),
});

/**
 * What a replaceable function does first: if the current table has another function in its
 * slot, it returns that function's result for the same arguments. Nothing if the code has no
 * slot. A block of its own keeps its local apart from the body's.
 */
export function forwardToCurrent(low: CLowering, hot: CHot, c: ConcreteCode): Statement[] {
    const slot = hot.slots.get(c.id);
    if (!slot) return [];
    const { abis, bodies, codes, use } = low.names;
    const cell = hot.version.module ? 'lm_hot_cell' : '&lm_hot_current';
    const given = ['environment', ...bodies.get(c.id)!.parameterNames].join(', ');
    return [
        '{',
        `    lm_hot_fn lm_hot_next = atomic_load_explicit(${cell}, memory_order_acquire)[${slot.index}];`,
        `    if (lm_hot_next != (lm_hot_fn)${codes.get(c.id)!}) return ((${use(abis.get(c.abi)!)})lm_hot_next)(${given});`,
        '}',
    ];
}

/**
 * The unit with its table, which has the functions that were kept. The table comes last, so
 * that it keeps nothing itself. The host's names are for `hot.c`. A module's are its own, and
 * until it is told of the host's current table it uses its own one, since its constants are
 * built by its own functions as it loads.
 */
export function withHotTable(low: CLowering, hot: CHot, unit: TranslationUnit): TranslationUnit {
    const { version, slots } = hot;
    const kept = new Set(unit.functions.map((f) => f.name));
    const filled = [...slots].filter(([code]) => kept.has(low.names.codes.get(code)!));
    version.claim(filled.map(([, slot]) => slot));
    // C has no empty array.
    const count = Math.max(version.slots.size, 1);
    const entries = filled.map(
        ([code, { index }]) => `    [${index}] = (lm_hot_fn)${low.names.codes.get(code)!},`,
    );
    const table = [
        `lm_hot_fn lm_hot_table[${count}] = {`,
        ...(entries.length ? entries : ['    0']),
        '};',
    ];
    const declarations = version.module
        ? [
              `static ${table.join('\n')}`,
              'static _Atomic(lm_hot_fn *) lm_hot_own = lm_hot_table;',
              'static _Atomic(lm_hot_fn *) *lm_hot_cell = &lm_hot_own;',
          ]
        : [
              table.join('\n'),
              `const size_t lm_hot_count = ${count};`,
              '_Atomic(lm_hot_fn *) lm_hot_current = lm_hot_table;',
          ];
    return {
        ...unit,
        declarations: [...unit.declarations, ...declarations],
        functions: version.module ? [...unit.functions, moduleEntry(count)] : unit.functions,
    };
}

/** What the host calls once a module is loaded: it gives the module's table. */
const moduleEntry = (count: number): TranslationUnit['functions'][number] => ({
    name: 'lm_hot_module',
    signature:
        '__attribute__((visibility("default"))) lm_hot_fn *lm_hot_module(_Atomic(lm_hot_fn *) *current, size_t *count)',
    body: ['lm_hot_cell = current;', `*count = ${count};`, 'return lm_hot_table;'],
});
