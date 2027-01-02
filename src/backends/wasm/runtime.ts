import { MAX_BRIDGE_FRAME_BYTES } from './bridge.ts';
import {
    lensDescriptor,
    stringBox,
    unionBox,
    unionStepContext,
    wasmHeaderBytes,
    wasmScalarSize,
} from './layout.ts';
import {
    call,
    func,
    get,
    i32,
    i64,
    iff,
    ins,
    set,
    type Instruction as I,
    type WasmFunction,
    type WasmModule,
} from './syntax.ts';
/** Descriptor kind of a transparent borrow: reads and writes delegate to its target. */
export const transparentLensKind = 5;
/** Name of the internal helper that canonicalizes a transparent borrow's target. */
export const reborrowTargetName = 'reborrow_target';
export const op = (name: string, ...args: I[]) => ins(name, args);
export const load = (address: I, offset = 0) => ins('i32.load', [address], offset);
export const store = (address: I, value: I, offset = 0) =>
    ins('i32.store', [address, value], offset);
export const add = (a: I, b: I) => op('i32.add', a, b);
export const at = (base: I, index: number) => add(base, i32(index * 4));
export const global = (name: string) => ins('global.get', [], name);
export const globalSet = (name: string, value: I) => ins('global.set', [value], name);
export const drop = (value: I) => op('drop', value);
export const ret = (value: I) => op('return', value);
export const trap = (code: number): I[] => [call('trap', i32(code)), ins('unreachable')];
/**
 * Adds any named runtime helpers missing from a module. Pruning omits unreachable helpers from a
 * lowered program; tests that inspect or drive a helper directly use this to restore it.
 */
export function ensureRuntimeFunctions(module: WasmModule, names: readonly string[]): void {
    const existing = new Set(module.functions.map((fn) => fn.name));
    const missing = names.filter((name) => !existing.has(name));
    if (!missing.length) return;
    const temporary: WasmModule = { ...module, functions: [] };
    runtime(temporary);
    for (const fn of temporary.functions) if (missing.includes(fn.name)) module.functions.push(fn);
}

/** Starts a pass over the next element of a list: see `listStep`. */
export const listStepName = 'list_step';

/** The address of the `n`th word from `base`. */
const word = (base: I, n: I): I => add(base, op('i32.mul', n, i32(4)));

/**
 * A loop over the parts of the tuple lens in the locals `target` and `n`, as the fields of the
 * record that the whole tuple reads and writes. `meta` is 0 where every field is a word reference,
 * and otherwise the address of one access code per field (see `fieldAccessCode`). `body` runs with
 * the part's lens in `part` and the field's address, from `base`, in `addr`.
 */
const overParts = (base: string, body: I[]): I => ({
    op: 'block',
    immediate: 'done',
    args: [],
    then: [
        {
            op: 'loop',
            immediate: 'again',
            args: [],
            then: [
                ins('br_if', [op('i32.ge_u', get('k'), get('n'))], 'done'),
                set('access', i32(0)),
                iff(get('meta'), [set('access', load(word(get('meta'), get('k'))))]),
                // A field is aligned to its size: 1 for a byte, 8 for i64 and f64, 4 otherwise.
                set('size', i32(4)),
                iff(op('i32.eq', get('access'), i32(2)), [set('size', i32(1))]),
                iff(op('i32.ge_u', get('access'), i32(3)), [set('size', i32(8))]),
                set(
                    'offset',
                    op(
                        'i32.and',
                        add(get('offset'), op('i32.sub', get('size'), i32(1))),
                        op('i32.sub', i32(0), get('size')),
                    ),
                ),
                set('addr', add(get(base), get('offset'))),
                set('part', load(word(get('target'), get('k')))),
                ...body,
                set('offset', add(get('offset'), get('size'))),
                set('k', add(get('k'), i32(1))),
                ins('br', [], 'again'),
            ],
        },
    ],
});

/** The address of the `n`th part of the tuple lens `lens`. */
const partOf = (lens: I, n: I): I =>
    add(load(lens, lensDescriptor.fields.target), op('i32.mul', n, i32(4)));

/**
 * Returns the field value at `address`: a word reference is loaded directly; an inline scalar
 * access (1 i32, 2 u8, 3 i64, 4 f64) is boxed into a fresh eight-byte scalar box.
 */
function returnFieldValue(address: string, access: string, result: string): I[] {
    return [
        iff(op('i32.eqz', get(access)), [ret(load(get(address)))]),
        ...boxFieldValue(address, access, result),
        ret(get(result)),
    ];
}

/** Copies the inline scalar at `address` into a fresh scalar box in `result`. */
function boxFieldValue(address: string, access: string, result: string): I[] {
    return [
        set(result, call('allocate', i32(wasmScalarSize))),
        iff(op('i32.eq', get(access), i32(1)), [
            store(get(result), ins('i32.load', [get(address)])),
        ]),
        iff(op('i32.eq', get(access), i32(2)), [
            store(get(result), ins('i32.load8_u', [get(address)])),
        ]),
        iff(op('i32.eq', get(access), i32(3)), [
            ins('i64.store', [get(result), ins('i64.load', [get(address)])]),
        ]),
        iff(op('i32.eq', get(access), i32(4)), [
            ins('f64.store', [get(result), ins('f64.load', [get(address)])]),
        ]),
    ];
}

