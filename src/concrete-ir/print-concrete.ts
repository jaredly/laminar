import { displayChar } from '../frontend/display.ts';
import { concreteBlocks } from './concrete-ir.ts';
import { dsl as l, stringify, type Node } from '@/parser-generator/lexer.ts';
import type {
    ConcreteProgram,
    ConcreteBlock,
    ConcreteInstruction,
    ConcreteField,
} from './concrete-ir.ts';
import { armPatterns } from '../typed-ir/typed-ir.ts';
import type { IRPattern, SlotRef, Cleanup, EncodedLiteral } from '../typed-ir/typed-ir.ts';
import type { SemanticType } from '../frontend/elaborated.ts';

export type ConcretePrintOptions = {
    ids?: 'short' | 'full';
    origins?: boolean;
};
const words = (...items: (Node | string)[]): Node => l.l(' ', items);
const tuple = (items: (Node | string)[]): Node => l.l('(,', items);
const braces = (items: Node[]): Node => l.l('{\n', items);
const call = (name: Node | string, args: (Node | string)[]): Node => l.l('', [name, tuple(args)]);
const typed = (name: Node | string, type: Node | string): Node => l.l(':', [name, type]);
const quote = (value: string): Node => l.l('"', [value]);
const literal = (value: EncodedLiteral | string | boolean | null): Node =>
    typeof value === 'string'
        ? quote(value)
        : value === null
          ? tuple([])
          : l.i(
                typeof value === 'object'
                    ? 'word' in value
                        ? value.word
                        : 'int' in value
                          ? value.int
                          : 'char' in value
                            ? displayChar(value.char)
                            : value.number
                    : String(value),
            );

