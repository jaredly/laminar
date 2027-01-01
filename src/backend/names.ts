import { isWordStorage } from '../scalars.ts';
import { nestedBlocks, sameStep } from '../typed-ir/typed-ir.ts';
import { presentationName } from '../concrete-ir/layout-definitions.ts';
import type { ConcreteCode, ConcreteProgram } from '../concrete-ir/concrete-ir.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import type { IRBinding, IRBlock, IRPattern, SlotRef } from '../typed-ir/typed-ir.ts';

/** A target's identifier namespace: words it reserves (keywords, predeclared and
 * runtime names) and the spelling of compiler-generated symbols, which source
 * names must never take. */
export type NameRules = { reserved: Iterable<string>; generated: RegExp };

/** Escape source spelling, then disambiguate within one target namespace. */
export class NameAllocator {
    readonly taken: Set<string>;
    constructor(
        readonly rules: NameRules,
        reserved: Iterable<string> = [],
    ) {
        this.taken = new Set([...rules.reserved, ...reserved]);
    }
    source(raw: string): string {
        let base = [...raw]
            .map((c) => (/[A-Za-z_0-9]/.test(c) ? c : `_u${c.codePointAt(0)!.toString(16)}_`))
            .join('');
        if (!base || base === '_') base = 'value';
        if (/^[0-9]/.test(base)) base = `n_${base}`;
        if (this.rules.generated.test(base)) base += '_source';
        return this.unique(base);
    }
    unique(base: string): string {
        let name = base;
        for (let n = 2; this.taken.has(name); n++) name = `${base}_${n}`;
        this.taken.add(name);
        return name;
    }
}

export const patternSlots = (p: IRPattern): SlotRef[] =>
    p.kind === 'bind'
        ? [p.slot]
        : p.kind === 'others'
          ? patternSlots(p.inner)
          : p.kind === 'tuple' || p.kind === 'constructor' || p.kind === 'variant'
            ? p.items.flatMap(patternSlots)
            : [];
export const sourceBinding = (bindings: readonly IRBinding[], slot: SlotRef) =>
    bindings.find(
        (b) =>
            b.kind !== 'global' &&
            b.place === slot.place &&
            b.path.length === slot.path.length &&
            b.path.every((v, i) => sameStep(v, slot.path[i])) &&
            b.borrow === slot.permit &&
            !b.name.startsWith('$'),
    );

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const semanticName = (t: SemanticType): string =>
    t.tag === 'con'
        ? [presentationName(t.name).toLowerCase(), ...t.args.map(semanticName)].join('_')
        : t.tag === 'tuple'
          ? t.items.length
              ? `tuple_${t.items.map(semanticName).join('_')}`
              : 'unit'
          : t.tag === 'fn'
            ? 'function'
            : 'generic';

/** Names come from retained generic IR, not specialization hashes or source text. */
export function functionNames(
    program: ConcreteProgram,
    allocator: NameAllocator,
): Map<string, string> {
    const source = new Map<string, { name: string; priority: number }>();
    for (const u of program.semantic.generic.units) {
        const owner =
            u.definition &&
            u.bindings.find((b) => b.kind === 'global' && b.definition === u.definition);
        const ownerName = owner && (owner.displayName ?? owner.name);
        const producers = new Map<string, IRBlock['instructions'][number]>();
        const bindings: Extract<IRBlock['instructions'][number], { op: 'bind' }>[] = [];
        const scan = (b: IRBlock) => {
            for (const i of b.instructions) {
                if ('out' in i) producers.set(i.out.id, i);
                if (i.op === 'bind') bindings.push(i);
                nestedBlocks(i).forEach(scan);
            }
        };
        scan(u.entry);
        u.functions.forEach((f) => scan(f.body));
        const closures = (id: string): string[] => {
            const i = producers.get(id);
            return i?.op === 'closure'
                ? [i.function]
                : i?.op === 'scope'
                  ? closures(i.body.result)
                  : i?.op === 'case' || i?.op === 'case-focus'
                    ? i.cases.flatMap((a) => closures(a.body.result))
                    : i?.op === 'try'
                      ? [...closures(i.body.result), ...closures(i.handler.result)]
                      : [];
        };
        if (ownerName)
            closures(u.entry.result).forEach((id) =>
                source.set(id, { name: ownerName, priority: 0 }),
            );
        for (const b of bindings) {
            const slot = b.pattern.kind === 'bind' && b.pattern.slot;
            const named = slot && sourceBinding(u.bindings, slot);
            if (named)
                closures(b.value).forEach((id) => {
                    if (!source.has(id))
                        source.set(id, {
                            name: ownerName ? `${ownerName}_${named.name}` : named.name,
                            priority: 1,
                        });
                });
        }
        u.functions.forEach((f) => {
            if (!source.has(f.id))
                source.set(f.id, {
                    name: ownerName ? `${ownerName}_closure` : 'closure',
                    priority: 2,
                });
        });
    }
    const layout = (id: string) => program.layouts.find((l) => l.id === id)!;
    const physicalName = (id: string): string => {
        const l = layout(id);
        return l.fields.some((f) => f.name === 'restore')
            ? l.fields.some((f) => f.name === 'read')
                ? 'thin'
                : 'scattered'
            : l.kind === 'f64'
              ? 'number'
              : l.kind === 'i64'
                ? 'int'
                : l.kind === 'char' ||
                    isWordStorage(l.kind) ||
                    l.kind === 'bool' ||
                    l.kind === 'string' ||
                    l.kind === 'unit'
                  ? l.kind
                  : l.kind === 'record'
                    ? 'tuple'
                    : l.kind === 'vector'
                      ? 'vector'
                      : 'union';
    };
    const fn = (c: ConcreteCode) =>
        program.semantic.program.units
            .find((u) => u.id === c.unit)!
            .functions.find((f) => f.id === c.function);
    const parameterName = (c: ConcreteCode, n: number) => {
        const arg = fn(c)!.type.args[n];
        // Copies of a walker take what their loops captured, so they may differ in how many.
        if (!arg) return '';
        if (arg.tag === 'plain') return semanticName(arg.value);
        const read = semanticName(arg.read),
            write = semanticName(arg.write);
        return read === write ? read : `${read}_to_${write}`;
    };
    const groups = new Map<string, ConcreteCode[]>();
    for (const c of program.code) {
        const key = c.function ?? c.id;
        groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    const info = (key: string) => source.get(key) ?? { name: 'entry', priority: 3 };
    const result = new Map<string, string>();
    for (const [key, members] of [...groups].sort(
        ([a], [b]) =>
            info(a).priority - info(b).priority ||
            compare(info(a).name, info(b).name) ||
            compare(a, b),
    )) {
        for (const c of [...members].sort((a, b) => compare(a.id, b.id))) {
            let suffix = '';
            if (members.length > 1) {
                const different = c.parameters
                    .map((_, n) => n)
                    .filter((n) => new Set(members.map((m) => m.parameters[n]?.layout)).size > 1);
                const parts = different.map((n) => {
                    const shape = physicalName(c.parameters[n]!.layout);
                    const semantic = parameterName(c, n);
                    const semanticDiffers =
                        new Set(members.map((m) => parameterName(m, n))).size > 1;
                    return shape === 'thin' || shape === 'scattered'
                        ? semanticDiffers
                            ? `${shape}_${semantic}`
                            : shape
                        : semantic;
                });
                suffix = `_${parts.length ? parts.join('_') : physicalName(c.body.layout)}`;
            }
            result.set(c.id, allocator.source(info(key).name + suffix));
        }
    }
    return result;
}
