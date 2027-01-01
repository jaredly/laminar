/**
 * Canonical type fingerprints: interface, definition and unit identities. Hot reload
 * (docs/plans/hot-reload.md), the item cache and the reference evaluator all consume them, so
 * they live in `runtime/`, not under `hot/`.
 *
 * A definition's table key is its identity plus the fingerprint of its scheme type. The
 * fingerprint is structural (`typeKey`), with quantified variables renamed by their position in
 * the scheme so that renaming or reordering a checker's internal ids does not change it.
 * Effects are excluded by `typeKey` itself; `needs` and `throws` are part of the function type.
 *
 * This module is browser-safe: it reads typed IR and semantic types only.
 */
import {
    isElaboration,
    type AnalysisDefinition,
    type Elaboration,
} from '../frontend/elaborated.ts';
import type { SemanticEffects, SemanticFlow, SemanticType } from '../core/semantic.ts';
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import { stableHash } from '../stable-hash.ts';
import { printSemanticType } from '../typed-ir/print-typed.ts';
import {
    eachElements,
    armPatterns,
    flowKey,
    mapSemantic,
    mapSemanticFlow,
    nestedBlocks,
    ownershipKey,
    typeKey,
    type Cleanup,
    type IRBlock,
    type IRPattern,
    type IRUnit,
    type Instance,
    type Instruction,
    type TypedProgram,
    type UnwindStep,
} from '../typed-ir/typed-ir.ts';

/** The parts of a definition scheme a fingerprint depends on. */
export type SchemeShape = { quantified?: readonly string[]; type: SemanticType };

/** Renames each quantified variable to its index, leaving every other variable alone. */
const alphaRenamer = (quantified: readonly string[] | undefined) => {
    const names = new Map<string, string>();
    (quantified ?? []).forEach((id, index) => names.set(id, `q${index}`));
    return (id: string): SemanticType | undefined => {
        const name = names.get(id);
        return name === undefined ? undefined : { tag: 'variable', id: name, rigid: false };
    };
};

/** The canonical fingerprint of a definition's scheme type. */
export function schemeFingerprint(scheme: SchemeShape): string {
    return typeKey(mapSemantic(scheme.type, alphaRenamer(scheme.quantified)));
}

/**
 * Visit the type names and effect sets a type mentions, in a fixed order. `effects` is called
 * at every function type and owned lens position, with nothing where there are none.
 */
function walkSemantic(
    type: SemanticType,
    on: { con(name: string): void; effects(effects: SemanticEffects | undefined): void },
): void {
    const flow = (f: SemanticFlow): void => {
        if (f.tag === 'plain') return walk(f.value);
        walk(f.read);
        walk(f.write);
        if (f.replaceability) walk(f.replaceability);
        if (f.lensMode === 'own') on.effects(f.effects);
    };
    const walk = (t: SemanticType): void => {
        switch (t.tag) {
            case 'variable':
                return;
            case 'con':
                on.con(t.name);
                t.args.forEach(walk);
                return;
            case 'tuple':
                t.items.forEach(walk);
                return;
            case 'record':
                t.fields.forEach((f) => walk(f.type));
                if (t.rest) walk(t.rest);
                return;
            case 'union':
                walk(t.row);
                return;
            case 'fn':
                on.effects(t.effects);
                t.args.forEach(flow);
                flow(t.result);
                if (t.needs) walk(t.needs);
                if (t.throws) walk(t.throws);
                return;
            case 'needs':
                t.entries.forEach((e) => walk(e.type));
                if (t.rest) walk(t.rest);
                return;
        }
    };
    walk(type);
}

/**
 * What a type says its calls and lens endings perform. Effect sets are named locally to one
 * signature, so each is renamed by the order it is met; `typeKey` leaves them out entirely.
 */
export function effectsFingerprint(type: SemanticType): string {
    const trail: (string | null)[] = [],
        sets = new Map<string, SemanticEffects>();
    walkSemantic(type, {
        con: () => {},
        effects: (effects) => {
            trail.push(effects?.id ?? null);
            if (effects && !sets.has(effects.id)) sets.set(effects.id, effects);
        },
    });
    const ordinal = new Map([...sets.keys()].map((id, i) => [id, i]));
    const name = (id: string) => ordinal.get(id) ?? id;
    return JSON.stringify([
        trail.map((id) => (id === null ? null : name(id))),
        [...sets.values()].map((set) => [
            [...set.names].sort(),
            set.includes.map(name).sort(),
            (set.limits ?? []).map((l) => [[...l.names].sort(), l.vars.map(name).sort()]),
        ]),
    ]);
}

/** The parts of a checked signature that a caller's check depends on. */
export type InterfaceShape = SchemeShape &
    Partial<Pick<Elaboration['signature'], 'bounds' | 'rows' | 'callsOnce' | 'constraints'>>;

