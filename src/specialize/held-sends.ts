/**
 * Which channel sends a cancel may interrupt (docs/plans/async-plan.md, "Being cancelled").
 *
 * An interrupted send throws away the value it was given, so one of a value that is not
 * `Droppable` waits until the value is received, whatever happens to the task. Only a type says
 * which those are, and at run time neither the evaluator nor generated TypeScript has the types of
 * generic code. So it is settled here, once for every target: such a send becomes one by
 * `chanSendLinear`, and a generic definition that sends what it is given has an instance for
 * the uses where that is not `Droppable`.
 *
 * As for a `where` clause (`resolveMethodEvidence`), nothing else is instantiated, and the id
 * of an instance says what it was made for and not what its body is.
 */
import type { LoweringMemo } from '../cache-types.ts';
import { nativeDefinition } from '../definition-names.ts';
import { linearUnions, requirements } from '../frontend/constraints.ts';
import { freezeTree, type SemanticType } from '../frontend/elaborated.ts';
import { runtimeDefinition } from '../runtime-services.ts';
import {
    mapSemantic,
    type IRUnit,
    type Instance,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { rewrite } from './specialize.ts';

const SEND = nativeDefinition('chanSend');
const SEND_LINEAR = nativeDefinition('chanSendLinear');
const none: ReadonlySet<string> = new Set();

/** `program` with its sends settled, or `program` itself if a cancel may interrupt them all. */
export function settleSends<P extends TypedProgram>(program: P, lowering?: LoweringMemo): P {
    const send = program.imports.find((i) => runtimeDefinition(program, i.definition) === SEND);
    if (!send) return program;
    const isSend = (definition: string) => runtimeDefinition(program, definition) === SEND;
    const linear = linearUnions(program.imports);
    for (const { name, linear: declared } of program.nominalTypes ?? [])
        if (declared) linear.add(name);
    /** The variables that have to be `Droppable` for `type` to be, or undefined if it never is. */
    const needed = (type: SemanticType) =>
        requirements('Droppable', type, new Map(), (name) => linear.has(name));

    const definitions = new Map(
        program.units.flatMap((u) => (u.definition ? [[u.definition, u] as const] : [])),
    );
    const uses = new Map(program.units.map((u) => [u, instancesIn(u)]));
    /** By definition, the parameters whose values it may send. */
    const sent = new Map<string, Set<string>>();
    /** The type arguments of a use that are of values it may send. */
    const sentBy = ({ definition, arguments: given }: Instance) =>
        isSend(definition)
            ? given
            : given.filter(({ parameter }) => sent.get(definition)?.has(parameter));
    for (let changed = true; changed;) {
        changed = false;
        for (const [definition, unit] of definitions) {
            const own = sent.get(definition) ?? new Set();
            const before = own.size;
            for (const use of uses.get(unit)!)
                for (const { type } of sentBy(use))
                    for (const id of needed(type) ?? [])
                        if (unit.signature.quantified.includes(id)) own.add(id);
            if (own.size === before) continue;
            sent.set(definition, own);
            changed = true;
        }
    }

    const made = new Map<string, IRUnit>();
    /** What `use` becomes in code where the variables `held` stand for types that are not `Droppable`. */
    const settled = (use: Instance, held: ReadonlySet<string>): Instance => {
        const keeps = sentBy(use).filter(({ type }) => {
            const ids = needed(type);
            return !ids || ids.some((id) => held.has(id));
        });
        if (!keeps.length) return use;
        if (isSend(use.definition)) return renamed(use, send, SEND_LINEAR);
        const unit = definitions.get(use.definition)!;
        const parameters = new Set(keeps.map((a) => a.parameter));
        const { quantified } = unit.signature;
        const positions = quantified.flatMap((p, n) => (parameters.has(p) ? [n] : []));
        const definition = `${use.definition}~sends${positions.join('+')}`;
        if (!made.has(definition)) {
            // Reserved before its body is read: a recursive use is of the same instance.
            made.set(definition, unit);
            const body = settledUnit(unit, parameters, renaming(quantified, definition));
            const instance = freezeTree({
                ...body,
                id: definition,
                definition,
                bindings: body.bindings.map((b) =>
                    b.definition === unit.definition ? { ...b, definition } : b,
                ),
                signature: { ...body.signature, quantified: parametersOf(quantified, definition) },
            });
            lowering?.refine(unit, instance, usesKey(instance));
            made.set(definition, instance);
        }
        return renamed(use, unit.signature, definition);
    };
    const settledUnit = (
        unit: IRUnit,
        held: ReadonlySet<string>,
        type: (t: SemanticType) => SemanticType = (t) => t,
    ): IRUnit =>
        rewrite(unit, type, (use) => {
            const { arguments: given, ...of } = settled(use, held);
            return {
                ...of,
                arguments: given.map((a) => ({ ...a, type: type(a.type) })),
                type: type(of.type),
            };
        });

    const units = program.units.map((unit) => {
        const all = uses.get(unit)!;
        if (all.every((use) => settled(use, none) === use)) return unit;
        const changed = freezeTree(settledUnit(unit, none));
        lowering?.refine(unit, changed, usesKey(changed));
        return changed;
    });
    if (units.every((unit, n) => unit === program.units[n])) return program;
    const sendLinear = {
        ...send,
        definition: SEND_LINEAR,
        quantified: parametersOf(send.quantified, SEND_LINEAR),
        type: renaming(send.quantified, SEND_LINEAR)(send.type),
    };
    return {
        ...program,
        imports: [...program.imports, sendLinear],
        units: [...made.values(), ...units],
    };
}

const parametersOf = (quantified: readonly string[], definition: string): string[] =>
    quantified.map((_, n) => `${definition}/q${n}`);

/** A type of a scheme, in the parameters it has once it is the scheme of `definition`. */
function renaming(quantified: readonly string[], definition: string) {
    const types = new Map(
        parametersOf(quantified, definition).map((id, n): [string, SemanticType] => [
            quantified[n]!,
            { tag: 'variable', id, rigid: false },
        ]),
    );
    return (type: SemanticType) => mapSemantic(type, (id) => types.get(id));
}

/** `use`, of `definition` in place of one with the signature `of`. */
function renamed(use: Instance, of: IRUnit['signature'], definition: string): Instance {
    const names = parametersOf(of.quantified, definition);
    return {
        ...use,
        definition,
        arguments: use.arguments.map(({ parameter, type }) => ({
            parameter: names[of.quantified.indexOf(parameter)]!,
            type,
        })),
    };
}

/** All that settling a unit changes: its own name, and those of what it uses. */
const usesKey = (unit: IRUnit): string =>
    JSON.stringify(['sends', unit.definition, instancesIn(unit).map((i) => i.definition)]);

/** Every use of a definition in `unit`. */
function instancesIn(unit: IRUnit): Instance[] {
    const found: Instance[] = [];
    rewrite(
        [unit.entry, unit.functions],
        (t) => t,
        (use) => {
            found.push(use);
            return use;
        },
    );
    return found;
}
