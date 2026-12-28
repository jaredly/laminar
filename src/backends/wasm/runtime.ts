import {
    call,
    func,
    get,
    i32,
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

export function runtime(module: WasmModule): void {
    // An execution-scoped arena. Every pointer is aligned to eight bytes; address 8 is unit.
    const allocate = func('allocate', 1);
    allocate.locals = ['old', 'end', 'pages'].map((name) => ({ name, type: 'i32' }));
    allocate.body = [
        set('old', global('heap')),
        iff(op('i32.gt_u', get('p0'), i32(module.memory.max * 65536)), trap(1)),
        set('end', op('i32.and', add(add(get('old'), get('p0')), i32(15)), i32(-8))),
        iff(
            op(
                'i32.or',
                op('i32.lt_u', get('end'), get('old')),
                op('i32.gt_u', get('end'), i32(module.memory.max * 65536)),
            ),
            trap(1),
        ),
        set('pages', op('i32.shr_u', add(get('end'), i32(65535)), i32(16))),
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
        globalSet('heap', get('end')),
        store(get('old'), i32(0)),
        store(get('old'), i32(0), 4),
        add(get('old'), i32(8)),
    ];
    const lensGet = func('lens_get', 1),
        lensSet = func('lens_set', 2),
        lensFinish = func('lens_finish', 1);
    lensGet.locals = ['kind', 'target', 'n', 'result', 'k', 'value'].map((name) => ({
        name,
        type: 'i32',
    }));
    lensGet.body = [
        set('kind', load(get('p0'))),
        set('target', load(get('p0'), 4)),
        set('n', load(get('p0'), 8)),
        iff(op('i32.eqz', get('kind')), [ret(load(get('target')))]),
        iff(op('i32.eq', get('kind'), i32(1)), [
            set('result', call('allocate', op('i32.mul', get('n'), i32(4)))),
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
                            ins('br_if', [op('i32.ge_u', get('k'), get('n'))], 'done'),
                            store(
                                add(get('result'), op('i32.mul', get('k'), i32(4))),
                                call(
                                    'lens_get',
                                    load(add(get('target'), op('i32.mul', get('k'), i32(4)))),
                                ),
                            ),
                            set('k', add(get('k'), i32(1))),
                            ins('br', [], 'again'),
                        ],
                    },
                ],
            },
            ret(get('result')),
        ]),
        iff(op('i32.eq', get('kind'), i32(2)), [
            ret(load(add(call('lens_get', get('target')), op('i32.mul', get('n'), i32(4))))),
        ]),
        iff(op('i32.eq', get('kind'), i32(6)), [
            set('value', call('lens_get', get('target'))),
            iff(load(op('i32.sub', get('value'), i32(8))), [set('n', i32(1))]),
            ret(load(add(get('value'), op('i32.mul', get('n'), i32(4))))),
        ]),
        iff(op('i32.eq', get('kind'), i32(3)), [
            set('result', call('allocate', i32(8))),
            store(op('i32.sub', get('result'), i32(8)), i32(1)),
            store(get('result'), get('n')),
            store(get('result'), call('lens_get', get('target')), 4),
            ret(get('result')),
        ]),
        call('lens_get', get('target')),
    ];
    lensSet.locals = ['kind', 'target', 'n', 'k', 'value'].map((name) => ({ name, type: 'i32' }));
    lensSet.body = [
        set('kind', load(get('p0'))),
        set('target', load(get('p0'), 4)),
        set('n', load(get('p0'), 8)),
        iff(op('i32.eqz', get('kind')), [store(get('target'), get('p1')), ret(i32(0))]),
        iff(op('i32.eq', get('kind'), i32(1)), [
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
                            ins('br_if', [op('i32.ge_u', get('k'), get('n'))], 'done'),
                            drop(
                                call(
                                    'lens_set',
                                    load(add(get('target'), op('i32.mul', get('k'), i32(4)))),
                                    load(add(get('p1'), op('i32.mul', get('k'), i32(4)))),
                                ),
                            ),
                            set('k', add(get('k'), i32(1))),
                            ins('br', [], 'again'),
                        ],
                    },
                ],
            },
            ret(i32(0)),
        ]),
        iff(op('i32.eq', get('kind'), i32(2)), [
            set('value', call('lens_get', get('target'))),
            store(add(get('value'), op('i32.mul', get('n'), i32(4))), get('p1')),
            drop(call('lens_set', get('target'), get('value'))),
            ret(i32(0)),
        ]),
        iff(op('i32.eq', get('kind'), i32(6)), [
            set('value', call('lens_get', get('target'))),
            iff(load(op('i32.sub', get('value'), i32(8))), [set('n', i32(1))]),
            store(add(get('value'), op('i32.mul', get('n'), i32(4))), get('p1')),
            drop(call('lens_set', get('target'), get('value'))),
            ret(i32(0)),
        ]),
        iff(op('i32.eq', get('kind'), i32(3)), [
            iff(op('i32.ne', load(get('p1')), get('n')), trap(5)),
            drop(call('lens_set', get('target'), load(get('p1'), 4))),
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
        iff(load(get('p0'), 20), [ret(i32(0))]),
        store(get('p0'), i32(1), 20),
        set('kind', load(get('p0'))),
        set('target', load(get('p0'), 4)),
        set('n', load(get('p0'), 8)),
        set('callback', load(get('p0'), 12)),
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
            drop(ins('call_indirect', [load(get('p0'), 16), get('callback')], 1)),
        ]),
        i32(0),
    ];
    const concat = func('string_concat', 2);
    concat.locals = ['length', 'bytes', 'result'].map((name) => ({ name, type: 'i32' }));
    concat.body = [
        set('length', add(load(get('p0'), 4), load(get('p1'), 4))),
        set('bytes', call('allocate', get('length'))),
        ins('memory.copy', [get('bytes'), load(get('p0')), load(get('p0'), 4)]),
        ins('memory.copy', [
            add(get('bytes'), load(get('p0'), 4)),
            load(get('p1')),
            load(get('p1'), 4),
        ]),
        set('result', call('allocate', i32(8))),
        store(get('result'), get('bytes')),
        store(get('result'), get('length'), 4),
        get('result'),
    ];
    // A new string holding `p2` bytes copied from `p0 + p1`.
    const slice = func('string_slice', 3);
    slice.locals = ['data', 'box'].map((name) => ({ name, type: 'i32' }));
    slice.body = [
        set('data', call('allocate', get('p2'))),
        iff(get('p2'), [ins('memory.copy', [get('data'), add(get('p0'), get('p1')), get('p2')])]),
        set('box', call('allocate', i32(8))),
        store(get('box'), get('data')),
        store(get('box'), get('p2'), 4),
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
    // The first index at or after `p4` where the `p3` bytes at `p2` occur in the `p1` bytes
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
    const union = func('make_union', 2);
    union.locals = [{ name: 'value', type: 'i32' }];
    union.body = [
        set('value', call('allocate', i32(8))),
        store(op('i32.sub', get('value'), i32(8)), i32(1)),
        store(get('value'), get('p0')),
        store(get('value'), get('p1'), 4),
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
        concat,
        slice,
        hasPrefix,
        find,
        union,
        dispose,
    );
}
/**
 * Canonicalize a transparent borrow's target in one hop. Reads and writes through a
 * transparent descriptor (kind 5) delegate to its target without transforming the value, so
 * an adjacent transparent link is redundant and can be skipped. The returned pointer is the
 * immediate target for a plain kind-5 descriptor and the input pointer for every other kind.
 *
 * The callback guard (offset 12) is defensive. A kind-5 descriptor that carries a restoration
 * callback is a boundary whose target must not be followed, but the current producer never
 * sets that field on a kind 5. Emitted only when a lowered program constructs a reborrow; the
 * encoder resolves calls by name, so its position in `module.functions` does not matter.
 */
export function reborrowTarget(): WasmFunction {
    const fn = func(reborrowTargetName, 1);
    const p = get('p0');
    fn.body = [
        iff(op('i32.ne', load(p), i32(transparentLensKind)), [ret(p)]),
        iff(op('i32.ne', load(p, 12), i32(0)), [ret(p)]),
        load(p, 4),
    ];
    return fn;
}
