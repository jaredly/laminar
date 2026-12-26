/**
 * Resolving `where` clauses (docs/done/where-clauses-plan.md). A definition with a clause is
 * checked once, against the methods the clause states, and each use says which members those
 * are: its evidence. Here each such definition is instantiated for the evidence it is used
 * with, so that what follows sees direct calls of members and no clause at all.
 *
 * Only constrained definitions are instantiated. Everything else keeps its identity, which
 * constants, hot reload and the unit caches go by, and stays as generic as it was. The id of
 * an instance says what it was made for and not what its body is, so an edit to the body gives
 * a new version of the same definition.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import type { LoweringMemo } from '../cache-types.ts';
import { child, key, structureKey } from '../keys.ts';
import { comparableUnions, linearUnions, requirements } from '../frontend/constraints.ts';
import { freezeTree, type SemanticType } from '../frontend/elaborated.ts';
import { stableHash } from '../stable-hash.ts';
import {
    mapSemantic,
    nestedBlocks,
    typeKey,
    type IRBlock,
    type IRScheme,
    type IRUnit,
    type Instance,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { rewrite, settleThrows } from './specialize.ts';

/** Evidence is found by a bounded search, so only a compiler fault makes this many. */
const maxInstances = 4096;

const unitType: SemanticType = { tag: 'tuple', items: [] };

/** `i`, and the evidence in it, with each type replaced. */
const mapInstance = (i: Instance, type: (t: SemanticType) => SemanticType): Instance => ({
    ...i,
    type: type(i.type),
    arguments: i.arguments.map((a) => ({ ...a, type: type(a.type) })),
    ...(i.evidence ? { evidence: i.evidence.map((e) => mapInstance(e, type)) } : {}),
});