/** Stores the scalar or reference in box `source` into the field at `address`. */
function storeFieldValue(address: string, source: string, access: string): I[] {
    return [
        iff(op('i32.eqz', get(access)), [store(get(address), get(source))]),
        iff(op('i32.eq', get(access), i32(1)), [
            ins('i32.store', [get(address), ins('i32.load', [get(source)])]),
        ]),
        iff(op('i32.eq', get(access), i32(2)), [
            ins('i32.store8', [get(address), ins('i32.load', [get(source)])]),
        ]),
        iff(op('i32.eq', get(access), i32(3)), [
            ins('i64.store', [get(address), ins('i64.load', [get(source)])]),
        ]),
        iff(op('i32.eq', get(access), i32(4)), [
            ins('f64.store', [get(address), ins('f64.load', [get(source)])]),
        ]),
    ];
}

/**
 * For a projection (kind 2 or 6) of a tuple lens, `then` with the address of the part it names. Such
 * a projection is that part. To get or set the whole tuple for it would do the same to every other
 * part, and each of those may be a projection too, so the work would double at each level.
 *
 * Uses the locals `kind`, `target` and `n`, and leaves `target` past what only borrows or defers.
 */
const projectsPart = (then: (part: I) => I[]): I =>
    iff(op('i32.or', op('i32.eq', get('kind'), i32(2)), op('i32.eq', get('kind'), i32(6))), [
        {
            op: 'loop',
            immediate: 'through',
            args: [],
            then: [
                iff(op('i32.eq', op('i32.and', load(get('target')), i32(-2)), i32(4)), [
                    set('target', load(get('target'), 4)),
                    ins('br', [], 'through'),
                ]),
            ],
        },
        iff(op('i32.eq', load(get('target')), i32(1)), then(load(partOf(get('target'), get('n'))))),
    ]);

/**
 * `lens_place(lens)`: a lens on the same location that is a place in storage (kind 0), or is made of
 * parts (kinds 1 and 3). It borrows nothing, so it is not to be finished.
 *
 * A record or a union is changed where it is, so a projection of one is the address of its word for
 * as long as it is borrowed. That is what keeps a walk down a structure, which projects from a
 * projection at every step, from having to go back up through all of them each time.
 */
function lensPlace(): WasmFunction {
    const fn = func('lens_place', 1);
    fn.locals = ['kind', 'target', 'n', 'value', 'meta', 'access', 'offset', 'addr'].map(
        (name) => ({ name, type: 'i32' }),
    );
    fn.body = [
        set('kind', load(get('p0'), lensDescriptor.fields.kind)),
        iff(op('i32.or', op('i32.lt_u', get('kind'), i32(2)), op('i32.eq', get('kind'), i32(3))), [
            ret(get('p0')),
        ]),
        set('target', call('lens_place', load(get('p0'), lensDescriptor.fields.target))),
        iff(op('i32.eq', op('i32.and', get('kind'), i32(-2)), i32(4)), [ret(get('target'))]),
        set('n', load(get('p0'), lensDescriptor.fields.index)),
        iff(op('i32.eq', load(get('target')), i32(1)), [
            ret(call('lens_place', load(partOf(get('target'), get('n'))))),
        ]),
        // The only part of a constructor lens is its payload.
        iff(op('i32.eq', load(get('target')), i32(3)), [
            ret(call('lens_place', load(get('target'), lensDescriptor.fields.target))),
        ]),
        set('value', load(load(get('target'), lensDescriptor.fields.target))),
        set('meta', load(get('p0'), lensDescriptor.fields.context)),
        set('access', op('i32.and', get('meta'), i32(7))),
        set('offset', op('i32.shr_u', get('meta'), i32(3))),
        unionStep(),
        set('addr', add(get('value'), get('offset'))),
        ...newLens('value', 0, get('addr'), get('access')),
        get('value'),
    ];
    return fn;
}

/**
 * A union step into parts that are only reached through other projections is still part `n` of
 * them, so find the tuple lens and `then` with that part. The parts' record has their own field
 * layout, which the step does not know.
 */
const stepsIntoPart = (then: (part: I) => I[]): I =>
    iff(op('i32.eq', get('access'), i32(unionStepContext)), [
        set('value', call('lens_place', get('target'))),
        iff(op('i32.eq', load(get('value')), i32(1)), then(load(partOf(get('value'), get('n'))))),
    ]);

/** Resolves `unionStepContext` for the value at local `value`: see its comment. */
const unionStep = (): I =>
    iff(op('i32.eq', get('access'), i32(unionStepContext)), [
        set('offset', op('i32.mul', get('n'), i32(4))),
        iff(load(op('i32.sub', get('value'), i32(wasmHeaderBytes))), [
            set('offset', i32(unionBox.payload)),
        ]),
        set('access', i32(0)),
    ]);

