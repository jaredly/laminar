import type { ConstantMemo } from './cache-types.ts';
import {
    defaultConstantSteps,
    defaultConstantValues,
    type ConstantPoolOptions,
} from './constants.ts';
import { runtimeDefinition } from './runtime-services.ts';
import { stableHash } from './stable-hash.ts';
import {
    armPatterns,
    nestedBlocks,
    subpatterns,
    type IRBlock,
    type IRPattern,
    type IRUnit,
    type TypedProgram,
} from './typed-ir/typed-ir.ts';
import { ImportIndex } from './unit-cache.ts';
import { isNative, constructorDefinition, isConstructor } from './definition-names.ts';

/** Value IDs (including callees) and closure IDs are local. Follow their producers, even
 * when a global is passed to another function and never called in its own unit. */
function dependencies(unit: IRUnit): Set<string> {
    const found = new Set<string>();
    function pattern(p: IRPattern): void {
        if (p.kind === 'constructor') found.add(p.instance.definition);
        switch (p.kind) {
            case 'constructor':
            case 'variant':
            case 'tuple':
                return p.items.forEach(pattern);
            case 'record':
                return subpatterns(p).forEach(pattern);
            case 'others':
                return pattern(p.inner);
            case 'bind':
            case 'drop':
            case 'literal':
                return;
            default:
                p satisfies never;
        }
    }
    function block(body: IRBlock): void {
        for (const i of body.instructions) {
            switch (i.op) {
                case 'global':
                case 'native':
                case 'construct':
                    found.add(i.instance.definition);
                    break;
                case 'lens-construct':
                    found.add(i.instance.definition);
                    found.add(i.writeInstance.definition);
                    break;
                case 'scalar-read':
                case 'copy-read':
                    found.add(i.copy.definition);
                    break;
                case 'call':
                    if (i.constant !== undefined) found.add(i.constant);
                    break;
                case 'bind':
                    pattern(i.pattern);
                    break;
                case 'case':
                case 'case-focus':
                    for (const arm of i.cases) {
                        armPatterns(arm.pattern).forEach(pattern);
                        if ('written' in arm) armPatterns(arm.written).forEach(pattern);
                    }
                    break;
                case 'constant':
                case 'string':
                case 'tuple':
                case 'record':
                case 'need':
                case 'inject':
                case 'supply':
                case 'widen':
                case 'variant':
                case 'move':
                case 'borrow-read':
                case 'acquire':
                case 'lens-tuple':
                case 'lens-variant':
                case 'aslens':
                case 'swap':
                case 'give':
                case 'trap':
                case 'throw':
                case 'try':
                case 'closure':
                case 'scope':
                case 'loop':
                case 'borrow':
                    break;
                default:
                    i satisfies never;
            }
            nestedBlocks(i).forEach(block);
        }
    }
    block(unit.entry);
    for (const fn of unit.functions) {
        for (const param of fn.parameters) pattern(param.pattern);
        block(fn.body);
    }
    return found;
}

/** Keys for eligible initializers before folding. Only direct edges are shared across roots:
 * a traversal stopped at a recursive edge does not yet know the whole dependency set. */
export function constantKeys(
    program: TypedProgram,
    memo: Pick<ConstantMemo, 'contentKey'>,
    options: ConstantPoolOptions = {},
): Map<string, string> {
    const units = new Map<string, IRUnit>();
    for (const unit of program.units) if (unit.definition) units.set(unit.definition, unit);
    const imports = new ImportIndex(program.imports);
    const nominal = new Map(program.nominalTypes?.map((t) => [t.name, t]));
    const settings = [
        program.ints ?? 'default',
        String(options.maxSteps ?? defaultConstantSteps),
        String(options.maxValues ?? defaultConstantValues),
    ];

    // encodeEntry checks nominal flags and constructor payloads, including those reachable
    // only through another payload. Walk generic schemes without instantiating them: the
    // arguments are already part of the enclosing scheme and recursive types then terminate.
    function resultKey(unit: IRUnit): string {
        const types = new Map<string, unknown>();
        function visit(value: unknown): void {
            if (!value || typeof value !== 'object') return;
            if (
                'tag' in value &&
                value.tag === 'con' &&
                'name' in value &&
                typeof value.name === 'string'
            ) {
                const name = value.name;
                if (!types.has(name)) {
                    const t = nominal.get(name);
                    const cases = imports
                        .constructors(name)
                        .map((tag) => imports.scheme(constructorDefinition(name, tag)));
                    types.set(name, [t?.linear, t?.resource, cases]);
                    cases.forEach(visit);
                }
            }
            Object.values(value).forEach(visit);
        }
        visit(unit.signature.type);
        return stableHash(JSON.stringify([unit.signature, [...types]]));
    }

    type Node = { key: string; edges: Set<string> };
    const nodes = new Map<string, Node>();
    function resolve(id: string): Node | undefined {
        const cached = nodes.get(id);
        if (cached) return cached;
        const unit = units.get(id);
        const runtime = runtimeDefinition(program, id);
        let node: Node;
        if (unit) {
            const content = memo.contentKey(unit);
            if (content === undefined) return undefined;
            node = {
                key: JSON.stringify([content, runtime, unit.constant && resultKey(unit)]),
                edges: dependencies(unit),
            };
        } else {
            // The compiler version is already in the item keys and a session never outlives
            // its compiler. A user definition with only a scheme has no known implementation.
            if (!isNative(runtime) && !isConstructor(id)) return undefined;
            const scheme = imports.scheme(id);
            if (!scheme) return undefined;
            node = { key: stableHash(JSON.stringify([runtime, scheme])), edges: new Set() };
        }
        nodes.set(id, node);
        return node;
    }

    const keys = new Map<string, string>();
    roots: for (const [root, unit] of units) {
        if (!unit.constant) continue;
        const reachable = new Set([root]);
        const pairs: [string, string][] = [];
        for (const id of reachable) {
            const node = resolve(id);
            if (!node) continue roots;
            pairs.push([id, node.key]);
            for (const edge of node.edges) reachable.add(edge);
        }
        pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        keys.set(root, stableHash(JSON.stringify([root, settings, pairs])));
    }
    return keys;
}
