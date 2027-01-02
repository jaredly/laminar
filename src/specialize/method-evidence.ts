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
import { freezeChecked, type SemanticType } from '../frontend/elaborated.ts';
import { decodeDefinitionIdentity } from '../frontend/identity.ts';
import { walkerModuleId } from '../frontend/walker-library.ts';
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

/**
 * `i`, and the evidence in it, with each free variable that `variable` answers for replaced. What
 * evidence binds (`Instance.each`) is left alone.
 */
const mapInstance = (
    i: Instance,
    variable: (id: string) => SemanticType | undefined,
    bound: ReadonlySet<string> = new Set(),
): Instance => {
    const within = i.each ? new Set([...bound, ...i.each]) : bound;
    const type = (t: SemanticType) =>
        mapSemantic(t, (id) => (within.has(id) ? undefined : variable(id)));
    return {
        ...i,
        type: type(i.type),
        arguments: i.arguments.map((a) => ({ ...a, type: type(a.type) })),
        ...(i.evidence
            ? { evidence: i.evidence.map((e) => mapInstance(e, variable, within)) }
            : {}),
    };
};
/** The type that the member `i` walks, at the arguments it is used at, if it is a built-in one. */
const builtInWalked = (i: Instance): WalkedType | undefined => {
    const declared = decodeDefinitionIdentity(i.definition);
    if (declared?.sourceId !== walkerModuleId) return undefined;
    const source = i.type.tag === 'fn' ? i.type.args[0] : undefined;
    const type = source?.tag === 'flow' ? source.read : source?.value;
    if (type?.tag !== 'con' || type.name !== declared.path[0])
        throw new BackendDiagnostic('invalid-specialization', 'A walker does not walk its owner');
    return type;
};
/** `i` with what it binds named by where it is bound, so that only the names may not differ. */
const canonical = (i: Instance, depth = 0): Instance => {
    const names = i.each?.map((_, k) => `$each${depth}.${k}`);
    const { each: _, ...open } = i;
    const named = names
        ? mapInstance(open, (id) => {
              const k = i.each!.indexOf(id);
              return k < 0 ? undefined : { tag: 'variable', id: names[k]!, rigid: false };
          })
        : i;
    return {
        ...named,
        ...(names ? { each: names } : {}),
        ...(named.evidence ? { evidence: named.evidence.map((e) => canonical(e, depth + 1)) } : {}),
    };
};

/** A built-in type that a loop goes over, with its type arguments. */
export type WalkedType = SemanticType & { tag: 'con' };

/**
 * `unit`, or another lowering of what it was lowered from, in which each loop that `builtIn` gives a
 * type for goes over that type in place and calls no walker. `builtIn` is asked with the evidence
 * of each loop, as the unit has it.
 */
export type Relower = (
    unit: IRUnit,
    builtIn: (evidence: Instance) => WalkedType | undefined,
) => IRUnit;

/** `program` without `where` clauses, or `program` itself if it has none. */
export function resolveMethodEvidence<P extends TypedProgram>(
    program: P,
    lowering?: LoweringMemo,
    /** Without it, a loop that is given a built-in type calls that type's walker. */
    relower: Relower = (unit) => unit,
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
        mapInstance(use, (id) => {
            if (!variables.has(id)) variables.set(id, { tag: 'variable', id, rigid: false });
            return undefined;
        });
        const ids = [...variables.keys()];
        const renamed = (prefix: string) => {
            const names = new Map<string, SemanticType>(
                ids.map((id, n) => [id, { tag: 'variable', id: `${prefix}${n}`, rigid: false }]),
            );
            return (id: string) => names.get(id);
        };
        const identity = (i: Instance): string =>
            key(
                'method-identity',
                i.definition,
                child(key('arguments', ...i.arguments.map((a) => child(typeKey(a.type))))),
                child(key('evidence', ...(i.evidence ?? []).map((e) => child(identity(e))))),
                String(i.each?.length ?? 0),
            );
        const instanceKey = identity(canonical(mapInstance(use, renamed('$'))));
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
            const type = substitute(i.type);
            const filled = i.arguments.map((a) => ({ ...a, type: substitute(a.type) }));
            if (i.constraint === undefined)
                return {
                    ...i,
                    type,
                    arguments: filled,
                    ...(i.evidence ? { evidence: i.evidence.map(select) } : {}),
                };
            const selected = evidence[i.constraint];
            if (!selected || (selected.each?.length ?? 0) !== filled.length)
                throw new BackendDiagnostic('invalid-specialization', 'Missing method evidence');
            // The member at what this use picks. Evidence that passes a method on binds, in
            // turn, what the uses it is given to pick.
            const { each = [], ...open } = selected;
            return {
                ...mapInstance(open, (id) => filled[each.indexOf(id)]?.type),
                ...(i.each ? { each: i.each } : {}),
            };
        };
        const {
            bounds: _bounds,
            rows: _rows,
            constraints: _methods,
            ...signature
        } = from.signature;
        // A loop over what turns out to be a built-in type is the loop it would be had it named one.
        const lowered = relower(from, (loop) =>
            loop.constraint === undefined ? undefined : builtInWalked(select(loop)),
        );
        const unit = rewrite(
            { ...lowered, signature: { ...signature, quantified: [] as string[] } },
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
        freezeChecked(unit);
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
        const resolved = freezeChecked(rewrite(unit, (t) => t, direct));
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