/** Puts a new lens without a callback in `local`. `target` may not read that local. */
const newLens = (local: string, kind: number, target: I, context: I = i32(0)): I[] => [
    set(local, call('allocate', i32(lensDescriptor.size))),
    store(get(local), i32(kind), lensDescriptor.fields.kind),
    store(get(local), target, lensDescriptor.fields.target),
    store(get(local), i32(0), lensDescriptor.fields.index),
    store(get(local), i32(0), lensDescriptor.fields.callback),
    store(get(local), context, lensDescriptor.fields.context),
    store(get(local), i32(0), lensDescriptor.fields.done),
];

/**
 * `list_step(at, cons)`: a lens on the next element of a list, or zero at its end. `at` is
 * `[lens, cell]`: a lens on the rest of the list, or zero, and then the cell that starts it. `cons`
 * is the tag of a cell with an element.
 *
 * A lens on a list can be made of others, as `~[a, ...l]` is. What `lens_get` gives for one is a new
 * cell, and a write there would be lost, so such a lens lends its own parts.
 */
function listStep(): WasmFunction {
    // p2 is the head field offset, p3 its field access code, p4 the tail field offset.
    const fn = func(listStepName, 5);
    fn.locals = ['lens', 'cell', 'element'].map((name) => ({ name, type: 'i32' }));
    const at = get('p0'),
        cons = get('p1'),
        headOffset = get('p2'),
        headAccess = get('p3'),
        tailOffset = get('p4'),
        lens = get('lens'),
        cell = get('cell');
    fn.body = [
        set('cell', load(at, 4)),
        iff(load(at), [
            set('lens', call('lens_place', load(at))),
            iff(op('i32.eq', load(lens), i32(3)), [
                iff(op('i32.ne', load(lens, lensDescriptor.fields.index), cons), [ret(i32(0))]),
                set('lens', call('lens_place', load(lens, lensDescriptor.fields.target))),
                iff(op('i32.eq', load(lens), i32(1)), [
                    store(at, load(partOf(lens, i32(1)))),
                    set('lens', call('lens_place', load(partOf(lens, i32(0))))),
                    ...newLens('element', transparentLensKind, lens),
                    ret(get('element')),
                ]),
                // A lens on the pair as a whole.
                set('cell', load(load(lens, lensDescriptor.fields.target))),
                store(at, i32(0)),
                store(at, ins('i32.load', [add(cell, tailOffset)]), 4),
                ...newLens('element', 0, add(cell, headOffset), headAccess),
                ret(get('element')),
            ]),
            set('cell', load(load(lens, lensDescriptor.fields.target))),
            store(at, i32(0)),
        ]),
        iff(op('i32.ne', load(cell), cons), [ret(i32(0))]),
        set('cell', load(cell, unionBox.payload)),
        store(at, ins('i32.load', [add(cell, tailOffset)]), 4),
        ...newLens('element', 0, add(cell, headOffset), headAccess),
        get('element'),
    ];
    return fn;
}

/**
 * `utf8_invalid_at(bytes, length)`: the index of the first byte of the first ill-formed UTF-8
 * sequence, or -1. It agrees with `decodeUtf8` in `src/scalars.ts`.
 */
function utf8InvalidAt(): WasmFunction {
    const fn = func('utf8_invalid_at', 2);
    fn.locals = ['i', 'end', 'first', 'next', 'low', 'high'].map((name) => ({
        name,
        type: 'i32',
    }));
    const i = get('i'),
        first = get('first');
    const byte = (index: I): I => ins('i32.load8_u', [add(get('p0'), index)]);
    /** Narrows the second byte after the one lead byte that would allow too much. */
    const narrow = (lead: number, bound: string, value: number): I =>
        iff(op('i32.eq', first, i32(lead)), [set(bound, i32(value))]);
    fn.body = [
        {
            op: 'loop',
            immediate: 'sequence',
            args: [],
            then: [
                iff(op('i32.ge_u', i, get('p1')), [ret(i32(-1))]),
                set('first', byte(i)),
                iff(op('i32.lt_u', first, i32(0x80)), [
                    set('i', add(i, i32(1))),
                    ins('br', [], 'sequence'),
                ]),
                iff(
                    op(
                        'i32.or',
                        op('i32.lt_u', first, i32(0xc2)),
                        op('i32.gt_u', first, i32(0xf4)),
                    ),
                    [ret(i)],
                ),
                // `end` is past the sequence. The range of the second byte is what excludes
                // overlong forms, surrogates and values above U+10FFFF.
                set(
                    'end',
                    add(
                        add(i, i32(2)),
                        add(op('i32.ge_u', first, i32(0xe0)), op('i32.ge_u', first, i32(0xf0))),
                    ),
                ),
                iff(op('i32.gt_u', get('end'), get('p1')), [ret(i)]),
                set('low', i32(0x80)),
                set('high', i32(0xbf)),
                narrow(0xe0, 'low', 0xa0),
                narrow(0xed, 'high', 0x9f),
                narrow(0xf0, 'low', 0x90),
                narrow(0xf4, 'high', 0x8f),
                set('next', add(i, i32(1))),
                {
                    op: 'loop',
                    immediate: 'continuation',
                    args: [],
                    then: [
                        iff(
                            op(
                                'i32.or',
                                op('i32.lt_u', byte(get('next')), get('low')),
                                op('i32.gt_u', byte(get('next')), get('high')),
                            ),
                            [ret(i)],
                        ),
                        set('low', i32(0x80)),
                        set('high', i32(0xbf)),
                        set('next', add(get('next'), i32(1))),
                        ins('br_if', [op('i32.lt_u', get('next'), get('end'))], 'continuation'),
                    ],
                },
                set('i', get('end')),
                ins('br', [], 'sequence'),
            ],
        },
        ins('unreachable'),
    ];
    return fn;
}

