import type { SemanticType, SemanticFlow } from '@/src/frontend/elaborated.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import {
    constructorsOfType,
    nominalCase,
    mapSemantic,
    typeKey,
    type IRScheme,
} from '@/src/typed-ir/typed-ir.ts';
import { OPENED } from '@/src/frontend/elaborated.ts';
import { reportingName } from '@/src/reporting.ts';
import { TsNames, genericName } from './names.ts';
import { isConstructor, constructorPrefix } from '@/src/definition-names.ts';
const q = JSON.stringify;
const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
export function tsTypes(
    exact: boolean,
    imports: readonly IRScheme[] = [],
    variables?: ReadonlySet<string>,
    options: {
        readonly exportDeclarations?: boolean;
        readonly suspending?: boolean;
        readonly names?: TsNames;
        readonly typeNames?: ReadonlyMap<string, string>;
        readonly typeAliases?: readonly { name: string; type: SemanticType }[];
    } = {},
) {
    const names = options.names ?? new TsNames();
    const typeNames = options.typeNames ?? new Map<string, string>();
    const usedVariables = new Set<string>();
    const needed = new Set<string>();
    let parameters: ReadonlyMap<string, string> = new Map();
    // Reserve the nominal namespace before any function locals are allocated.
    for (const scheme of imports)
        scheme.quantified.forEach((_, k) => names.taken.add(genericName(k)));
    const nominalNames = new Map<string, string>();
    for (const i of imports) {
        if (!isConstructor(i.definition)) continue;
        const n = i.definition.split('/')[1]!;
        if (!nominalNames.has(n)) nominalNames.set(n, names.get(`nominal/${n}`, reportingName(n)));
    }
    const nominal = (n: string): string => {
        needed.add(n);
        return nominalNames.get(n)!;
    };
    // Alpha-normalize free variables in occurrence order, preserving nominal identities.
    // Definitions own their parameters: no alias can capture a function-local generic.
    const structural = new Map<string, { name: string; type: SemanticType; ids: string[] }>();
    const aliasKey = (t: SemanticType) => {
        const ids: string[] = [];
        return typeKey(
            mapSemantic(t, (id) => {
                if (!ids.includes(id)) ids.push(id);
                return { tag: 'variable', id: `alias${ids.indexOf(id)}`, rigid: false };
            }),
        );
    };
    const sourceAliases = new Map(
        (options.typeAliases ?? []).map((a) => [aliasKey(a.type), a.name]),
    );
    let expanding: string | undefined;
    const type = (t: SemanticType): string => {
        if (
            t.tag === 'union' &&
            (t.row.tag !== 'record' ||
                t.row.fields.length > 1 ||
                t.row.rest ||
                t.row.fields.some(
                    (f) => f.type.tag === 'tuple' && f.type.items.some((t) => t.tag === 'record'),
                ))
        ) {
            const ids: string[] = [];
            const normalized = mapSemantic(t, (id) => {
                if (!ids.includes(id)) ids.push(id);
                return { tag: 'variable', id: `alias${ids.indexOf(id)}`, rigid: false };
            });
            const key = typeKey(normalized);
            if (expanding !== key) {
                let alias = structural.get(key);
                if (!alias) {
                    alias = {
                        name: names.get(
                            `structural/${key}`,
                            sourceAliases.get(key) ?? `ErrorRow${structural.size + 1}`,
                        ),
                        type: normalized,
                        ids: ids.map((_, k) => `alias${k}`),
                    };
                    structural.set(key, alias);
                }
                return (
                    alias.name +
                    (ids.length
                        ? `<${ids.map((id) => type({ tag: 'variable', id, rigid: false })).join(',')}>`
                        : '')
                );
            }
        }
        switch (t.tag) {
            case 'variable':
                if (parameters.has(t.id)) return parameters.get(t.id)!;
                usedVariables.add(t.id);
                return !variables || variables.has(t.id)
                    ? (typeNames.get(t.id) ?? names.get(t.id, 'T'))
                    : 'unknown';
            case 'con':
                if (t.name === 'Map') return `HashMap<${t.args.map((arg) => type(arg)).join(',')}>`;
                if (t.name === 'Set') return `HashSet<${type(t.args[0]!)}>`;
                if (t.name === 'StringBuilder') return 'StringBuilder';
                return t.name === 'Vector'
                    ? `Vector<${type(t.args[0]!)}>`
                    : t.name === 'Chan'
                      ? `Channel<${type(t.args[0]!)}>`
                      : t.name === '$replaceable' || t.name === '$fixed'
                        ? 'unknown'
                        : t.name === 'Int'
                          ? exact
                              ? 'bigint'
                              : 'number'
                          : ['Float', 'U8', 'U32'].includes(t.name)
                            ? 'number'
                            : t.name === 'U64'
                              ? 'bigint'
                              : t.name === 'Bool'
                                ? 'boolean'
                                : t.name === 'String'
                                  ? 'string'
                                  : t.name === 'Char'
                                    ? 'Char'
                                    : t.name === OPENED
                                      ? `{readonly tag:${q((t.args[0] as SemanticType & { tag: 'con' }).name)};readonly items:readonly [${type(t.args[1]!)}]}`
                                      : constructorsOfType(imports, t.name).length
                                        ? `${nominal(t.name)}${t.args.length ? `<${t.args.map(type)}>` : ''}`
                                        : fail(`Type ${t.name} is not yet supported`);
            case 'tuple':
                return t.items.length ? `readonly [${t.items.map(type)}]` : 'null';
            case 'record':
                return `({${t.fields.map((f) => `readonly ${q(f.name)}: ${type(f.type)}`).join(';')}}${t.rest ? ` & ${type(t.rest)}` : ''})`;
            case 'union':
                return t.row.tag === 'record'
                    ? t.row.fields
                          .map(
                              (f) =>
                                  `{readonly tag:${q(f.name)};readonly items:${f.type.tag === 'tuple' ? `readonly [${f.type.items.map(type)}]` : type(f.type)}}`,
                          )
                          .concat(t.row.rest ? [unionRow(type(t.row.rest))] : [])
                          .join(' | ') || 'never'
                    : unionRow(type(t.row));
            case 'needs':
                return 'unknown';
            case 'fn':
                return `(${t.args.map((a, i) => `a${i}: ${flow(a)}`).join(',')}) => ${options.suspending ? `Run<${flow(t.result)}>` : flow(t.result)}`;
            default:
                return fail('Unsupported type');
        }
    };
    const unionRow = (row: string) =>
        `{[K in keyof ${row}]:{readonly tag:K;readonly items:${row}[K] extends null ? readonly [] : ${row}[K] extends readonly unknown[] ? ${row}[K] : never}}[keyof ${row}]`;
    const declarations = () => {
        const rendered = new Map<string, string>();
        const renderedAliases = new Map<string, string>();
        // Payloads enqueue nominal uses; each declaration is rendered once, so
        // recursive and mutually recursive references terminate naturally.
        while (
            [...needed].some((n) => !rendered.has(n)) ||
            [...structural.keys()].some((k) => !renderedAliases.has(k))
        ) {
            for (const [key, alias] of structural) {
                if (renderedAliases.has(key)) continue;
                expanding = key;
                parameters = new Map(alias.ids.map((id, k) => [id, genericName(k)]));
                const payload = type(alias.type);
                renderedAliases.set(
                    key,
                    `${options.exportDeclarations ? 'export ' : ''}type ${alias.name}${alias.ids.length ? `<${alias.ids.map((_, k) => genericName(k)).join(',')}>` : ''} = ${payload};`,
                );
                parameters = new Map();
                expanding = undefined;
            }
            for (const n of [...needed].sort()) {
                if (rendered.has(n)) continue;
                const scheme = imports.find((i) => i.definition.startsWith(constructorPrefix(n)))!;
                const f = scheme.type;
                if (f.tag !== 'fn' || f.result.tag !== 'plain' || f.result.value.tag !== 'con')
                    return fail('Constructor scheme');
                const t = f.result.value;
                const ids = t.args.map((a) => (a.tag === 'union' ? a.row : a));
                parameters = new Map(
                    ids.flatMap((a, k) =>
                        a.tag === 'variable' ? [[a.id, genericName(k)] as const] : [],
                    ),
                );
                const generic = ids.length ? `<${ids.map((a) => type(a))}>` : '';
                const payload = constructorsOfType(imports, n)
                    .map(
                        (tag) =>
                            `{readonly tag:${q(tag)};readonly items:readonly [${nominalCase(imports, t, tag)!.map(type)}]}`,
                    )
                    .join(' | ');
                parameters = new Map();
                rendered.set(
                    n,
                    `${options.exportDeclarations ? 'export ' : ''}type ${nominalNames.get(n)}${generic} = ${payload};`,
                );
            }
        }
        return [...rendered]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, source]) => source)
            .concat([...renderedAliases.values()])
            .join('\n');
    };
    const flow = (t: SemanticFlow): string =>
        t.tag === 'plain' ? type(t.value) : `Lens<${type(t.read)},${type(t.write)}>`;
    return { type, flow, declarations, usedVariables };
}
