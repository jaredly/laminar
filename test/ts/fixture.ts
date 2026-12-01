/** Hand-written target tree: this gate requires no TypedProgram lowering or evaluator. */
import type { Expression as E, Statement as S, TsModule } from '../../src/backends/ts/syntax.ts';
const n = (name: string): E => ({ kind: 'name', name });
const lit = (value: string | number | boolean | null): E => ({ kind: 'literal', value });
const array = (...items: E[]): E => ({ kind: 'array', items });
const object = (fields: Record<string, E>): E => ({
    kind: 'object',
    fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
});
const member = (object: E, key: string): E => ({ kind: 'member', object, key });
const call = (callee: E, args: E[] = [], types?: string[]): E => ({
    kind: 'call',
    callee,
    args,
    types,
});
const method = (owner: string, key: string, args: E[] = [], types?: string[]) =>
    call(member(n(owner), key), args, types);
const variable = (name: string, value: E, type?: string, mutable = false): S => ({
    kind: 'variable',
    name,
    value,
    type,
    mutable,
});
const effect = (value: E): S => ({ kind: 'expression', value });
const arrow = (parameters: string[], body: E | S[]): E => ({
    kind: 'arrow',
    parameters: parameters.map((name) => ({ name })),
    body,
});
const add = (left: E, right: E): E => ({ kind: 'binary', operator: '+', left, right });
const assign = (target: E, value: E): E => ({ kind: 'assign', target, value });

export function fixtureModule(debug = true): TsModule {
    const body: S[] = [
        variable('rt', call(n('createRuntime'), [object({ debug: lit(debug) })])),
        variable(
            'owner',
            object({ x: array(lit(1), lit(2)), untouched: lit(9) }),
            '{ readonly x: readonly [number, number]; readonly untouched: number } | Empty',
            true,
        ),
        variable(
            'base',
            method(
                'rt',
                'ref',
                [arrow([], n('owner')), arrow(['value'], [effect(assign(n('owner'), n('value')))])],
                ['typeof owner'],
            ),
        ),
        variable(
            'first',
            method('rt', 'project', [n('base'), array(lit('x'), lit(0))], ['number']),
        ),
        variable(
            'second',
            method('rt', 'project', [n('base'), array(lit('x'), lit(1))], ['number']),
        ),
        effect(method('first', 'replace', [lit(10)])),
        effect(method('second', 'replace', [lit(20)])),
        variable('unit', method('rt', 'tupleLens', [array()])),
        effect(method('unit', 'replace', [lit(null)])),
        variable('changing', method('rt', 'cell', [lit(5)], ['number', 'string'])),
        variable('before', method('rt', 'read', [n('changing')])),
        effect(method('changing', 'replace', [lit('changed')])),
        variable('restored', lit(''), 'string', true),
        variable(
            'inner',
            method('rt', 'scoped', [
                method('rt', 'cell', [lit(3)]),
                arrow([], [effect(assign(n('restored'), add(n('restored'), lit('inner;'))))]),
            ]),
        ),
        variable(
            'outer',
            method('rt', 'scoped', [
                n('inner'),
                arrow([], [effect(assign(n('restored'), add(n('restored'), lit('outer;'))))]),
            ]),
        ),
        effect(method('outer', 'replace', [lit(4)])),
        effect(method('outer', 'finish')),
        variable('captureSource', lit(41), 'number', true),
        variable('captureCopy', n('captureSource')),
        variable('closure', arrow([], add(n('captureCopy'), lit(1)))),
        effect(assign(n('captureSource'), lit(99))),
        variable(
            'tagged',
            object({ tag: lit('some'), items: array(call(n('closure'))) }),
            'Tagged<"some", readonly [number]>',
        ),
        variable(
            'tuple',
            method('rt', 'tupleLens', [
                array(method('rt', 'cell', [lit(1)]), method('rt', 'cell', [lit('two')])),
            ]),
        ),
        effect(method('tuple', 'replace', [array(lit(2), lit('three'))])),
        variable(
            'constructed',
            method('rt', 'constructorLens', [lit('some'), array(method('rt', 'cell', [lit(7)]))]),
        ),
        effect(
            method('constructed', 'replace', [object({ tag: lit('some'), items: array(lit(8)) })]),
        ),
        {
            kind: 'return',
            value: array(
                n('owner'),
                n('before'),
                method('changing', 'peek'),
                n('restored'),
                n('tagged'),
                method('rt', 'read', [n('tuple')]),
                method('rt', 'read', [n('constructed')]),
            ),
        },
    ];
    return {
        statements: [
            {
                kind: 'function',
                exported: true,
                name: 'main',
                parameters: [],
                returns: 'unknown',
                body,
            },
        ],
    };
}

export function debugModule(
    check:
        | 'empty-place'
        | 'restoration-twice'
        | 'affine-twice'
        | 'restored-empty'
        | 'owned-lens-leak',
): TsModule {
    const body: S[] = [variable('rt', call(n('createRuntime'), [object({ debug: lit(true) })]))];
    if (check === 'empty-place')
        body.push(effect(method('rt', 'read', [method('rt', 'cell', [n('EMPTY')], ['number'])])));
    if (check === 'restoration-twice')
        body.push(
            variable(
                'lens',
                method('rt', 'scoped', [method('rt', 'cell', [lit(1)]), arrow([], [])]),
            ),
            effect(method('lens', 'finish')),
            effect(method('lens', 'finish')),
        );
    if (check === 'affine-twice')
        body.push(
            variable('fn', method('rt', 'affine', [arrow([], lit(1))])),
            effect(method('fn', 'call')),
            effect(method('fn', 'dispose')),
        );
    if (check === 'restored-empty')
        body.push(effect(method('rt', 'restored', [object({ nested: array(n('EMPTY')) })])));
    if (check === 'owned-lens-leak')
        body.push(
            variable('held', method('rt', 'ownedLenses')),
            effect(method('held', 'hold', [lit('parameter'), method('rt', 'cell', [lit(1)])])),
            effect(method('held', 'checkExit')),
        );
    body.push({ kind: 'return', value: lit(null) });
    return {
        statements: [
            {
                kind: 'function',
                exported: true,
                name: 'main',
                parameters: [],
                returns: 'unknown',
                body,
            },
        ],
    };
}