/** Lexer-node view of emitted IR. Diagnostic generic snapshots and cache keys are intentionally omitted. */
export function lconcrete(program: ConcreteProgram, options: ConcretePrintOptions = {}): Node {
    const names = new Map<string, string>();
    const full = options.ids === 'full';
    const name = (id: string): string => (full ? id : (names.get(id) ?? id));
    program.layouts.forEach((v, i) => names.set(v.id, `L${i}`));
    program.abis.forEach((v, i) => names.set(v.id, `abi${i}`));
    program.wrappers.forEach((v, i) => names.set(v.id, `wrap${i}`));
    program.callables.forEach((v, i) => names.set(v.id, `callable${i}`));
    const instances = new Map(program.semantic.instances.map((v) => [v.id, v.source]));
    const units = new Map(program.semantic.program.units.map((u) => [u.id, u]));
    const counts = new Map<string, number>();
    const usedCodeNames = new Set<string>();
    const clean = (text: string) => text.replace(/[^a-zA-Z0-9_]/g, '_');
    program.code.forEach((v) => {
        const u = units.get(v.unit),
            entry = u?.entry.instructions[0];
        const source = instances.get(v.unit);
        const sourceName = source?.includes('/definition/') ? source.split('/').at(-1)! : 'lambda';
        const base = v.function
            ? clean(
                  entry?.op === 'closure' && entry.function === v.function
                      ? sourceName
                      : sourceName === 'lambda'
                        ? 'lambda'
                        : `${sourceName}_lambda`,
              )
            : 'entry';
        let index = counts.get(base) ?? 0;
        while (usedCodeNames.has(`${base}${index}`)) index++;
        const alias = `${base}${index}`;
        usedCodeNames.add(alias);
        counts.set(base, index + 1);
        names.set(v.id, alias);
    });
    const ptr = (id?: string): Node => l.l('', ['ptr', l.w('<', l.i(id ? name(id) : 'void'))]);
    const codePtr = (id: string): Node => l.l('', ['code', l.w('<', l.i(name(id)))]);
    const field = (f: ConcreteField): Node =>
        typed(
            f.name,
            f.kind === 'value'
                ? name(f.layout)
                : f.kind === 'pointer'
                  ? ptr(f.layout)
                  : f.kind === 'tag'
                    ? l.l('', ['tag', l.w('<', l.i(name(f.layout)))])
                    : codePtr(f.abi),
        );
    const semantic = (t: SemanticType): Node => {
        switch (t.tag) {
            case 'variable':
                return l.i(t.id);
            case 'con':
                return t.args.length ? call(t.name, t.args.map(semantic)) : l.i(t.name);
            case 'needs':
                throw new Error('Specialization passes dependencies as arguments');
            case 'tuple':
                return tuple(t.items.map(semantic));
            case 'record':
                return tuple(t.fields.map((f) => typed(f.name, semantic(f.type))));
            case 'union':
                return call('union', [semantic(t.row)]);
            case 'fn':
                return words(
                    tuple(
                        t.args.map((f) =>
                            f.tag === 'plain'
                                ? semantic(f.value)
                                : words(semantic(f.read), '/', semantic(f.write)),
                        ),
                    ),
                    '->',
                    t.result.tag === 'plain'
                        ? semantic(t.result.value)
                        : words(semantic(t.result.read), '/', semantic(t.result.write)),
                );
        }
    };
    const lines: Node[] = [
        words('concrete-ir', String(program.schemaVersion)),
        words(
            'target',
            quote(program.target.triple),
            `${program.target.pointerBits}bit`,
            program.target.byteOrder,
            program.target.abi,
            program.target.runtime,
        ),
        words(
            'toolchain',
            program.target.toolchain.compiler,
            quote(program.target.toolchain.version),
            'features',
            tuple([...program.target.features]),
        ),
        words('entries', tuple(program.entries.map(name))),
        ...Object.entries(program.floatDisplay ?? {}).map(([kind, id]) =>
            words('float-display', kind, name(id)),
        ),
        words(
            'forward',
            braces([
                words('layouts', tuple(program.forward.layouts.map(name))),
                words('abis', tuple(program.forward.abis.map(name))),
                words('code', tuple(program.forward.code.map(name))),
            ]),
        ),
        words(
            'layouts',
            braces(
                program.layouts.map((v) => {
                    const origin = v.origin;
                    let hint = '';
                    if (origin.kind === 'lens') {
                        const shape = origin.shape;
                        hint =
                            program.analysis.shapes.find((s) => s.id === shape)?.kind === 'tuple'
                                ? 'scattered'
                                : 'thin';
                    } else if (origin.kind === 'environment' || origin.kind === 'callable')
                        hint = origin.kind;
                    return words(
                        name(v.id),
                        '=',
                        v.kind,
                        ...(hint ? [hint] : []),
                        ...(v.fields.length ? [braces(v.fields.map(field))] : []),
                    );
                }),
            ),
        ),
        words(
            'abis',
            braces(
                program.abis.map((v) =>
                    words(
                        name(v.id),
                        '=',
                        tuple([typed('env', ptr()), ...v.arguments.map((id) => name(id))]),
                        '->',
                        name(v.result),
                        ...(v.error ? ['throws', name(v.error)] : []),
                        ...(v.borrowed ? ['borrows', tuple(v.borrowed.map(String))] : []),
                    ),
                ),
            ),
        ),
        words(
            'wrappers',
            braces(
                program.wrappers.map((v) =>
                    words(
                        name(v.id),
                        ':',
                        name(v.abi),
                        'env',
                        name(v.environment),
                        '=',
                        v.kind === 'invoke'
                            ? words('invoke', name(v.code))
                            : v.kind === 'native'
                              ? words('native', quote(v.definition))
                              : v.kind === 'host'
                                ? words('host', quote(v.definition))
                                : v.kind === 'adapt-lens-result'
                                  ? words(
                                        'adapt-lens-result',
                                        name(v.source),
                                        quote(v.from),
                                        '->',
                                        quote(v.to),
                                        tuple(v.order),
                                    )
                                  : v.kind === 'adapt-borrows'
                                    ? words(
                                          'adapt-borrows',
                                          name(v.source),
                                          'shares',
                                          tuple(v.shared.map(String)),
                                          'drops',
                                          tuple(v.dropped.map(String)),
                                      )
                                    : words('dispose', tuple(v.captures.map(name))),
                        v.ownership,
                    ),
                ),
            ),
        ),
        words(
            'callables',
            braces(
                program.callables.map((v) =>
                    words(
                        name(v.id),
                        ':',
                        name(v.layout),
                        'env',
                        name(v.environment),
                        braces([
                            words('dispose', name(v.dispose)),
                            ...v.entries.map((e) =>
                                words(
                                    e.field,
                                    ...(e.wrapper ? ['=', name(e.wrapper)] : []),
                                    ':',
                                    name(e.abi),
                                ),
                            ),
                        ]),
                    ),
                ),
            ),
        ),
    ];
    for (const fn of program.code) {
        const local = new Map<string, string>();
        const lensResults = new Set<string>();
        let nextValue = 0,
            nextPlace = 0,
            nextLoan = 0;
        const bindingNames = new Map(
            program.semantic.generic.units.flatMap((u) =>
                u.bindings
                    .filter((b) => b.kind === 'local' || b.kind === 'capture')
                    .map((b) => [b.place, b.name] as const),
            ),
        );
        const used = new Map<string, number>();
        const usedPlaceNames = new Set<string>();
        const ref = (id: string, kind: 'value' | 'place' | 'loan'): string => {
            if (full) return id;
            const key = `${kind}:${id}`;
            let result = local.get(key);
            if (!result) {
                if (kind === 'value') result = `%${nextValue++}`;
                else if (kind === 'loan') result = `loan${nextLoan++}`;
                else {
                    const source = bindingNames.get(id);
                    const base = source ? clean(source) : `p${nextPlace++}`;
                    let count = used.get(base) ?? 0;
                    while (usedPlaceNames.has(`$${base}${count ? `_${count}` : ''}`)) count++;
                    used.set(base, count + 1);
                    result = `$${base}${count ? `_${count}` : ''}`;
                    usedPlaceNames.add(result);
                }
                local.set(key, result);
            }
            return result;
        };
        const value = (id: string) => ref(id, 'value');
        const slot = (s: SlotRef): Node =>
            l.l('', [
                ref(s.place, 'place'),
                ...s.path.map((i) => `.${i}`),
                ...(s.permit ? [`@${ref(s.permit, 'loan')}`] : []),
            ]);
        const pattern = (p: IRPattern): Node => {
            switch (p.kind) {
                case 'bind':
                    return slot(p.slot);
                case 'drop':
                    return l.i('_');
                case 'literal':
                    return literal(p.value);
                case 'tuple':
                    return tuple(p.items.map(pattern));
                case 'constructor':
                    return call(p.name, p.items.map(pattern));
                case 'record':
                    throw new Error('Specialization erases record patterns');
                case 'others':
                case 'variant':
                    throw new Error('Specialization erases structural unions');
            }
        };
        const cleanup = (c: Cleanup): Node =>
            c.kind === 'release'
                ? words('release', ref(c.loan, 'loan'))
                : c.kind === 'drop-place'
                  ? words('drop', slot(c.slot))
                  : c.kind === 'end'
                    ? words('end', slot(c.slot))
                    : words('restored', slot(c.slot), ':', semantic(c.type));
        const unwind = (steps: import('../typed-ir/typed-ir.ts').UnwindStep[]): Node =>
            words(
                'unwind',
                braces(
                    steps.map((step) =>
                        step.kind === 'discard'
                            ? words('discard', value(step.value))
                            : cleanup(step),
                    ),
                ),
            );
        const instruction = (i: ConcreteInstruction): Node => {
            let expression: Node;
            switch (i.op) {
                case 'bind':
                    return words(
                        'bind',
                        pattern(i.pattern),
                        '=',
                        value(i.value),
                        ...(options.origins ? [words('@', quote(i.origin))] : []),
                    );
                case 'borrow':
                    return words(
                        'borrow',
                        ref(i.loan, 'loan'),
                        '=',
                        value(i.lens),
                        ...(options.origins ? [words('@', quote(i.origin))] : []),
                    );
                case 'constant':
                    expression = literal(i.value);
                    break;
                case 'string':
                    expression = l.l('"', [
                        i.head,
                        ...i.parts.flatMap((p) => [l.i(value(p.value)), p.tail]),
                    ]);
                    break;
                case 'tuple':
                    expression = tuple(i.items.map(value));
                    break;
                case 'construct':
                    expression = call(i.name, i.items.map(value));
                    break;
                case 'move':
                    expression = words('move', slot(i.slot));
                    break;
                case 'acquire':
                    expression = words('acquire', slot(i.slot));
                    break;
                case 'lens-tuple':
                    expression = call('lens-tuple', i.items.map(value));
                    break;
                case 'lens-construct':
                    expression = call(`lens-construct ${i.name}`, i.items.map(value));
                    break;
                case 'swap':
                    expression = call('swap', [value(i.lens), value(i.value)]);
                    break;
                case 'make-callable':
                    expression = words(
                        'make-callable',
                        name(i.callable),
                        braces(
                            i.captures.map((c, index) =>
                                words(full ? c.place : `capture${index}`, '<-', value(c.value)),
                            ),
                        ),
                    );
                    break;
                case 'invoke':
                    expression = words(
                        call(
                            i.field === undefined
                                ? value(i.callee)
                                : l.l('', [value(i.callee), '.', i.field]),
                            i.args.map(value),
                        ),
                        ...(i.wrapper ? ['via', name(i.wrapper)] : []),
                        ':',
                        name(i.abi),
                        ...(i.released ? ['releases', tuple(i.released.map(String))] : []),
                        ...(i.unwind ? [unwind(i.unwind)] : []),
                    );
                    break;
                case 'aslens':
                    expression = words(
                        'aslens',
                        value(i.initial),
                        'backing',
                        slot({ place: i.backing, path: [] }),
                        'holds',
                        tuple(i.holds.map(slot)),
                        'deferred',
                        block(i.cleanup),
                    );
                    break;
                case 'loop':
                    expression = words(
                        'loop',
                        ...(i.each?.kind === 'list'
                            ? [
                                  typed(value(i.each.element.id), name(i.each.element.layout)),
                                  'in',
                                  value(i.each.list),
                              ]
                            : i.each
                              ? [
                                    ...(i.each.take ? ['take'] : []),
                                    ...(['key', 'value'] as const).flatMap((part) => {
                                        const given = i.each!.kind === 'table' && i.each![part];
                                        return given
                                            ? [part, typed(value(given.id), name(given.layout))]
                                            : [];
                                    }),
                                    'of',
                                    value(i.each.table),
                                ]
                              : []),
                        block(i.body),
                    );
                    break;
                case 'scope':
                    expression = words('scope', block(i.body));
                    break;
                case 'case': {
                    const topology = (id: string): Node => {
                        const shape = program.analysis.shapes.find((s) => s.id === id)!;
                        return shape.kind === 'thin'
                            ? l.i('thin')
                            : shape.kind === 'sum'
                              ? l.i('sum')
                              : call('tuple', shape.items.map(topology));
                    };
                    expression = words(
                        'match',
                        value(i.value),
                        ...(i.lensJoin
                            ? [
                                  call('selected-focus', i.lensJoin.arms.map(topology)),
                                  '->',
                                  topology(i.lensJoin.result),
                              ]
                            : []),
                        braces(
                            i.cases.map((c) =>
                                words(
                                    ...armPatterns(c.pattern).flatMap((p, n) =>
                                        n ? [l.i('|'), pattern(p)] : [pattern(p)],
                                    ),
                                    '->',
                                    ...(c.setup?.length
                                        ? [words('setup', braces(c.setup.map(cleanup)))]
                                        : []),
                                    block(c.body),
                                    ...(c.restored?.length
                                        ? [words('restored', braces(c.restored.map(cleanup)))]
                                        : []),
                                ),
                            ),
                        ),
                    );
                    break;
                }
                case 'case-focus':
                    expression = words(
                        'focus',
                        value(i.value),
                        ...(i.lensJoin ? ['selected'] : []),
                        braces(
                            i.cases.map((c) =>
                                words(
                                    pattern(c.pattern),
                                    'as',
                                    slot({ place: c.place, path: [] }),
                                    ref(c.loan, 'loan'),
                                    c.form,
                                    '->',
                                    ...(c.setup?.length
                                        ? [words('setup', braces(c.setup.map(cleanup)))]
                                        : []),
                                    block(c.body),
                                    ...(c.restored?.length
                                        ? [words('restored', braces(c.restored.map(cleanup)))]
                                        : []),
                                ),
                            ),
                        ),
                    );
                    break;
                case 'give':
                    expression = words(
                        'give',
                        'loan' in i.from
                            ? ref(i.from.loan, 'loan')
                            : slot({ place: i.from.place, path: [] }),
                    );
                    break;
                case 'record':
                    throw new Error('Specialization erases record updates');
                case 'lens-variant':
                case 'variant':
                    throw new Error('Specialization erases structural unions');
                case 'need':
                case 'inject':
                case 'supply':
                case 'widen':
                    throw new Error('Specialization passes dependencies as arguments');
                case 'trap':
                    expression = words(
                        'trap',
                        quote(i.diagnostic.code),
                        quote(i.diagnostic.message),
                        ...(i.diagnostic.source
                            ? [
                                  quote(i.diagnostic.source.file),
                                  `${i.diagnostic.source.span.start}:${i.diagnostic.source.span.end}`,
                              ]
                            : []),
                    );
                    break;
                case 'throw':
                    expression = words('throw', value(i.value), unwind(i.unwind));
                    break;
                case 'try':
                    expression = words(
                        'try',
                        ...(i.masked ? ['masked'] : []),
                        block(i.body),
                        'catch',
                        typed(value(i.caught.id), name(i.caught.layout)),
                        block(i.handler),
                    );
                    break;
                case 'copy-read':
                case 'borrow-read':
                case 'scalar-read':
                    expression = words(i.op, slot(i.slot));
                    break;
                case 'native':
                    expression = words(
                        call(i.instance.definition, i.args.map(value)),
                        'via',
                        name(i.wrapper),
                        ':',
                        name(i.abi),
                        ...(i.unwind ? [unwind(i.unwind)] : []),
                    );
                    break;
                default: {
                    const unknown: never = i;
                    throw new Error(`Unknown concrete operation: ${JSON.stringify(unknown)}`);
                }
            }
            return words(
                typed(value(i.out.id), i.op === 'trap' ? 'nominal' : name(i.out.layout)),
                '=',
                expression,
                ...(options.origins ? [words('@', quote(i.origin))] : []),
            );
        };
        function block(b: ConcreteBlock): Node {
            return braces([
                ...b.instructions.map(instruction),
                words('return', value(b.result), ':', name(b.layout)),
                ...(b.cleanup.length
                    ? [
                          words(
                              'cleanup',
                              ...(lensResults.has(b.result) ? ['after-restore'] : []),
                              braces(b.cleanup.map(cleanup)),
                          ),
                      ]
                    : []),
            ]);
        }
        // Assign SSA aliases up front so nested scopes follow source instruction order.
        const reserve = (b: ConcreteBlock): void => {
            for (const i of b.instructions) {
                if ('out' in i) {
                    value(i.out.id);
                    if (i.out.type.tag === 'flow') lensResults.add(i.out.id);
                }
                concreteBlocks(i).forEach(reserve);
            }
        };
        reserve(fn.body);
        const captures = fn.captures.map((c, index) =>
            typed(words(`capture${index}`, ref(c.place, 'place')), name(c.layout)),
        );
        const parameters = fn.parameters.map((p) =>
            typed(
                p.lensPlace
                    ? words('lens', ref(p.lensPlace, 'place'), pattern(p.pattern))
                    : pattern(p.pattern),
                name(p.layout),
            ),
        );
        lines.push(
            words(
                'fn',
                call(name(fn.id), parameters),
                ':',
                name(fn.abi),
                'env',
                name(fn.environment),
                ...(captures.length ? [words('captures', tuple(captures))] : []),
                ...(options.origins
                    ? [
                          words(
                              'source',
                              quote(fn.unit),
                              ...(fn.function ? [quote(fn.function)] : []),
                          ),
                      ]
                    : []),
                block(fn.body),
            ),
        );
    }
    return l.l('\n', lines);
}

/** Convenience equivalent of stringify(lconcrete(program, options)). */
export function printConcreteProgram(
    program: ConcreteProgram,
    options: ConcretePrintOptions = {},
): string {
    return stringify(lconcrete(program, options));
}
