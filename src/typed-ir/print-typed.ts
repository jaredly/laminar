import { dsl as l, stringify, type Node } from '@/parser-generator/lexer.ts';
import { displayChar } from '../frontend/display.ts';
import type { SemanticType, SemanticFlow } from '../frontend/elaborated.ts';
import {
    armPatterns,
    eachSource,
    nestedBlocks,
    type TypedProgram,
    type IRUnit,
    type IRBlock,
    type Instruction,
    type IRArmPattern,
    type IRPattern,
    type SlotRef,
    type Cleanup,
    type UnwindStep,
    type Instance,
    type EncodedLiteral,
    stepName,
} from './typed-ir.ts';

const words = (...items: (Node | string)[]): Node => l.l(' ', items);
const tuple = (items: (Node | string)[]): Node => l.l('(,', items);
const braces = (items: Node[]): Node => l.l('{\n', items);
const call = (name: Node | string, args: (Node | string)[]): Node => l.l('', [name, tuple(args)]);
const typed = (name: Node | string, type: Node): Node => l.l(':', [name, type]);
const quote = (text: string): Node => l.l('"', [text]);

type TypeDisplay = (name: string, kind: 'type' | 'variable') => string;

function semanticType(
    t: SemanticType,
    names: ReadonlyMap<string, string>,
    display?: TypeDisplay,
): Node {
    const semantic = (t: SemanticType) => semanticType(t, names, display);
    const flow = (t: SemanticFlow) => semanticFlow(t, names, display);
    switch (t.tag) {
        case 'variable':
            return l.i(names.get(t.id) ?? display?.(t.id, 'variable') ?? t.id);
        case 'con':
            return t.args.length
                ? call(display?.(t.name, 'type') ?? t.name, t.args.map(semantic))
                : l.i(display?.(t.name, 'type') ?? t.name);
        case 'tuple':
            return tuple(t.items.map(semantic));
        case 'record':
            return l.l('{,', [
                ...t.fields.map((f) => typed(f.name, semantic(f.type))),
                ...(t.rest ? [words('..', semantic(t.rest))] : []),
            ]);
        case 'union':
            return words('union', semantic(t.row));
        case 'needs':
            return words(
                'needs',
                tuple([
                    ...t.entries.map((e) => typed(e.name, semantic(e.type))),
                    ...(t.rest ? [words('..', semantic(t.rest))] : []),
                ]),
            );
        case 'fn':
            return words(
                ...(t.capture ? [t.capture] : []),
                tuple(t.args.map(flow)),
                '->',
                flow(t.result),
                ...(t.needs ? [semantic(t.needs)] : []),
                ...(t.throws ? [words('throws', semantic(t.throws))] : []),
            );
    }
}
function semanticFlow(
    t: SemanticFlow,
    names: ReadonlyMap<string, string>,
    display?: TypeDisplay,
): Node {
    const semantic = (t: SemanticType) => semanticType(t, names, display);
    return t.tag === 'plain'
        ? words(...(t.mode ? [t.mode] : []), semantic(t.value))
        : words(
              ...(t.lensMode ? [t.lensMode === 'own' ? 'owned' : 'read'] : []),
              semantic(t.read),
              '/',
              semantic(t.write),
              ...(t.replaceable === false ? ['fixed'] : []),
              ...(t.replaceability ? [words('permission', semantic(t.replaceability))] : []),
          );
}
/**
 * A one-line rendering of one semantic type, naming its quantified parameters as `printType`
 * does. Types without a checker scheme, such as a file's entry expression, print this way.
 */
export function printSemanticType(
    type: SemanticType,
    quantified: readonly string[] = [],
    display?: TypeDisplay,
): string {
    const names = new Map(
        quantified.map((id, index) => [
            id,
            String.fromCharCode(97 + (index % 26)) + (index >= 26 ? Math.floor(index / 26) : ''),
        ]),
    );
    return stringify(semanticType(type, names, display));
}