export function runtime(module: WasmModule): void {
    // Boundary modules reserve a reusable scratch region at the top of linear memory. The heap
    // grows up from the arena start and the scratch region sits at the top, moving up when the
    // heap needs more pages. Pages are shared: an allocation must leave room for the scratch
    // capacity above the heap.
    const scratch = module.globals.some((entry) => entry.name === 'scratch_capacity');
    const maxBytes = module.memory.max * 65536;
    // An execution-scoped arena. Every pointer is aligned to eight bytes; address 8 is unit.
    const allocate = func('allocate', 1);
    const i32Locals = (names: readonly string[]) =>
        names.map((name) => ({ name, type: 'i32' as const }));
    allocate.locals = [
        ...i32Locals(['old', 'end', 'pages']),
        ...(scratch ? i32Locals(['oldBase', 'newBase']) : []),
    ];
    allocate.body = [
        set('old', global('heap')),
        iff(op('i32.gt_u', get('p0'), i32(maxBytes)), trap(1)),
        set('end', op('i32.and', add(add(get('old'), get('p0')), i32(15)), i32(-8))),
        ...(scratch
            ? [
                  iff(op('i32.lt_u', get('end'), get('old')), trap(1)),
                  iff(
                      op(
                          'i32.gt_u',
                          get('end'),
                          op('i32.sub', i32(maxBytes), global('scratch_capacity')),
                      ),
                      trap(1),
                  ),
                  set('oldBase', global('scratch_base')),
                  set(
                      'pages',
                      op(
                          'i32.shr_u',
                          add(add(get('end'), global('scratch_capacity')), i32(65535)),
                          i32(16),
                      ),
                  ),
              ]
            : [
                  iff(
                      op(
                          'i32.or',
                          op('i32.lt_u', get('end'), get('old')),
                          op('i32.gt_u', get('end'), i32(maxBytes)),
                      ),
                      trap(1),
                  ),
                  set('pages', op('i32.shr_u', add(get('end'), i32(65535)), i32(16))),
              ]),
        iff(op('i32.gt_u', get('pages'), ins('memory.size')), [
            iff(
                op(
                    'i32.eq',
                    ins('memory.grow', [op('i32.sub', get('pages'), ins('memory.size'))]),
                    i32(-1),
                ),
                trap(1),
            ),
        ]),
        ...(scratch
            ? [
                  iff(global('scratch_capacity'), [
                      set(
                          'newBase',
                          op(
                              'i32.sub',
                              op('i32.shl', ins('memory.size'), i32(16)),
                              global('scratch_capacity'),
                          ),
                      ),
                      iff(op('i32.ne', get('newBase'), get('oldBase')), [
                          call(
                              'relocate_scratch',
                              get('oldBase'),
                              get('newBase'),
                              op('i32.sub', global('scratch_cursor'), get('oldBase')),
                              global('scratch_capacity'),
                          ),
                      ]),
                  ]),
              ]
            : []),
        globalSet('heap', get('end')),
        store(get('old'), i32(0)),
        store(get('old'), i32(0), wasmHeaderBytes / 2),
        add(get('old'), i32(wasmHeaderBytes)),
    ];
    const lensGet = func('lens_get', 1),
        lensSet = func('lens_set', 2),
        lensFinish = func('lens_finish', 1);
    lensGet.locals = [
        'kind',
        'target',
        'n',
        'result',
        'k',
        'value',
        'meta',
        'access',
        'offset',
        'addr',
        'size',
        'part',
    ].map((name) => ({ name, type: 'i32' }));
    lensGet.body = [
        set('kind', load(get('p0'), lensDescriptor.fields.kind)),
        set('target', load(get('p0'), lensDescriptor.fields.target)),
        set('n', load(get('p0'), lensDescriptor.fields.index)),
        set('meta', load(get('p0'), lensDescriptor.fields.context)),
        set('access', op('i32.and', get('meta'), i32(7))),
        iff(op('i32.eqz', get('kind')), returnFieldValue('target', 'access', 'result')),
        iff(op('i32.eq', get('kind'), i32(1)), [
            // No field is wider than eight bytes.
            set('size', i32(4)),
            iff(get('meta'), [set('size', i32(wasmScalarSize))]),
            set('result', call('allocate', op('i32.mul', get('n'), get('size')))),
            overParts('result', [
                set('value', call('lens_get', get('part'))),
                ...storeFieldValue('addr', 'value', 'access'),
            ]),
            ret(get('result')),
        ]),
        projectsPart((part) => [ret(call('lens_get', part))]),
        stepsIntoPart((part) => [ret(call('lens_get', part))]),
        iff(op('i32.or', op('i32.eq', get('kind'), i32(2)), op('i32.eq', get('kind'), i32(6))), [
            set('value', call('lens_get', get('target'))),
            set('offset', op('i32.shr_u', get('meta'), i32(3))),
            unionStep(),
            set('addr', add(get('value'), get('offset'))),
            ...returnFieldValue('addr', 'access', 'result'),
        ]),
        iff(op('i32.eq', get('kind'), i32(3)), [
            set('result', call('allocate', i32(unionBox.size))),
            store(op('i32.sub', get('result'), i32(wasmHeaderBytes)), i32(1)),
            store(get('result'), get('n'), unionBox.tag),
            store(get('result'), call('lens_get', get('target')), unionBox.payload),
            ret(get('result')),
        ]),
        call('lens_get', get('target')),
    ];
    lensSet.locals = [
        'kind',
        'target',
        'n',
        'k',
        'value',
        'meta',
        'access',
        'offset',
        'addr',
        'size',
        'part',
    ].map((name) => ({ name, type: 'i32' }));
    lensSet.body = [
        set('kind', load(get('p0'), lensDescriptor.fields.kind)),
        set('target', load(get('p0'), lensDescriptor.fields.target)),
        set('n', load(get('p0'), lensDescriptor.fields.index)),
        set('meta', load(get('p0'), lensDescriptor.fields.context)),
        set('access', op('i32.and', get('meta'), i32(7))),
        iff(op('i32.eqz', get('kind')), [
            ...storeFieldValue('target', 'p1', 'access'),
            ret(i32(0)),
        ]),
        iff(op('i32.eq', get('kind'), i32(1)), [
            overParts('p1', [
                iff(
                    op('i32.eqz', get('access')),
                    [set('value', load(get('addr')))],
                    boxFieldValue('addr', 'access', 'value'),
                ),
                drop(call('lens_set', get('part'), get('value'))),
            ]),
            ret(i32(0)),
        ]),
        projectsPart((part) => [ret(call('lens_set', part, get('p1')))]),
        stepsIntoPart((part) => [ret(call('lens_set', part, get('p1')))]),
        iff(op('i32.or', op('i32.eq', get('kind'), i32(2)), op('i32.eq', get('kind'), i32(6))), [
            set('value', call('lens_get', get('target'))),
            set('offset', op('i32.shr_u', get('meta'), i32(3))),
            unionStep(),
            set('addr', add(get('value'), get('offset'))),
            ...storeFieldValue('addr', 'p1', 'access'),
            drop(call('lens_set', get('target'), get('value'))),
            ret(i32(0)),
        ]),
        iff(op('i32.eq', get('kind'), i32(3)), [
            iff(op('i32.ne', load(get('p1')), get('n')), trap(5)),
            drop(call('lens_set', get('target'), load(get('p1'), unionBox.payload))),
            ret(i32(0)),
        ]),
        drop(call('lens_set', get('target'), get('p1'))),
        i32(0),
    ];
    lensFinish.locals = ['kind', 'target', 'n', 'k', 'callback'].map((name) => ({
        name,
        type: 'i32',
    }));
    lensFinish.body = [
        iff(load(get('p0'), lensDescriptor.fields.done), [ret(i32(0))]),
        store(get('p0'), i32(1), lensDescriptor.fields.done),
        set('kind', load(get('p0'), lensDescriptor.fields.kind)),
        set('target', load(get('p0'), lensDescriptor.fields.target)),
        set('n', load(get('p0'), lensDescriptor.fields.index)),
        set('callback', load(get('p0'), lensDescriptor.fields.callback)),
        // A tuple's parts end last to first, as nested scopes do. `k` counts down from n - 1.
        iff(op('i32.eq', get('kind'), i32(1)), [
            set('k', op('i32.sub', get('n'), i32(1))),
            {
                op: 'block',
                immediate: 'done',
                args: [],
                then: [
                    {
                        op: 'loop',
                        immediate: 'again',
                        args: [],
                        then: [
                            ins('br_if', [op('i32.lt_s', get('k'), i32(0))], 'done'),
                            drop(
                                call(
                                    'lens_finish',
                                    load(add(get('target'), op('i32.mul', get('k'), i32(4)))),
                                ),
                            ),
                            set('k', op('i32.sub', get('k'), i32(1))),
                            ins('br', [], 'again'),
                        ],
                    },
                ],
            },
        ]),
        iff(
            op('i32.and', op('i32.ge_u', get('kind'), i32(2)), op('i32.le_u', get('kind'), i32(4))),
            [drop(call('lens_finish', get('target')))],
        ),
        iff(get('callback'), [
            drop(
                ins(
                    'call_indirect',
                    [load(get('p0'), lensDescriptor.fields.context), get('callback')],
                    1,
                ),
            ),
        ]),
        i32(0),
    ];
    module.functions.push(lensPlace(), listStep());
    // The number of decimal digits of the unsigned `p0`, from 1 to 20.
    const wordLength = func('word_length', 1);
    wordLength.params[0]!.type = 'i64';
    wordLength.locals = [
        { name: 'count', type: 'i32' },
        { name: 'power', type: 'i64' },
    ];
    wordLength.body = [
        set('count', i32(1)),
        set('power', i64(10n)),
        {
            op: 'block',
            immediate: 'done',
            args: [],
            then: [
                {
                    op: 'loop',
                    immediate: 'again',
                    args: [],
                    then: [
                        ins('br_if', [op('i64.lt_u', get('p0'), get('power'))], 'done'),
                        set('count', add(get('count'), i32(1))),
                        set('power', op('i64.mul', get('power'), i64(10n))),
                        // 10^20 does not fit, and no word has more digits.
                        ins('br_if', [op('i32.lt_u', get('count'), i32(20))], 'again'),
                    ],
                },
            ],
        },
        get('count'),
    ];
    // Writes the decimal digits of the unsigned `p1`, of which the last goes before `p0`. Eight at a
    // time are taken from a number over 32 bits, as division of the smaller type is faster.
    const writeWord = func('write_word', 2, []);
    writeWord.params[1]!.type = 'i64';
    writeWord.locals = [{ name: 'rest', type: 'i64' }, ...i32Locals(['part', 'least', 'tens'])];
    writeWord.body = [
        {
            op: 'loop',
            immediate: 'again',
            args: [],
            then: [
                set('rest', i64(0n)),
                set('least', i32(1)),
                iff(op('i64.gt_u', get('p1'), i64(0xffffffffn)), [
                    set('rest', op('i64.div_u', get('p1'), i64(100000000n))),
                    set('least', i32(8)),
                ]),
                set(
                    'part',
                    op(
                        'i32.wrap_i64',
                        op('i64.sub', get('p1'), op('i64.mul', get('rest'), i64(100000000n))),
                    ),
                ),
                {
                    op: 'loop',
                    immediate: 'digit',
                    args: [],
                    then: [
                        set('tens', op('i32.div_u', get('part'), i32(10))),
                        set('p0', op('i32.sub', get('p0'), i32(1))),
                        ins('i32.store8', [
                            get('p0'),
                            add(
                                i32(48),
                                op('i32.sub', get('part'), op('i32.mul', get('tens'), i32(10))),
                            ),
                        ]),
                        set('part', get('tens')),
                        set('least', op('i32.sub', get('least'), i32(1))),
                        ins(
                            'br_if',
                            [op('i32.or', get('part'), op('i32.gt_s', get('least'), i32(0)))],
                            'digit',
                        ),
                    ],
                },
                set('p1', get('rest')),
                ins('br_if', [op('i64.ne', get('p1'), i64(0n))], 'again'),
            ],
        },
    ];
    // A new string holding `p2` bytes copied from `p0 + p1`.
    const slice = func('string_slice', 3);
    slice.locals = ['data', 'box'].map((name) => ({ name, type: 'i32' }));
    slice.body = [
        set('data', call('allocate', get('p2'))),
        iff(get('p2'), [ins('memory.copy', [get('data'), add(get('p0'), get('p1')), get('p2')])]),
        set('box', call('allocate', i32(stringBox.size))),
        store(get('box'), get('data'), stringBox.bytes),
        store(get('box'), get('p2'), stringBox.length),
        get('box'),
    ];
    // Whether the `p1` bytes at `p0` start with the `p3` bytes at `p2`.
    const hasPrefix = func('string_has_prefix', 4);
    hasPrefix.locals = [{ name: 'i', type: 'i32' }];
    hasPrefix.body = [
        iff(op('i32.gt_u', get('p3'), get('p1')), [ret(i32(0))]),
        set('i', i32(0)),
        {
            op: 'block',
            immediate: 'prefixDone',
            args: [],
            then: [
                {
                    op: 'loop',
                    immediate: 'prefixAgain',
                    args: [],
                    then: [
                        ins('br_if', [op('i32.ge_u', get('i'), get('p3'))], 'prefixDone'),
                        iff(
                            op(
                                'i32.ne',
                                ins('i32.load8_u', [add(get('p0'), get('i'))]),
                                ins('i32.load8_u', [add(get('p2'), get('i'))]),
                            ),
                            [ret(i32(0))],
                        ),
                        set('i', add(get('i'), i32(1))),
                        ins('br', [], 'prefixAgain'),
                    ],
                },
            ],
        },
        i32(1),
    ];
    // -1, 0 or 1 as the `p0` bytes of length `p1` are less than, equal to or greater than the
    // `p2` bytes of length `p3`. Unsigned byte order is code point order for UTF-8.
    const compare = func('string_compare', 4);
    compare.locals = ['i', 'a', 'b'].map((name) => ({ name, type: 'i32' }));
    compare.body = [
        set('i', i32(0)),
        {
            op: 'block',
            immediate: 'compareDone',
            args: [],
            then: [
                {
                    op: 'loop',
                    immediate: 'compareAgain',
                    args: [],
                    then: [
                        ins('br_if', [op('i32.ge_u', get('i'), get('p1'))], 'compareDone'),
                        ins('br_if', [op('i32.ge_u', get('i'), get('p3'))], 'compareDone'),
                        set('a', ins('i32.load8_u', [add(get('p0'), get('i'))])),
                        set('b', ins('i32.load8_u', [add(get('p2'), get('i'))])),
                        iff(op('i32.lt_u', get('a'), get('b')), [ret(i32(-1))]),
                        iff(op('i32.gt_u', get('a'), get('b')), [ret(i32(1))]),
                        set('i', add(get('i'), i32(1))),
                        ins('br', [], 'compareAgain'),
                    ],
                },
            ],
        },
        iff(op('i32.lt_u', get('p1'), get('p3')), [ret(i32(-1))]),
        iff(op('i32.gt_u', get('p1'), get('p3')), [ret(i32(1))]),
        i32(0),
    ];
    // The first index at or after `p4` where the `p3` bytes at `p2` occur in the `p1` bytes
    // at `p0`, or -1.
    // at `p0`, or -1.
    const find = func('string_find', 5);
    find.locals = ['i', 'j', 'limit', 'same', 'result'].map((name) => ({ name, type: 'i32' }));
    find.body = [
        iff(op('i32.lt_u', get('p1'), get('p3')), [ret(i32(-1))]),
        set('limit', op('i32.sub', get('p1'), get('p3'))),
        set('i', get('p4')),
        set('result', i32(-1)),
        iff(op('i32.gt_u', get('i'), get('limit')), [ret(i32(-1))]),
        {
            op: 'block',
            immediate: 'findDone',
            args: [],
            then: [
                {
                    op: 'loop',
                    immediate: 'findAgain',
                    args: [],
                    then: [
                        ins('br_if', [op('i32.gt_u', get('i'), get('limit'))], 'findDone'),
                        set('j', i32(0)),
                        set('same', i32(1)),
                        {
                            op: 'block',
                            immediate: 'matchDone',
                            args: [],
                            then: [
                                {
                                    op: 'loop',
                                    immediate: 'matchAgain',
                                    args: [],
                                    then: [
                                        ins(
                                            'br_if',
                                            [op('i32.ge_u', get('j'), get('p3'))],
                                            'matchDone',
                                        ),
                                        iff(
                                            op(
                                                'i32.ne',
                                                ins('i32.load8_u', [
                                                    add(get('p0'), add(get('i'), get('j'))),
                                                ]),
                                                ins('i32.load8_u', [add(get('p2'), get('j'))]),
                                            ),
                                            [set('same', i32(0)), ins('br', [], 'matchDone')],
                                        ),
                                        set('j', add(get('j'), i32(1))),
                                        ins('br', [], 'matchAgain'),
                                    ],
                                },
                            ],
                        },
                        iff(get('same'), [set('result', get('i')), ins('br', [], 'findDone')]),
                        set('i', add(get('i'), i32(1))),
                        ins('br', [], 'findAgain'),
                    ],
                },
            ],
        },
        get('result'),
    ];
    const invalidUtf8 = utf8InvalidAt();
    const union = func('make_union', 2);
    union.locals = [{ name: 'value', type: 'i32' }];
    union.body = [
        set('value', call('allocate', i32(unionBox.size))),
        store(op('i32.sub', get('value'), i32(wasmHeaderBytes)), i32(1)),
        store(get('value'), get('p0'), unionBox.tag),
        store(get('value'), get('p1'), unionBox.payload),
        get('value'),
    ];
    const dispose = func('drop_value', 2);
    dispose.locals = [{ name: 'entry', type: 'i32' }];
    dispose.body = [
        iff(op('i32.or', op('i32.eqz', get('p0')), op('i32.eq', get('p0'), i32(8))), [ret(i32(0))]),
        set('entry', load(op('i32.sub', get('p0'), i32(4)))),
        iff(op('i32.eqz', get('entry')), [set('entry', get('p1'))]),
        iff(get('entry'), [drop(ins('call_indirect', [get('p0'), get('entry')], 1))]),
        i32(0),
    ];
    module.functions.push(
        allocate,
        lensGet,
        lensSet,
        lensFinish,
        wordLength,
        writeWord,
        slice,
        hasPrefix,
        compare,
        find,
        invalidUtf8,
        union,
        dispose,
    );
    if (scratch) module.functions.push(...scratchRuntime(module, maxBytes));
}

