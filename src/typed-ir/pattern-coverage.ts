import { OPENED, type SemanticType } from '../frontend/elaborated.ts';
import { erasedCases } from '../frontend/erase-unions.ts';
import {
    constructorsOfType,
    nominalCase,
    typeKey,
    type IRScheme,
    type IRNominalType,
    type IRPattern,
} from './typed-ir.ts';
import type { CoverageDomain, CoveragePattern } from '../pattern-coverage.ts';

export function irPattern(p: IRPattern): CoveragePattern {
    if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return null;
    if (p.kind === 'literal')
        return { tag: typeof p.value === 'boolean' ? (p.value ? '$true' : '$false') : '$literal' };
    if (p.kind === 'tuple') return { tag: '$tuple', args: p.items.map(irPattern) };
    if (p.kind === 'record' && !p.fields.length) return null;
    if (p.kind === 'record')
        return {
            tag: '$record',
            fields: Object.fromEntries(p.fields.map((f) => [f.name, irPattern(f.pattern)])),
        };
    return { tag: p.name, args: p.items.map(irPattern) };
}
export function semanticDomain(
    type: SemanticType,
    imports: readonly IRScheme[],
    nominalTypes: readonly IRNominalType[] = [],
): CoverageDomain {
    const cache = new Map<string, CoverageDomain>();
    const domain = (t: SemanticType): CoverageDomain => {
        const key = typeKey(t),
            prior = cache.get(key);
        if (prior) return prior;
        const result: CoverageDomain = { key };
        cache.set(key, result);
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
        else if (t.tag === 'union')
            result.constructors = () =>
                t.row.tag === 'record'
                    ? [
                          ...t.row.fields.map((f) => ({
                              tag: f.name,
                              args: (f.type.tag === 'tuple' ? f.type.items : [f.type]).map(domain),
                          })),
                          ...(t.row.rest ? [{ tag: '$open', args: [] }] : []),
                      ]
                    : [{ tag: '$open', args: [] }];
        else if (t.tag === 'con') {
            if (t.name === 'Bool')
                result.constructors = () => [
                    { tag: '$true', args: [] },
                    { tag: '$false', args: [] },
                ];
            else if (t.name === OPENED && t.args[0]?.tag === 'con' && t.args[1])
                result.constructors = () => [
                    {
                        tag: (t.args[0] as SemanticType & { tag: 'con' }).name,
                        args: [domain(t.args[1]!)],
                    },
                ];
            else {
                const tags = constructorsOfType(imports, t.name);
                if (!tags.length && nominalTypes.some((n) => n.name === t.name && !n.cases.length))
                    result.constructors = () => [];
                else if (tags.length)
                    result.constructors = () =>
                        tags.map((tag) => ({
                            tag,
                            args: (nominalCase(imports, t, tag) ?? []).map(domain),
                        }));
                else if (/^\$[^$]+\.\d/.test(t.name))
                    result.constructors = () =>
                        [...(erasedCases(t) ?? [])].map(([tag, args]) => ({
                            tag,
                            args: args.map(domain),
                        }));
            }
        }
        return result;
    };
    return domain(type);
}