/** Display a solved occurrence, using stable names for all type variables it mentions. */
export function printSemanticFlow(
    flow: SemanticFlow,
    displayName: (name: string) => string,
): string {
    const names = new Map<string, string>();
    return stringify(
        semanticFlow(flow, names, (name, kind) => {
            if (kind === 'type') return displayName(name);
            const existing = names.get(name);
            if (existing) return existing;
            const index = names.size;
            const variable =
                String.fromCharCode(97 + (index % 26)) +
                (index >= 26 ? Math.floor(index / 26) : '');
            names.set(name, variable);
            return variable;
        }),
    );
}

function literal(v: EncodedLiteral | string | boolean | null): Node {
    if (typeof v === 'string') return quote(v);
    if (v === null) return tuple([]);
    if (typeof v !== 'object') return l.i(String(v));
    if ('int' in v) return typed(v.int, l.i('Int'));
    if ('word' in v) return typed(v.word, l.i(v.type));
    if ('char' in v) return l.i(displayChar(v.char));
    return l.i(v.number);
}

/**
 * A readable view of generic typed IR, built with the shared lexer-node DSL.
 * Source locations and the import catalog are omitted; global uses carry their instance types.
 */
export function ltyped(program: TypedProgram): Node {
    const typeNames = new Map<string, string>();
    for (const unit of program.units) {
        for (const id of unit.signature.quantified) typeNames.set(id, `t${typeNames.size}`);
    }
    const semantic = (t: SemanticType) => semanticType(t, typeNames);
    const flow = (t: SemanticFlow) => semanticFlow(t, typeNames);
    const parameter = (id: string) => typeNames.get(id) ?? id;
    const unitNames = new Map(
        program.units.map((u, index) => [u.id, u.definition ?? `entry${index}`]),
    );
    const unit = (u: IRUnit): Node => {
        const names = new Map<string, string>();
        const counts = new Map<string, number>();
        const ref = (id: string, prefix: string): string => {
            if (!names.has(id)) {
                const index = counts.get(prefix) ?? 0;
                counts.set(prefix, index + 1);
                names.set(id, `${prefix}${index}`);
            }
            return names.get(id)!;
        };
        const value = (id: string) => ref(id, '%');
        const place = (id: string) => ref(id, '$p');
        const loan = (id: string) => ref(id, 'loan');
        const fn = (id: string) => ref(id, 'lambda');
        u.functions.forEach((f) => fn(f.id));
        const slot = (s: SlotRef): Node =>
            l.l('', [
                place(s.place),
                ...s.path.map((p) => `.${stepName(p)}`),
                ...(s.permit ? [`@${loan(s.permit)}`] : []),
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
                case 'variant':
                    return call(p.name, p.items.map(pattern));
                case 'record':
                    return l.l('{,', [
                        ...p.fields.map((f) => typed(f.name, pattern(f.pattern))),
                        ...(p.rest ? [words('..', pattern(p.rest))] : []),
                    ]);
                case 'others':
                    return words('others', tuple(p.excluded), pattern(p.inner));
            }
        };
        const armPattern = (p: IRArmPattern): Node =>
            words(...armPatterns(p).flatMap((q, i) => (i ? [l.i('|'), pattern(q)] : [pattern(q)])));
        const instance = (i: Instance): Node =>
            words(
                i.constraint !== undefined ? `constraint[${i.constraint}]` : i.definition,
                ...(i.arguments.length
                    ? [
                          l.l(
                              '<,',
                              i.arguments.map((a) =>
                                  typed(parameter(a.parameter), semantic(a.type)),
                              ),
                          ),
                      ]
                    : []),
                ...(i.evidence?.length ? [words('evidence', tuple(i.evidence.map(instance)))] : []),
                ...(i.each?.length ? [words('each', tuple(i.each.map(parameter)))] : []),
            );
        const cleanup = (c: Cleanup): Node =>
            c.kind === 'release'
                ? words('release', loan(c.loan))
                : c.kind === 'restored'
                  ? words('restored', slot(c.slot), ':', semantic(c.type))
                  : words(c.kind === 'drop-place' ? 'drop' : 'end', slot(c.slot));
        const unwind = (steps: UnwindStep[]): Node =>
            words(
                'unwind',
                braces(
                    steps.map((s) =>
                        s.kind === 'discard' ? words('discard', value(s.value)) : cleanup(s),
                    ),
                ),
            );
        const instruction = (i: Instruction): Node => {
            let expression: Node;
            switch (i.op) {
                case 'bind':
                    return words(
                        'bind',
                        typed(pattern(i.pattern), semantic(i.pattern.type)),
                        '=',
                        value(i.value),
                    );
                case 'borrow':
                    return words('borrow', loan(i.loan), '=', value(i.lens));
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
                case 'lens-construct':
                    expression = words(
                        i.op,
                        instance(i.instance),
                        tuple(i.items.map(value)),
                        ...(i.op === 'lens-construct'
                            ? [words('write', instance(i.writeInstance))]
                            : []),
                    );
                    break;
                case 'variant':
                case 'lens-variant':
                    expression = words(i.op, call(i.name, i.items.map(value)));
                    break;
                case 'global':
                    expression = words('global', instance(i.instance));
                    break;
                case 'native':
                    expression = words(
                        'native',
                        instance(i.instance),
                        tuple(i.args.map(value)),
                        ...(i.share ? ['shared'] : []),
                        ...(i.unwind ? [unwind(i.unwind)] : []),
                    );
                    break;
                case 'copy-read':
                case 'borrow-read':
                case 'scalar-read':
                case 'move':
                case 'acquire':
                    expression = words(i.op, slot(i.slot));
                    break;
                case 'lens-tuple':
                    expression = call(i.op, i.items.map(value));
                    break;
                case 'record':
                    expression = words(
                        'record',
                        braces(
                            i.parts.map((p) =>
                                p.kind === 'spread'
                                    ? words(
                                          'spread',
                                          'slot' in p.source
                                              ? slot(p.source.slot)
                                              : value(p.source.value),
                                          ':',
                                          semantic(p.type),
                                      )
                                    : words(p.name, p.op, ...(p.value ? [value(p.value)] : [])),
                            ),
                        ),
                    );
                    break;
                case 'need':
                    expression = words('need', quote(i.name));
                    break;
                case 'inject':
                    expression = words('inject', quote(i.name), '=', value(i.value), block(i.body));
                    break;
                case 'supply':
                case 'widen':
                    expression = words(i.op, value(i.value));
                    break;
                case 'swap':
                    expression = call('swap', [value(i.lens), value(i.value)]);
                    break;
                case 'give':
                    expression = words(
                        'give',
                        'loan' in i.from ? loan(i.from.loan) : place(i.from.place),
                    );
                    break;
                case 'call':
                    expression = words(
                        'call',
                        call(value(i.callee), i.args.map(value)),
                        ...(i.share ? ['shared'] : []),
                        ...(i.handed ? ['handed', tuple(i.handed.map(String))] : []),
                        ...(i.unwind ? [unwind(i.unwind)] : []),
                    );
                    break;
                case 'closure':
                    expression = words(
                        'closure',
                        fn(i.function),
                        braces(i.captures.map((c) => words(place(c.place), '<-', value(c.value)))),
                    );
                    break;
                case 'scope':
                    expression = words('scope', block(i.body));
                    break;
                case 'loop':
                    expression = i.each
                        ? words(
                              'loop',
                              ...(i.each.kind === 'table' && i.each.take ? ['take'] : ['each']),
                              ...(i.each.kind === 'list'
                                  ? [typed(value(i.each.element.id), flow(i.each.element.type))]
                                  : (['key', 'value'] as const).flatMap((name) => {
                                        const part = i.each!.kind === 'table' && i.each![name];
                                        return part
                                            ? [name, typed(value(part.id), flow(part.type))]
                                            : [];
                                    })),
                              'of',
                              value(eachSource(i.each)),
                              block(i.body),
                          )
                        : words('loop', block(i.body));
                    break;
                case 'aslens':
                    expression = words(
                        'aslens',
                        value(i.initial),
                        'backing',
                        place(i.backing),
                        'holds',
                        tuple(
                            i.holds.map((h) =>
                                h.unreached ? words('unreached', slot(h)) : slot(h),
                            ),
                        ),
                        'deferred',
                        block(i.cleanup),
                    );
                    break;
                case 'case':
                case 'case-focus':
                    expression = words(
                        i.op,
                        value(i.value),
                        braces(
                            i.cases.map((c) =>
                                words(
                                    armPattern(c.pattern),
                                    ...('written' in c
                                        ? [
                                              words(
                                                  'writes',
                                                  armPattern(c.written),
                                                  'as',
                                                  place(c.place),
                                                  loan(c.loan),
                                              ),
                                          ]
                                        : []),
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
                        typed(value(i.caught.id), flow(i.caught.type)),
                        block(i.handler),
                    );
                    break;
                default: {
                    const unknown: never = i;
                    throw new Error(`Unknown typed operation: ${unknown}`);
                }
            }
            return words(typed(value(i.out.id), flow(i.out.type)), '=', expression);
        };
        function block(b: IRBlock): Node {
            return braces([
                ...b.instructions.map(instruction),
                words('return', value(b.result), ...(b.diverges ? ['unreachable'] : [])),
                ...(b.cleanup.length ? [words('cleanup', braces(b.cleanup.map(cleanup)))] : []),
            ]);
        }
        const reserve = (b: IRBlock): void => {
            for (const i of b.instructions) {
                if ('out' in i) value(i.out.id);
                nestedBlocks(i).forEach(reserve);
            }
        };
        reserve(u.entry);
        u.functions.forEach((f) => reserve(f.body));
        const sig = u.signature;
        return words(
            'unit',
            unitNames.get(u.id)!,
            ...(sig.quantified.length
                ? [words('forall', tuple(sig.quantified.map(parameter)))]
                : []),
            ':',
            semantic(sig.type),
            ...(sig.bounds?.length
                ? [
                      words(
                          'where',
                          tuple(
                              sig.bounds.map((b) =>
                                  call(b.predicate, [parameter(sig.quantified[b.parameter])]),
                              ),
                          ),
                      ),
                  ]
                : []),
            ...(sig.constraints?.length
                ? [
                      words(
                          'where',
                          tuple(
                              sig.constraints.map((c) =>
                                  typed(
                                      words(semantic(c.receiver), '.', c.member),
                                      c.each?.length
                                          ? words(
                                                'each',
                                                tuple(c.each.map(parameter)),
                                                semantic(c.type),
                                            )
                                          : semantic(c.type),
                                  ),
                              ),
                          ),
                      ),
                  ]
                : []),
            ...(sig.rows?.length ? [words('rows', metadata(sig.rows))] : []),
            ...(sig.callsOnce?.length
                ? [words('calls-once', tuple(sig.callsOnce.map(String)))]
                : []),
            braces([
                ...u.functions.map((f) =>
                    words(
                        'fn',
                        fn(f.id),
                        ':',
                        semantic(f.type),
                        'captures',
                        tuple(
                            f.captures.map((c) =>
                                typed(
                                    place(c.place),
                                    c.lens
                                        ? words(semantic(c.type), '/', semantic(c.lens.write))
                                        : semantic(c.type),
                                ),
                            ),
                        ),
                        'parameters',
                        tuple(
                            f.parameters.map((p) =>
                                words(
                                    ...(p.lensPlace ? ['lens', place(p.lensPlace)] : []),
                                    typed(pattern(p.pattern), semantic(p.pattern.type)),
                                ),
                            ),
                        ),
                        ...(f.handed ? ['handed', tuple(f.handed.map(String))] : []),
                        block(f.body),
                    ),
                ),
                words('entry', block(u.entry)),
                ...(u.shared ? [words('shared', tuple(u.shared.map(place)))] : []),
            ]),
        );
    };
    return l.l('\n', [
        words('typed-ir', String(program.schemaVersion)),
        ...(program.ints ? [words('ints', program.ints)] : []),
        ...program.units.map(unit),
    ]);
}

// Row constraints contain solver metadata rather than executable instructions.
function metadata(value: unknown): Node {
    if (Array.isArray(value)) return tuple(value.map(metadata));
    if (value && typeof value === 'object')
        return braces(Object.entries(value).map(([key, v]) => typed(key, metadata(v))));
    return l.i(String(value));
}

export function printTypedProgram(program: TypedProgram): string {
    return stringify(ltyped(program));
}