/**
 * The hash of what other definitions can see of one: its scheme, with the constraints on its
 * parameters and the methods its `where` clause requires, argument and result ownership, what
 * it needs, throws and performs, and which parameters it calls exactly once. A body that changes
 * none of these leaves it unchanged, which is what lets a callee's edit stop at the callee.
 *
 * A type name in the scheme stands for that type's declaration too: a caller that never names
 * the type is still checked against its fields. So `typeInterface` says what each named type
 * is now (a name it does not know is skipped, as the prelude's are), and it is hashed in.
 */
export function interfaceFingerprint(
    signature: InterfaceShape,
    typeInterface: (name: string) => string | undefined = () => undefined,
): string {
    const named = new Set<string>();
    // Read as one type, since effect sets are named across the whole signature.
    const { constraints = [] } = signature;
    const type: SemanticType = constraints.length
        ? { tag: 'tuple', items: [signature.type, ...constraints.map((c) => c.type)] }
        : signature.type;
    walkSemantic(type, { con: (name) => named.add(name), effects: () => {} });
    return stableHash(
        JSON.stringify([
            schemeFingerprint({
                quantified: [
                    ...(signature.quantified ?? []),
                    ...constraints.flatMap((c) => c.each ?? []),
                ],
                type,
            }),
            ownershipKey(type),
            effectsFingerprint(type),
            signature.quantified?.length ?? 0,
            signature.bounds ?? [],
            signature.rows ?? [],
            signature.callsOnce ?? [],
            ...(constraints.length
                ? [constraints.map((c) => [c.member, c.each?.length ?? 0])]
                : []),
            [...named].sort().flatMap((name) => {
                const hash = typeInterface(name);
                return hash === undefined ? [] : [[name, hash]];
            }),
        ]),
    );
}

/**
 * The interface hash of a checked definition, or nothing for one that was recovered or
 * trapped: it has a diagnostic, so it is never cached.
 */
export function definitionInterfaceFingerprint(
    definition: AnalysisDefinition,
    typeInterface?: (name: string) => string | undefined,
): string | undefined {
    return isElaboration(definition)
        ? interfaceFingerprint(definition.signature, typeInterface)
        : undefined;
}

/** The canonical fingerprint of a unit's declared signature. */
export function unitSchemeFingerprint(unit: IRUnit): string {
    return schemeFingerprint(unit.signature);
}

/** The canonical fingerprint of one semantic type, as a scheme's variables name them. */
export function typeFingerprint(type: SemanticType, quantified: readonly string[] = []): string {
    return typeKey(mapSemantic(type, alphaRenamer(quantified)));
}

/** One type's key in a unit's type universe; `flowFingerprint` is its flow counterpart. */
export const typeUniverseKey = typeFingerprint;

/** The canonical fingerprint of a flow (a value position, possibly a lens). */
export function flowFingerprint(flow: SemanticFlow, quantified: readonly string[] = []): string {
    return flowKey(mapSemanticFlow(flow, alphaRenamer(quantified)));
}

/** The key a definition table uses. */
export function definitionTableKey(definition: string, fingerprint: string): string {
    return `${definition}\0${fingerprint}`;
}

/** Each definition unit's scheme fingerprint, by definition identity. */
export function programDefinitionFingerprints(program: TypedProgram): Map<string, string> {
    const fingerprints = new Map<string, string>();
    for (const unit of program.units)
        if (unit.definition) fingerprints.set(unit.definition, unitSchemeFingerprint(unit));
    return fingerprints;
}

/**
 * The definitions a unit names directly through `global` instructions, including inside nested
 * blocks and every function body. A live frame keeps the definitions it may resolve next alive,
 * not only the one it is running.
 */
export function referencedDefinitions(unit: IRUnit): Set<string> {
    const found = new Set<string>();
    const block = (b: IRBlock): void => {
        b.instructions.forEach(visit);
    };
    const visit = (i: Instruction): void => {
        if (i.op === 'global') found.add(i.instance.definition);
        nestedBlocks(i).forEach(block);
    };
    block(unit.entry);
    unit.functions.forEach((fn) => block(fn.body));
    return found;
}

/**
 * A definition's short name for a message: the authored name after `<unit>/definition/`, or the
 * last path segment of any other identity.
 */
export function definitionDisplayName(definition: string): string {
    const marker = '/definition/';
    const at = definition.lastIndexOf(marker);
    if (at >= 0) {
        const encoded = definition.slice(at + marker.length);
        try {
            const declaration = decodeDeclarationIdentity(decodeURIComponent(encoded));
            const name = declaration?.path.at(-1);
            // An instance made for a `where` clause (`resolveMethodEvidence`) has the name of
            // the definition it is an instance of; no authored name has a `~`.
            if (name) return name.split('~')[0]!;
        } catch {
            // Not a declaration identity this module can decode; show its encoded name.
        }
        if (encoded) return encoded;
    }
    return definition.split('/').at(-1) ?? definition;
}

