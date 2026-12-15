/**
 * Canonical type fingerprints for hot reload (docs/plans/hot-reload.md).
 *
 * A definition's table key is its identity plus the fingerprint of its scheme type. The
 * fingerprint is structural (`typeKey`), with quantified variables renamed by their position in
 * the scheme so that renaming or reordering a checker's internal ids does not change it.
 * Effects are excluded by `typeKey` itself; `needs` and `throws` are part of the function type.
 *
 * This module is browser-safe: it reads typed IR and semantic types only.
 */
import type { SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { printSemanticType } from '../typed-ir/print-typed.ts';
import {
    flowKey,
    mapSemantic,
    mapSemanticFlow,
    nestedBlocks,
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
 * The fingerprints of every semantic type a unit mentions: its signature, instructions' flow
 * types, patterns, cleanups, bindings and closures (loans carry no type of their own). The
 * live-type agreement check asks whether a type a running frame produced still occurs in the new
 * definition's IR. Origins are ignored.
 */
export function collectTypeFingerprints(unit: IRUnit): Set<string> {
    const quantified = unit.signature.quantified;
    const found = new Set<string>();
    const type = (t: SemanticType) => {
        found.add(typeFingerprint(t, quantified));
    };
    const flow = (t: SemanticFlow) => {
        found.add(flowFingerprint(t, quantified));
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
            case 'case':
                i.cases.forEach((arm) => {
                    pattern(arm.pattern);
                    arm.setup?.forEach(cleanup);
                    arm.restored?.forEach(cleanup);
                });
                break;
            case 'case-focus':
                i.cases.forEach((arm) => {
                    pattern(arm.pattern);
                    pattern(arm.written);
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
    return found;
}

/** A readable rendering of a scheme type, for messages that name a disagreement. */
export function readableSignature(scheme: SchemeShape): string {
    return printSemanticType(scheme.type, scheme.quantified ?? []);
}

/** A readable rendering of one semantic type. */
export function readableType(type: SemanticType, quantified: readonly string[] = []): string {
    return printSemanticType(type, quantified);
}
