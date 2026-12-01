/**
 * Whether a function may throw decides how it is called, and in a generic definition a row
 * variable can stand for what it throws. An instance may then make that row empty, where its
 * caller's types say that nothing is thrown while the definition's own still say that
 * something may be. So a definition is lowered again for each set of its rows that is empty,
 * with those rows filled in. Nothing else about it is specialized. A row that nothing can
 * fill is a row of nothing too, so a closure that cannot throw is not made to look as if it
 * could.
 */
import { throwsProperty, type SemanticFlow, type SemanticType } from '../frontend/elaborated.ts';
import {
    mapSemantic,
    mapSemanticFlow,
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type IRUnit,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';

const typeTags = new Set(['variable', 'con', 'tuple', 'record', 'union', 'fn', 'needs']);
const tagOf = (node: object): unknown => (node as { tag?: unknown }).tag;

/** Whether an instance's argument for a row leaves a function that throws it throwing nothing. */
export const isNoThrows = (type: SemanticType): boolean => !throwsProperty(type).throws;

/** Every variable named anywhere in `node`. */
function variablesIn(node: unknown, found: Set<string>): void {
    if (!node || typeof node !== 'object') return;
    if (tagOf(node) === 'variable') found.add((node as { id: string }).id);
    else Object.values(node).forEach((v) => variablesIn(v, found));
}

/** The variables named in what any function type under `node` throws. */
function thrownIn(node: unknown, found: Set<string>): void {
    if (!node || typeof node !== 'object') return;
    if (tagOf(node) === 'fn') variablesIn((node as SemanticType & { tag: 'fn' }).throws, found);
    Object.values(node).forEach((v) => thrownIn(v, found));
}

const instructions = (block: IRBlock): Instruction[] =>
    block.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(instructions)]);

/**
 * For each definition, those of its type parameters that say what some function throws,
 * either in its own types or by being passed on to a definition where they do.
 */
export function throwsParameters(program: TypedProgram): Map<string, string[]> {
    const units = program.units.filter((u) => u.definition);
    const found = new Map<string, Set<string>>();
    const uses = new Map<string, Instruction[]>();
    for (const unit of units) {
        const thrown = new Set<string>();
        thrownIn(unit, thrown);
        found.set(
            unit.definition!,
            new Set(unit.signature.quantified.filter((id) => thrown.has(id))),
        );
        uses.set(
            unit.definition!,
            [unit.entry, ...unit.functions.map((f) => f.body)].flatMap(instructions),
        );
    }
    for (let changed = true; changed;) {
        changed = false;
        for (const unit of units) {
            const own = found.get(unit.definition!)!;
            for (const i of uses.get(unit.definition!)!) {
                if (i.op !== 'global') continue;
                const needed = found.get(i.instance.definition);
                for (const argument of i.instance.arguments) {
                    if (!needed?.has(argument.parameter)) continue;
                    const named = new Set<string>();
                    variablesIn(argument.type, named);
                    for (const id of named)
                        if (unit.signature.quantified.includes(id) && !own.has(id)) {
                            own.add(id);
                            changed = true;
                        }
                }
            }
        }
    }
    return new Map(units.map((u) => [u.definition!, [...found.get(u.definition!)!]]));
}

/**
 * The rows of what is thrown in `unit` that it does not quantify. No instance can fill one
 * and nothing in the unit added to it, so each is a row of nothing.
 */
export function unfilledRows(unit: IRUnit): string[] {
    const thrown = new Set<string>();
    thrownIn(unit, thrown);
    return [...thrown].filter((id) => !unit.signature.quantified.includes(id));
}

/** The unit with the rows `empty` filled in as rows of nothing, in all of its types. */
export function withNoThrows(unit: IRUnit, empty: readonly string[]): IRUnit {
    if (!empty.length) return unit;
    const nothing: SemanticType = { tag: 'record', fields: [] };
    const variable = (id: string) => (empty.includes(id) ? nothing : undefined);
    const visit = (node: unknown): unknown => {
        if (Array.isArray(node)) return node.map(visit);
        if (!node || typeof node !== 'object') return node;
        const tag = tagOf(node);
        if (typeof tag === 'string' && typeTags.has(tag))
            return mapSemantic(node as SemanticType, variable);
        if (tag === 'plain' || tag === 'flow')
            return mapSemanticFlow(node as SemanticFlow, variable);
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    };
    return visit(unit) as IRUnit;
}
