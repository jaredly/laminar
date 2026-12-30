/**
 * Removes structural unions from a specialized program, where every row is known. Each set of
 * labels and arities becomes one generic nominal union with a type parameter per argument, its
 * cases in label order, which fixes the tags. The union with no cases has no values and becomes
 * unit. Layouts and backends then see ordinary unions.
 *
 * A constructor of a synthesized union is imported as `constructor/<union>/<label>`, so two
 * unions can share a label. Its layout field, and anything printed, is the label alone.
 */
import { throwsProperty, type SemanticType } from '../core/semantic.ts';
import { BackendDiagnostic } from '../core/errors.ts';
import { lowerImportNeeds } from '../specialize/lower-needs.ts';
import { onePattern } from '../typed-ir/expand-arms.ts';
import { mapArmPattern, mapSemantic, typeKey } from '../typed-ir/typed-ir.ts';
import type {
    Cleanup,
    Instance,
    Instruction,
    IRBlock,
    IRPattern,
    IRScheme,
    IRUnit,
    TypedProgram,
    ValueId,
} from '../typed-ir/typed-ir.ts';
import { constructorDefinition, isConstructor } from '../definition-names.ts';

type Shape = { name: string; cases: { label: string; arity: number }[] };

const fail = (message: string, origin?: string): never => {
    throw new BackendDiagnostic('union-erasure', message, origin);
};

/**
 * The cases of an erased union and what each holds, read from its type: its name lists them
 * with their arities, and its arguments are what they hold, in that order.
 */
export function erasedCases(type: SemanticType): Map<string, SemanticType[]> | undefined {
    if (type.tag !== 'con' || !type.name.startsWith('$')) return undefined;
    let at = 0;
    return new Map(
        type.name
            .slice(1)
            .split('$')
            .map((part) => {
                const dot = part.lastIndexOf('.');
                const arity = Number(part.slice(dot + 1));
                return [part.slice(0, dot), type.args.slice(at, (at += arity))] as const;
            }),
    );
}

/** Whether a row, erased or not, lists the case `label`. */
export const listsError = (row: SemanticType | undefined, label: string): boolean =>
    row?.tag === 'record'
        ? row.fields.some((f) => f.name === label)
        : !!row && !!erasedCases(row)?.has(label);

/** The type of a function that throws what `type` does apart from the case `label`. */
export function withoutError(
    type: SemanticType & { tag: 'fn' },
    label: string,
): SemanticType & { tag: 'fn' } {
    const { throws, ...silent } = type;
    if (!throws) return type;
    if (throws.tag === 'record') {
        const fields = throws.fields.filter((f) => f.name !== label);
        return { ...silent, ...throwsProperty({ ...throws, fields }) };
    }
    const cases = erasedCases(throws);
    if (!cases?.delete(label)) return type;
    if (!cases.size) return silent;
    const kept = [...cases].map(([name, items]) => ({ label: name, arity: items.length }));
    const erased = { tag: 'con' as const, name: shapeName(kept), args: [...cases.values()].flat() };
    return { ...silent, throws: erased };
}

/** Names start with `$`, which no declared type's name can. */
const shapeName = (cases: Shape['cases']): string =>
    `$${cases.map((c) => `${c.label}.${c.arity}`).join('$')}`;

/**
 * One import per case, in label order. All of a union's constructors take all its parameters,
 * which each names after itself, as every definition does.
 */
function constructorsOf(shape: Shape): IRScheme[] {
    const count = shape.cases.reduce((n, c) => n + c.arity, 0);
    let at = 0;
    return shape.cases.map((c) => {
        const definition = constructorDefinition(shape.name, c.label);
        const quantified = Array.from({ length: count }, (_, i) => `${definition}/q${i}`);
        const variables = quantified.map((id): SemanticType => ({
            tag: 'variable',
            id,
            rigid: false,
        }));
        return {
            definition,
            quantified,
            type: {
                tag: 'fn',
                args: variables
                    .slice(at, (at += c.arity))
                    .map((value) => ({ tag: 'plain', value, mode: 'shared' })),
                result: {
                    tag: 'plain',
                    value: { tag: 'con', name: shape.name, args: variables },
                },
            },
        };
    });
}

/**
 * By constructor, the parameters it is instantiated with that stand for a row of cases, such as
 * what a function its union holds throws. The union's type holds the union of that row, and an
 * argument for the parameter becomes it too, so that filling the parameter into the
 * constructor's signature gives a type that is already erased.
 */