/**
 * Visit every semantic type a unit mentions: its signature, instructions' flow types, patterns,
 * cleanups, bindings and closures (loans carry no type of their own). Origins are ignored.
 */
function collectTypeUniverse(
    unit: IRUnit,
    record: (fingerprint: string, type: SemanticType) => void,
): void {
    const quantified = unit.signature.quantified;
    const type = (t: SemanticType) => {
        record(typeFingerprint(t, quantified), t);
    };
    const flow = (t: SemanticFlow) => {
        record(flowFingerprint(t, quantified), t.tag === 'flow' ? t.read : t.value);
    };
    const pattern = (p: IRPattern): void => {
        type(p.type);
        switch (p.kind) {
            case 'tuple':
                p.items.forEach(pattern);
                return;
            case 'record':
                p.fields.forEach((f) => pattern(f.pattern));
                if (p.rest) pattern(p.rest);
                return;
            case 'constructor':
            case 'variant':
                p.items.forEach(pattern);
                return;
            case 'others':
                pattern(p.inner);
                return;
            default:
                return;
        }
    };
    const cleanup = (c: Cleanup) => {
        if (c.kind === 'restored') type(c.type);
    };
    const unwind = (steps: readonly UnwindStep[] | undefined) =>
        steps?.forEach((step) => {
            if (step.kind !== 'discard') cleanup(step);
        });
    const instance = (i: Instance) => type(i.type);
    const block = (b: IRBlock): void => {
        b.instructions.forEach(instruction);
        b.cleanup.forEach(cleanup);
    };
    const instruction = (i: Instruction): void => {
        if ('out' in i) flow(i.out.type);
        switch (i.op) {
            case 'bind':
                pattern(i.pattern);
                break;
            case 'borrow':
                break;
            case 'record':
                i.parts.forEach((part) => {
                    if (part.kind === 'spread') type(part.type);
                });
                break;
            case 'construct':
            case 'global':
            case 'native':
                instance(i.instance);
                break;
            case 'lens-construct':
                instance(i.instance);
                instance(i.writeInstance);
                break;
            case 'try':
                flow(i.caught.type);
                break;
            case 'loop':
                if (i.each) eachElements(i.each).forEach((e) => flow(e.type));
                break;
            case 'case':
                i.cases.forEach((arm) => {
                    armPatterns(arm.pattern).forEach(pattern);
                    arm.setup?.forEach(cleanup);
                    arm.restored?.forEach(cleanup);
                });
                break;
            case 'case-focus':
                i.cases.forEach((arm) => {
                    armPatterns(arm.pattern).forEach(pattern);
                    armPatterns(arm.written).forEach(pattern);
                    arm.setup?.forEach(cleanup);
                    arm.restored?.forEach(cleanup);
                });
                break;
            default:
                break;
        }
        if ('unwind' in i) unwind(i.unwind);
        nestedBlocks(i).forEach(block);
    };

    type(unit.signature.type);
    unit.bindings.forEach((binding) => type(binding.initialType));
    unit.functions.forEach((fn) => {
        type(fn.type);
        fn.captures.forEach((capture) => {
            type(capture.type);
            if (capture.lens) type(capture.lens.write);
        });
        fn.parameters.forEach((parameter) => pattern(parameter.pattern));
        block(fn.body);
    });
    block(unit.entry);
}

/**
 * The fingerprints of every semantic type a unit mentions. The live-type agreement check asks
 * whether a type a running frame produced still occurs in the new definition's IR.
 */
export function collectTypeFingerprints(unit: IRUnit): Set<string> {
    const found = new Set<string>();
    collectTypeUniverse(unit, (fingerprint) => found.add(fingerprint));
    return found;
}

/** The same universe rendered as types, so a disagreement can show what a live value had. */
export function collectTypeFingerprintTypes(unit: IRUnit): Map<string, SemanticType> {
    const found = new Map<string, SemanticType>();
    collectTypeUniverse(unit, (fingerprint, type) => {
        if (!found.has(fingerprint)) found.set(fingerprint, type);
    });
    return found;
}

/** The name of a type as its declaration writes it, without the module it is in. */
export const typeDisplayName = (name: string): string =>
    decodeDeclarationIdentity(name)?.path.join('.') ?? name;

/** A readable rendering of a scheme type, for messages that name a disagreement. */
export function readableSignature(scheme: SchemeShape): string {
    return readableType(scheme.type, scheme.quantified ?? []);
}

/** A readable rendering of one semantic type. */
export function readableType(type: SemanticType, quantified: readonly string[] = []): string {
    return printSemanticType(type, quantified, (name, kind) =>
        kind === 'type' ? typeDisplayName(name) : name,
    );
}
