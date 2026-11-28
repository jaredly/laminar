/**
 * Removes structural unions from a specialized program, where every row is known. Each set of
 * labels and arities becomes one generic nominal union with a type parameter per argument, its
 * cases in label order, which fixes the tags. The union with no cases has no values and becomes
 * unit. Layouts and backends then see ordinary unions.
 *
 * A constructor of a synthesized union is imported as `constructor/<union>/<label>`, so two
 * unions can share a label. Its layout field, and anything printed, is the label alone.
 */
import type { SemanticType } from './elaborated.ts';
import { BackendDiagnostic } from './backend/target.ts';
import type {
    Instance,
    Instruction,
    IRBlock,
    IRPattern,
    IRScheme,
    IRUnit,
    TypedProgram,
} from './typed-ir.ts';

type Shape = { name: string; cases: { label: string; arity: number }[] };

const fail = (message: string, origin?: string): never => {
    throw new BackendDiagnostic('union-erasure', message, origin);
};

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
        const definition = `constructor/${shape.name}/${c.label}`;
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

export class UnionEraser {
    private readonly shapes = new Map<string, Shape>();

    /** Every union within `value`, a type or something holding types, as a nominal one. */
    types<T>(value: T): T {
        if (Array.isArray(value)) return value.map((v) => this.types(v)) as T;
        if (!value || typeof value !== 'object') return value;
        const node = value as Record<string, unknown>;
        if (node.tag === 'union') return this.union(node.row as SemanticType) as T;
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, this.types(v)])) as T;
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
        const instruction = (i: Instruction): Instruction => {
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
            if (i.op === 'scope' || i.op === 'inject') return { ...i, body: block(i.body) };
            if (i.op === 'aslens')
                return {
                    ...i,
                    cleanup: block(i.cleanup),
                    ...(i.reconstruction
                        ? { reconstruction: pattern(i.reconstruction, i.origin) }
                        : {}),
                };
            if (i.op === 'case')
                return {
                    ...i,
                    cases: i.cases.map((arm) => ({
                        ...arm,
                        pattern: pattern(arm.pattern, i.origin),
                        body: block(arm.body),
                    })),
                };
            return i;
        };
        const block = (b: IRBlock): IRBlock => ({
            ...b,
            instructions: b.instructions.map(instruction),
        });
        const unit = (u: IRUnit): IRUnit => ({
            ...u,
            entry: block(u.entry),
            functions: u.functions.map((f) => ({
                ...f,
                parameters: f.parameters.map((p) => ({
                    ...p,
                    pattern: pattern(p.pattern, f.origin),
                })),
                body: block(f.body),
            })),
        });
        const units = typed.units.map(unit);
        return { ...typed, imports: [...typed.imports, ...this.constructors()], units };
    }
}