function rowParameters(imports: readonly IRScheme[]): Map<string, Set<string>> {
    return new Map(
        imports.flatMap((s) => {
            const rows = isConstructor(s.definition)
                ? (s.rows ?? []).filter((r) => r.kind === 'union')
                : [];
            return rows.length
                ? [[s.definition, new Set(rows.map((r) => s.quantified[r.parameter]!))] as const]
                : [];
        }),
    );
}

export class UnionEraser {
    private readonly shapes = new Map<string, Shape>();
    /** The constructors of the nominal types, as the program declares them. */
    private readonly nominal: ReadonlyMap<string, IRScheme>;
    private readonly rows: Map<string, Set<string>>;
    private next = 0;

    constructor(imports: readonly IRScheme[]) {
        this.rows = rowParameters(imports);
        this.nominal = new Map(
            imports.flatMap((i) =>
                isConstructor(i.definition) ? [[i.definition, i] as const] : [],
            ),
        );
    }

    /** The argument for a row parameter, which may already be erased or still be open. */
    private argument(row: SemanticType): SemanticType {
        if (row.tag === 'record') return this.union(row);
        return this.types(row);
    }

    /** Every union within `value`, a type or something holding types, as a nominal one. */
    types<T>(value: T): T {
        if (Array.isArray(value)) return value.map((v) => this.types(v)) as T;
        if (!value || typeof value !== 'object') return value;
        const node = value as Record<string, unknown>;
        // A row parameter on its own is the union it will be filled in with.
        if (node.tag === 'union') {
            const row = node.row as SemanticType;
            return (row.tag === 'variable' ? row : this.union(row)) as T;
        }
        // What a function throws is a union too, laid out as any other.
        const thrown = node.tag === 'fn' ? (node.throws as SemanticType | undefined) : undefined;
        if (thrown?.tag === 'record') {
            const { throws: _, ...fn } = node;
            const erased = this.union(thrown);
            return {
                ...(this.types(fn as Record<string, unknown>) as object),
                ...(erased.tag === 'con' ? { throws: erased } : {}),
            } as T;
        }
        const entries = Object.fromEntries(
            Object.entries(node).map(([k, v]) => [k, k === 'runtimeAuthority' ? v : this.types(v)]),
        );
        // A constructor of such a union: its row parameters are ordinary ones from here on.
        const definition = (node.definition ?? node.source) as string | undefined;
        const rows = definition ? this.rows.get(definition) : undefined;
        if (rows && Array.isArray(node.arguments))
            entries.arguments = node.arguments.map((a, n) => {
                // An instance names its parameters; a specialization lists them in order.
                const named = a as { parameter?: string; type?: SemanticType };
                if (named.parameter && named.type)
                    return rows.has(named.parameter)
                        ? { parameter: named.parameter, type: this.argument(named.type) }
                        : this.types(a);
                return rows.has(`${definition}/q${n}`)
                    ? this.argument(a as SemanticType)
                    : this.types(a);
            });
        if (rows && Array.isArray(node.quantified)) delete entries.rows;
        return entries as T;
    }
    private union(row: SemanticType): SemanticType {
        if (row.tag !== 'record' || row.rest) return fail('A union is still open');
        const cases = row.fields.map((f) => {
            if (f.type.tag !== 'tuple') return fail('A union case lacks its arguments');
            return { label: f.name, items: this.types(f.type.items) };
        });
        // No value of it exists, so any layout will do.
        if (!cases.length) return { tag: 'tuple', items: [] };
        const shape = cases.map((c) => ({ label: c.label, arity: c.items.length }));
        const name = shapeName(shape);
        this.shapes.set(name, { name, cases: shape });
        return { tag: 'con', name, args: cases.flatMap((c) => c.items) };
    }
    /** The constructors of every union erased so far, in a stable order. */
    constructors(): IRScheme[] {
        return [...this.shapes.values()]
            .sort((a, b) => (a.name < b.name ? -1 : 1))
            .flatMap(constructorsOf);
    }
    /** How the program uses the case `label` of the nominal type `type`. */
    private nominalInstance(
        type: SemanticType & { tag: 'con' },
        label: string,
        origin: string,
    ): Instance {
        const definition = constructorDefinition(type.name, label);
        const declared =
            this.nominal.get(definition) ?? fail(`${type.name} has no case ${label}`, origin);
        const scheme = this.types(lowerImportNeeds([structuredClone(declared)])[0]!);
        const generic = scheme.type as SemanticType & { tag: 'fn' };
        const result = (generic.result as { value: SemanticType & { tag: 'con' } }).value;
        const filled = new Map(
            result.args.flatMap((a, i) =>
                a.tag === 'variable' ? [[a.id, type.args[i]!] as const] : [],
            ),
        );
        return {
            definition,
            arguments: scheme.quantified.map((parameter) => ({
                parameter,
                type: filled.get(parameter)!,
            })),
            type: mapSemantic(generic, (id) => filled.get(id)),
        };
    }
    /** `type` is an erased union; this is how the program uses its case `label`. */
    private instance(type: SemanticType, label: string, origin: string): Instance {
        const shape =
            (type.tag === 'con' ? this.shapes.get(type.name) : undefined) ??
            fail(`Case ${label} is not of a union`, origin);
        const args = (type as SemanticType & { tag: 'con' }).args;
        const scheme =
            constructorsOf(shape).find((s) => s.definition.endsWith(`/${label}`)) ??
            fail(`The union has no case ${label}`, origin);
        const substitution = new Map(scheme.quantified.map((p, i) => [p, args[i]!]));
        const generic = scheme.type as SemanticType & { tag: 'fn' };
        return {
            definition: scheme.definition,
            arguments: scheme.quantified.map((parameter) => ({
                parameter,
                type: substitution.get(parameter)!,
            })),
            type: {
                tag: 'fn',
                args: generic.args.map((a) => ({
                    tag: 'plain',
                    value: substitution.get(
                        (a as { value: SemanticType & { tag: 'variable' } }).value.id,
                    )!,
                    mode: 'shared',
                })),
                result: { tag: 'plain', value: type },
            },
        };
    }