/** `program` without `where` clauses, or `program` itself if it has none. */
export function resolveMethodEvidence<P extends TypedProgram>(
    program: P,
    lowering?: LoweringMemo,
): P {
    const constrained = new Map(
        program.units.flatMap((u) =>
            u.definition && u.signature.constraints?.length ? [[u.definition, u] as const] : [],
        ),
    );
    if (!constrained.size) return program;
    const schemes = new Map<string, IRUnit['signature']>([
        ...program.imports.map((s) => [s.definition, s] as const),
        ...program.units.flatMap((u) =>
            u.definition ? [[u.definition, u.signature] as const] : [],
        ),
    ]);
    const nominal = comparableUnions(program.imports, new Map(), program.nominalTypes);
    const linear = linearUnions(program.imports);
    const made = new Map<string, string>();
    const instances: IRUnit[] = [];

    /**
     * What a use of a constrained definition asks of the variables `ids` its types are made
     * of: the bounds and row constraints of the definition, and of the members it is given.
     */
    const inherited = (use: Instance, ids: readonly string[]) => {
        const bounds = new Map<string, NonNullable<IRScheme['bounds']>[number]>();
        const rows = new Map<number, NonNullable<IRScheme['rows']>[number]>();
        const visit = (i: Instance): void => {
            const scheme = schemes.get(i.definition);
            const given = new Map(i.arguments.map((a) => [a.parameter, a.type]));
            const argument = (parameter: number) => given.get(scheme!.quantified[parameter]!)!;
            for (const { parameter, predicate } of scheme?.bounds ?? [])
                for (const id of requirements(predicate, argument(parameter), nominal, (name) =>
                    linear.has(name),
                ) ?? [])
                    bounds.set(`${predicate} ${id}`, { parameter: ids.indexOf(id), predicate });
            for (const { parameter, lacks, kind } of scheme?.rows ?? []) {
                const type = argument(parameter);
                const rest = type.tag === 'record' ? type.rest : type;
                if (rest?.tag !== 'variable') continue;
                const at = ids.indexOf(rest.id);
                const shown = type.tag === 'record' ? type.fields.map((f) => f.name) : [];
                rows.set(at, {
                    parameter: at,
                    lacks: [
                        ...new Set([...(rows.get(at)?.lacks ?? []), ...lacks, ...shown]),
                    ].sort(),
                    ...(kind ? { kind } : {}),
                });
            }
            i.evidence?.forEach(visit);
        };
        visit(use);
        return {
            ...(bounds.size ? { bounds: [...bounds.values()] } : {}),
            ...(rows.size ? { rows: [...rows.values()] } : {}),
        };
    };

    /** A use of an instance of a constrained definition, in place of `use` of it. */
    const instantiate = (use: Instance): Instance => {
        // Generic code that uses the definition leaves the instance generic in its variables.
        const variables = new Map<string, SemanticType>();
        mapInstance(use, (t) =>
            mapSemantic(t, (id) => {
                if (!variables.has(id)) variables.set(id, { tag: 'variable', id, rigid: false });
                return undefined;
            }),
        );
        const ids = [...variables.keys()];
        const renamed = (prefix: string) => {
            const names = new Map<string, SemanticType>(
                ids.map((id, n) => [id, { tag: 'variable', id: `${prefix}${n}`, rigid: false }]),
            );
            return (t: SemanticType) => mapSemantic(t, (id) => names.get(id));
        };
        const identity = (i: Instance): string =>
            key(
                'method-identity',
                i.definition,
                child(key('arguments', ...i.arguments.map((a) => child(typeKey(a.type))))),
                child(key('evidence', ...(i.evidence ?? []).map((e) => child(identity(e))))),
            );
        const instanceKey = identity(mapInstance(use, renamed('$')));
        let definition = made.get(instanceKey);
        if (definition === undefined) {
            if (made.size >= maxInstances)
                throw new BackendDiagnostic(
                    'specialization-budget',
                    `Method evidence needs more than ${maxInstances} instances: ${use.definition}`,
                );
            definition = `${use.definition}~${stableHash(instanceKey)}`;
            // Reserved before its body is read: a recursive use has the same evidence.
            made.set(instanceKey, definition);
            build(
                definition,
                mapInstance(use, renamed(`${definition}/q`)),
                ids,
                inherited(use, ids),
            );
        }
        return {
            definition,
            arguments: ids.map((id, n) => ({
                parameter: `${definition}/q${n}`,
                type: variables.get(id)!,
            })),
            type: use.type,
        };
    };

    /** The instance `definition` that `use`, in the instance's own variables, asks for. */
    const build = (
        definition: string,
        use: Instance,
        ids: readonly string[],
        constraints: Pick<IRScheme, 'bounds' | 'rows'>,
    ): void => {
        const from = constrained.get(use.definition)!;
        const given = new Map(use.arguments.map((a) => [a.parameter, a.type]));
        const substitute = (t: SemanticType) => mapSemantic(t, (id) => given.get(id));
        const evidence = use.evidence ?? [];
        const select = (i: Instance): Instance => {
            if (i.constraint === undefined)
                return {
                    ...i,
                    type: substitute(i.type),
                    arguments: i.arguments.map((a) => ({ ...a, type: substitute(a.type) })),
                    ...(i.evidence ? { evidence: i.evidence.map(select) } : {}),
                };
            const selected = evidence[i.constraint];
            if (!selected)
                throw new BackendDiagnostic('invalid-specialization', 'Missing method evidence');
            return selected;
        };
        const {
            bounds: _bounds,
            rows: _rows,
            constraints: _methods,
            ...signature
        } = from.signature;
        const unit = rewrite(
            { ...from, signature: { ...signature, quantified: [] as string[] } },
            substitute,
            (i) => direct(select(i)),
        );
        unit.id = unit.definition = definition;
        unit.methodsResolved = true;
        unit.signature = {
            ...unit.signature,
            ...constraints,
            quantified: ids.map((_, n) => `${definition}/q${n}`),
        };
        adapt(unit.entry);
        unit.functions.forEach((f) => adapt(f.body));
        settleThrows(unit);
        freezeTree(unit);
        // The members' types say what they throw and need, which the key above leaves out.
        lowering?.refine(
            from,
            unit,
            key('method-evidence', child(structureKey(use)), child(structureKey(constraints))),
        );
        instances.push(unit);
    };
    const direct = (i: Instance): Instance => (constrained.has(i.definition) ? instantiate(i) : i);

    const uses = (value: unknown): boolean =>
        !!value &&
        typeof value === 'object' &&
        (('evidence' in value && !!value.evidence) || Object.values(value).some(uses));
    const units = program.units.flatMap((unit) => {
        if (unit.definition && constrained.has(unit.definition)) return [];
        if (!uses(unit)) return [unit];
        const resolved = freezeTree(rewrite(unit, (t) => t, direct));
        lowering?.refine(unit, resolved, 'method-evidence');
        return [resolved];
    });
    return { ...program, units: [...instances, ...units] };
}

/** A member may throw or need less than its clause allows: then its value is widened. */
function adapt(block: IRBlock): void {
    block.instructions = block.instructions.flatMap((i) => {
        nestedBlocks(i).forEach(adapt);
        if (
            i.op !== 'global' ||
            i.out.type.tag !== 'plain' ||
            i.out.type.value.tag !== 'fn' ||
            i.instance.type.tag !== 'fn'
        )
            return [i];
        const actual = i.instance.type,
            required = i.out.type.value;
        if (
            typeKey(actual.needs ?? unitType) === typeKey(required.needs ?? unitType) &&
            typeKey(actual.throws ?? unitType) === typeKey(required.throws ?? unitType)
        )
            return [i];
        const out = { ...i.out, id: `${i.out.id}/member`, type: { ...i.out.type, value: actual } };
        return [
            { ...i, out },
            { op: 'widen' as const, origin: i.origin, out: i.out, value: out.id },
        ];
    });
}
