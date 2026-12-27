import { isScalarStorage, type ScalarStorage } from '../scalars.ts';
import { stableHash } from '../stable-hash.ts';
import type { ConcreteProgram } from '../concrete-ir/concrete-ir.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import type { NameAllocator } from './names.ts';
import { presentationName } from '../concrete-ir/layout-definitions.ts';

export const fingerprint = (key: string) => stableHash(key).slice(0, 10);
const semantic = (t: SemanticType): string => {
    if (t.tag === 'con') {
        const name = presentationName(t.name);
        return [name[0]!.toUpperCase() + name.slice(1), ...t.args.map(semantic)].join('_');
    }
    if (t.tag === 'tuple')
        return t.items.length ? `Tuple_${t.items.map(semantic).join('_')}` : 'Unit';
    return 'Function';
};

/** Target spellings of the scalar layouts, which are never allocated names. */
export type ScalarNames = Record<ScalarStorage, string>;

/** Presentation names only: distinct concrete layouts/ABIs remain distinct. */
export function layoutNames(
    program: ConcreteProgram,
    allocator: NameAllocator,
    scalars: ScalarNames,
    /** Names already settled, which are not allocated here. */
    given: ReadonlyMap<string, string> = new Map(),
) {
    const layouts = new Map(program.layouts.map((l) => [l.id, l]));
    const names = new Map<string, string>();
    const label = (id: string, seen = new Set<string>()): string => {
        const l = layouts.get(id)!;
        if (isScalarStorage(l.kind)) return scalars[l.kind];
        if (l.kind === 'unit') return 'Unit';
        if (seen.has(id)) return 'Recursive';
        const next = new Set([...seen, id]);
        if (l.origin.kind === 'data') return semantic(l.origin.type);
        if (l.origin.kind === 'environment')
            return `Environment_${l.fields.map((f) => (f.kind === 'value' ? label(f.layout, next) : 'pointer')).join('_') || 'Empty'}_${fingerprint(l.key)}`;
        if (l.origin.kind === 'callable') {
            const entry = program.callables.find((c) => c.layout === id)?.entries[0];
            const abi = entry && program.abis.find((a) => a.id === entry.abi);
            return `Callable_${abi ? abi.arguments.map((a) => label(a, next)).join('_') + '_to_' + label(abi.result, next) : 'Value'}_${fingerprint(l.key)}`;
        }
        const read = l.fields.find((f) => f.name === 'read');
        if (read?.kind === 'pointer' && read.layout) {
            const write = l.fields.find((f) => f.name === 'replacement');
            return `Lens_${label(read.layout, next)}${write?.kind === 'pointer' && write.layout ? `_to_${label(write.layout, next)}` : ''}`;
        }
        const tag = l.fields.find((f) => f.kind === 'tag');
        if (tag?.kind === 'tag') return `Fields_${label(tag.layout, next)}`;
        const items = l.fields.filter((f) => f.name.startsWith('item'));
        return `Scattered_${items.map((f) => label((f as { layout: string }).layout, next)).join('_')}`;
    };
    for (const l of [...program.layouts].sort((a, b) => a.key.localeCompare(b.key))) {
        const base = label(l.id);
        names.set(
            l.id,
            given.get(l.id) ??
                (isScalarStorage(l.kind)
                    ? base
                    : allocator.source(
                          base.length > 90 ? `${base.slice(0, 70)}_${fingerprint(l.key)}` : base,
                      )),
        );
    }
    const abis = new Map(
        program.abis.map((a) => {
            const signature = [
                ...a.arguments.map((id) => names.get(id)),
                'to',
                names.get(a.result),
            ].join('_');
            return [a.id, allocator.source(`Func_${signature.slice(0, 65)}_${fingerprint(a.key)}`)];
        }),
    );
    return { names, abis };
}

/** Constructor constants share the package namespace with types and functions. */
export function unionTagNames(
    program: ConcreteProgram,
    names: ReadonlyMap<string, string>,
    allocator: NameAllocator,
    given: ReadonlyMap<string, readonly string[]> = new Map(),
): Map<string, readonly string[]> {
    return new Map(
        program.layouts
            .filter((l) => l.kind === 'union')
            .map((l) => [
                l.id,
                given.get(l.id) ??
                    l.fields.map((f) => allocator.source(`${names.get(l.id)}_${f.name}`)),
            ]),
    );
}