    /**
     * A `...rest` arm over a union with fewer cases than the value it takes, which may be
     * of a nominal type. Their layouts differ, so the value is bound as it is and rebuilt,
     * case by case, in the structural union.
     */
    private narrowed(
        whole: SemanticType,
        inner: IRPattern,
        body: IRBlock,
        unit: IRUnit,
        origin: string,
    ): { pattern: IRPattern; body: IRBlock } {
        const fresh = (kind: string) => `${unit.id}/union-${kind}${this.next++}`;
        const output = (type: SemanticType) => ({
            id: fresh('value'),
            type: { tag: 'plain' as const, value: type },
        });
        const move = (into: Instruction[], place: string, type: SemanticType): ValueId => {
            const out = output(type);
            into.push({ op: 'move', slot: { place, path: [] }, origin, out });
            return out.id;
        };
        const drop = (place: string): Cleanup => ({
            kind: 'drop-place',
            slot: { place, path: [] },
        });
        const held = fresh('held');
        const prefix: Instruction[] = [];
        const value = move(prefix, held, whole);
        const converted = output(inner.type);
        prefix.push({
            op: 'case',
            origin,
            value,
            out: converted,
            cases: this.casesOf(inner.type, origin).map((label) => {
                // A case holds the same types in both unions.
                const taken =
                        whole.tag === 'con' && !this.shapes.has(whole.name)
                            ? this.nominalInstance(whole, label, origin)
                            : this.instance(whole, label, origin),
                    made = this.instance(inner.type, label, origin);
                const items = (made.type as SemanticType & { tag: 'fn' }).args.map((a) => ({
                    type: (a as { value: SemanticType }).value,
                    place: fresh('item'),
                }));
                const instructions: Instruction[] = [];
                const values = items.map((item) => move(instructions, item.place, item.type));
                const out = output(inner.type);
                instructions.push({
                    op: 'construct',
                    name: label,
                    items: values,
                    instance: made,
                    origin,
                    out,
                });
                return {
                    pattern: {
                        kind: 'constructor',
                        type: whole,
                        name: label,
                        instance: taken,
                        items: items.map((item): IRPattern => ({
                            kind: 'bind',
                            type: item.type,
                            slot: { place: item.place, path: [] },
                        })),
                    },
                    body: {
                        origin,
                        instructions,
                        result: out.id,
                        cleanup: items.map((item) => drop(item.place)),
                    },
                };
            }),
        });
        prefix.push({ op: 'bind', origin, value: converted.id, pattern: inner });
        return {
            pattern: { kind: 'bind', type: whole, slot: { place: held, path: [] } },
            body: {
                ...body,
                instructions: [...prefix, ...body.instructions],
                // Moved out above, so a block that never returns has nothing left to drop.
                cleanup: body.diverges ? body.cleanup : [drop(held), ...body.cleanup],
            },
        };
    }
    private casesOf(type: SemanticType, origin: string): string[] {
        const shape =
            (type.tag === 'con' ? this.shapes.get(type.name) : undefined) ??
            fail('Expected a union', origin);
        return shape.cases.map((c) => c.label);
    }

