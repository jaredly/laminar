import type { Pat } from '../frontend/ast.ts';
import { tyKey } from '../frontend/infer/effects.ts';
import type { TypeDefinitions } from '../frontend/infer.ts';
import { mapType, type Ty } from '../frontend/types.ts';
import type { CoverageDomain, CoveragePattern, CoverageConstructor } from '../pattern-coverage.ts';

export function sourcePattern(p: Pat | undefined): CoveragePattern {
    if (!p || p.type === 'id' || p.type === 'drop' || p.type === 'others') return null;
    if (p.type === 'lens') return sourcePattern(p.inner);
    if (p.type === 'bool') return { tag: p.value ? '$true' : '$false' };
    if (p.type === 'tuple') return { tag: '$tuple', args: p.items.map(sourcePattern) };
    if (p.type === 'record' && !p.fields.length) return null;
    if (p.type === 'record')
        return {
            tag: '$record',
            fields: Object.fromEntries(p.fields.map((f) => [f.name, sourcePattern(f.pat)])),
        };
    if (p.type === 'constructor' && p.wrapper) return sourcePattern(p.args[0]);
    if (p.type === 'constructor') return { tag: p.name, args: p.args.map(sourcePattern) };
    return { tag: literalTag(p) };
}

/**
 * A literal's value, so that one can be seen to repeat another. Coverage of its type, which has no
 * list of constructors, takes no account of it. Two spellings of one value may differ here, never
 * the other way round.
 */
function literalTag(p: Pat & { type: 'number' | 'char' | 'string' }): string {
    if (p.type !== 'number') return `$${p.type}:${p.type === 'char' ? p.value : p.text}`;
    if (Object.is(p.value, -0)) return '$number:-0';
    const whole =
        p.int !== undefined
            ? BigInt(p.int)
            : Number.isSafeInteger(p.value)
              ? BigInt(p.value)
              : p.value;
    return `$number:${whole}`;
}

export function sourceDomain(
    type: Ty,
    resolve: (t: Ty) => Ty,
    definitions: TypeDefinitions,
): CoverageDomain {
    const cache = new Map<string, CoverageDomain>();
    const domain = (input: Ty): CoverageDomain => {
        const t = resolve(input),
            key = tyKey(t);
        const prior = cache.get(key);
        if (prior) return prior;
        const result: CoverageDomain = { key };
        cache.set(key, result);
        const cases = (row: Ty): CoverageConstructor[] => {
            const r = resolve(row);
            if (r.tag !== 'record') return [{ tag: '$open', args: [] }];
            return [
                ...r.fields.map((f) => {
                    const payload = resolve(f.type);
                    return {
                        tag: f.name,
                        args: (payload.tag === 'tuple' ? payload.items : [payload]).map(domain),
                    };
                }),
                ...(r.rest ? [{ tag: '$open', args: [] }] : []),
            ];
        };
        if (t.tag === 'tuple')
            result.constructors = () => [{ tag: '$tuple', args: t.items.map(domain) }];
        else if (t.tag === 'record')
            result.constructors = () => [
                {
                    tag: '$record',
                    fields: t.fields.map((f) => f.name),
                    args: t.fields.map((f) => domain(f.type)),
                },
            ];
        else if (t.tag === 'union') result.constructors = () => cases(t.row);
        else if (t.tag === 'con') {
            if (t.name === 'Bool')
                result.constructors = () => [
                    { tag: '$true', args: [] },
                    { tag: '$false', args: [] },
                ];
            else {
                const definition = definitions.get(t.name);
                if (definition?.kind === 'nominal')
                    result.constructors = () => {
                        const backing = mapType(definition.backing, (variable) => {
                            if (variable.tag !== 'meta' && variable.tag !== 'rigid')
                                return undefined;
                            const at = definition.quantified.indexOf(variable.id);
                            return at < 0 ? undefined : t.args[at];
                        });
                        return definition.wraps
                            ? (domain(backing).constructors?.() ?? [{ tag: '$unknown', args: [] }])
                            : backing.tag === 'union'
                              ? cases(backing.row)
                              : [{ tag: t.name, args: [domain(backing)] }];
                    };
            }
        }
        return result;
    };
    return domain(type);
}