/**
 * The reusable bridge scratch region. It occupies the top of linear memory, below which the heap
 * grows; frame bytes are not program values and never go through `allocate`. `scratch_allocate`
 * bumps the scratch cursor for one frame at a time, growing the region (and moving it to the new
 * top) when a frame is larger than the current capacity. `scratch_high_water` tracks the largest
 * single frame, not the sum of crossings.
 */
function scratchRuntime(module: WasmModule, maxBytes: number): WasmFunction[] {
    const relocate = func('relocate_scratch', 4, []);
    relocate.locals = ['delta', 'oldEnd', 'ptr'].map((name) => ({ name, type: 'i32' }));
    relocate.body = [
        set('delta', op('i32.sub', get('p1'), get('p0'))),
        iff(get('p2'), [ins('memory.copy', [get('p1'), get('p0'), get('p2')])]),
        iff(get('p3'), [
            set('oldEnd', add(get('p0'), get('p3'))),
            set('ptr', global('bridge_cursor')),
            iff(
                op(
                    'i32.and',
                    op('i32.ge_u', get('ptr'), get('p0')),
                    op('i32.le_u', get('ptr'), get('oldEnd')),
                ),
                [globalSet('bridge_cursor', add(get('ptr'), get('delta')))],
            ),
            set('ptr', global('bridge_end')),
            iff(
                op(
                    'i32.and',
                    op('i32.ge_u', get('ptr'), get('p0')),
                    op('i32.le_u', get('ptr'), get('oldEnd')),
                ),
                [globalSet('bridge_end', add(get('ptr'), get('delta')))],
            ),
        ]),
        globalSet('scratch_base', get('p1')),
        globalSet('scratch_cursor', add(get('p1'), get('p2'))),
    ];

    const reset = func('scratch_reset', 0, []);
    reset.body = [globalSet('scratch_cursor', global('scratch_base'))];

    const allocate = func('scratch_allocate', 1);
    allocate.locals = [
        'used',
        'advance',
        'need',
        'newCap',
        'oldBase',
        'oldCap',
        'newBase',
        'pages',
        'ptr',
    ].map((name) => ({ name, type: 'i32' }));
    allocate.body = [
        iff(op('i32.gt_u', get('p0'), i32(MAX_BRIDGE_FRAME_BYTES)), trap(8)),
        set('advance', op('i32.and', add(get('p0'), i32(7)), i32(-8))),
        set('oldBase', global('scratch_base')),
        set('oldCap', global('scratch_capacity')),
        set('used', op('i32.sub', global('scratch_cursor'), get('oldBase'))),
        set('need', add(get('used'), get('advance'))),
        set('newCap', global('scratch_capacity')),
        iff(op('i32.lt_u', get('newCap'), get('need')), [set('newCap', get('need'))]),
        iff(op('i32.lt_u', get('newCap'), i32(8)), [set('newCap', i32(8))]),
        set('pages', op('i32.shr_u', add(add(global('heap'), get('newCap')), i32(65535)), i32(16))),
        iff(op('i32.gt_u', get('pages'), i32(module.memory.max)), trap(1)),
        iff(op('i32.gt_u', get('pages'), ins('memory.size')), [
            iff(
                op(
                    'i32.eq',
                    ins('memory.grow', [op('i32.sub', get('pages'), ins('memory.size'))]),
                    i32(-1),
                ),
                trap(1),
            ),
        ]),
        iff(op('i32.gt_u', get('newCap'), get('oldCap')), [
            set(
                'newBase',
                op('i32.sub', op('i32.shl', ins('memory.size'), i32(16)), get('newCap')),
            ),
            iff(op('i32.lt_u', get('newBase'), global('heap')), trap(1)),
            iff(op('i32.gt_u', get('newBase'), i32(maxBytes)), trap(1)),
            call('relocate_scratch', get('oldBase'), get('newBase'), get('used'), get('oldCap')),
            globalSet('scratch_capacity', get('newCap')),
        ]),
        set('ptr', global('scratch_cursor')),
        globalSet('scratch_cursor', add(get('ptr'), get('advance'))),
        iff(op('i32.gt_u', get('p0'), global('scratch_high_water')), [
            globalSet('scratch_high_water', get('p0')),
        ]),
        get('ptr'),
    ];
    return [relocate, reset, allocate];
}
/**
 * Canonicalize a transparent borrow's target in one hop. Reads and writes through a
 * transparent descriptor (kind 5) delegate to its target without transforming the value, so
 * an adjacent transparent link is redundant and can be skipped. The returned pointer is the
 * immediate target for a plain kind-5 descriptor and the input pointer for every other kind, but
 * for a projection of something other than a cell. That becomes the place it names, so that a walk
 * down a structure does not make each step slower than the last.
 *
 * The callback guard (offset 12) is defensive. A kind-5 descriptor that carries a restoration
 * callback is a boundary whose target must not be followed, but the current producer never
 * sets that field on a kind 5. Emitted only when a lowered program constructs a reborrow; the
 * encoder resolves calls by name, so its position in `module.functions` does not matter.
 */
export function reborrowTarget(): WasmFunction {
    const fn = func(reborrowTargetName, 1);
    fn.locals = ['kind', 'target'].map((name) => ({ name, type: 'i32' }));
    const p = get('p0');
    fn.body = [
        set('kind', load(p)),
        set('target', load(p, 4)),
        iff(op('i32.eq', get('kind'), i32(transparentLensKind)), [
            iff(load(p, 12), [ret(p)]),
            ret(get('target')),
        ]),
        iff(op('i32.or', op('i32.eq', get('kind'), i32(2)), op('i32.eq', get('kind'), i32(6))), [
            iff(op('i32.eq', load(get('target')), i32(transparentLensKind)), [
                set('target', load(get('target'), 4)),
            ]),
            iff(load(get('target')), [ret(call('lens_place', p))]),
        ]),
        p,
    ];
    return fn;
}