    /**
     * `program` holds no row variables. The result includes the imports of every union erased,
     * here or earlier.
     */
    program(program: TypedProgram): TypedProgram {
        const typed = this.types(program);
        const pattern = (p: IRPattern, origin: string): IRPattern => {
            switch (p.kind) {
                case 'variant': {
                    const items = p.items.map((i) => pattern(i, origin));
                    // The empty union is unit, and nothing can be one of its cases.
                    return {
                        ...p,
                        kind: 'constructor',
                        items,
                        instance: this.instance(p.type, p.name, origin),
                    };
                }
                case 'constructor':
                case 'tuple':
                    return { ...p, items: p.items.map((i) => pattern(i, origin)) };
                case 'record':
                    return {
                        ...p,
                        fields: p.fields.map((f) => ({
                            name: f.name,
                            pattern: pattern(f.pattern, origin),
                        })),
                        ...(p.rest ? { rest: pattern(p.rest, origin) } : {}),
                    };
                default:
                    return p;
            }
        };
        const arms = (
            i: Instruction & { op: 'case' },
            unit: IRUnit,
        ): (Instruction & { op: 'case' })['cases'] =>
            i.cases.flatMap((arm) => {
                const p = arm.pattern;
                const body = block(arm.body, unit);
                if (p.kind !== 'others')
                    return [
                        { ...arm, pattern: mapArmPattern(p, (q) => pattern(q, i.origin)), body },
                    ];
                const inner = pattern(p.inner, i.origin);
                // A structural union that loses no case is laid out as it was.
                const same = typeKey(p.type) === typeKey(inner.type);
                if (same) return [{ ...arm, pattern: inner, body }];
                // Nothing is left over, so no value reaches the arm.
                if (inner.type.tag === 'tuple') return [];
                return [{ ...arm, ...this.narrowed(p.type, inner, body, unit, i.origin) }];
            });
        const instruction = (i: Instruction, unit: IRUnit): Instruction => {
            if (i.op === 'variant') {
                if (i.out.type.tag !== 'plain') return fail('A case produced a lens', i.origin);
                return {
                    ...i,
                    op: 'construct',
                    instance: this.instance(i.out.type.value, i.name, i.origin),
                };
            }
            if (i.op === 'lens-variant') {
                if (i.out.type.tag !== 'flow') return fail('A lens case produced data', i.origin);
                return {
                    ...i,
                    op: 'lens-construct',
                    instance: this.instance(i.out.type.read, i.name, i.origin),
                    writeInstance: this.instance(i.out.type.write, i.name, i.origin),
                };
            }
            if (i.op === 'bind') return { ...i, pattern: pattern(i.pattern, i.origin) };
            if (i.op === 'scope' || i.op === 'loop' || i.op === 'inject')
                return { ...i, body: block(i.body, unit) };
            if (i.op === 'try')
                return { ...i, body: block(i.body, unit), handler: block(i.handler, unit) };
            if (i.op === 'aslens') return { ...i, cleanup: block(i.cleanup, unit) };
            if (i.op === 'case') return { ...i, cases: arms(i, unit) };
            if (i.op === 'case-focus')
                return {
                    ...i,
                    cases: i.cases.map((arm) => ({
                        ...arm,
                        pattern: pattern(onePattern(arm.pattern, i.origin), i.origin),
                        written: pattern(onePattern(arm.written, i.origin), i.origin),
                        body: block(arm.body, unit),
                    })),
                };
            return i;
        };
        const block = (b: IRBlock, unit: IRUnit): IRBlock => ({
            ...b,
            instructions: b.instructions.map((i) => instruction(i, unit)),
        });
        const unit = (u: IRUnit): IRUnit => ({
            ...u,
            entry: block(u.entry, u),
            functions: u.functions.map((f) => ({
                ...f,
                parameters: f.parameters.map((p) => ({
                    ...p,
                    pattern: pattern(p.pattern, f.origin),
                })),
                body: block(f.body, u),
            })),
        });
        const units = typed.units.map(unit);
        // This eraser also visits detached generic declarations. Only attach the
        // structural families referenced by this program, so unused native error
        // contracts do not introduce generic imports or unrelated layouts.
        const used = new Set<string>();
        const visit = (value: unknown): void => {
            if (!value || typeof value !== 'object') return;
            const node = value as Record<string, unknown>;
            if (node.tag === 'con' && typeof node.name === 'string') used.add(node.name);
            Object.values(node).forEach(visit);
        };
        visit([typed.imports, units]);
        const constructors = this.constructors().filter((s) =>
            used.has(s.definition.split('/')[1]!),
        );
        return { ...typed, imports: [...typed.imports, ...constructors], units };
    }
}
