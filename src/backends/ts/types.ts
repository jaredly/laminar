import type { SemanticType, SemanticFlow } from '../../frontend/elaborated.ts';
import { BackendDiagnostic } from '../../backend/target.ts';
import { constructorsOfType, nominalCase, type IRScheme } from '../../typed-ir/typed-ir.ts';
import { OPENED } from '../../frontend/elaborated.ts';
import { TsNames, genericName } from './names.ts';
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
        if (!i.definition.startsWith('constructor/')) continue;
        const n = i.definition.split('/')[1]!;
        if (!nominalNames.has(n)) nominalNames.set(n, names.get(`nominal/${n}`, n));
    }
    const nominal = (n: string): string => {
        needed.add(n);
        return nominalNames.get(n)!;
    };
    const type = (t: SemanticType): string => {
        switch (t.tag) {
            case 'variable':
                if (parameters.has(t.id)) return parameters.get(t.id)!;
                usedVariables.add(t.id);
                return !variables || variables.has(t.id)
                    ? (typeNames.get(t.id) ?? names.get(t.id, 'T'))
                    : 'unknown';
            case 'con':
                return t.name === 'Vector'
                    ? `Vector<${type(t.args[0]!)}>`
                    : t.name === 'Chan'
                      ? `Channel<${type(t.args[0]!)}>`
                      : t.name === '$replaceable'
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
        // Payloads enqueue nominal uses; each declaration is rendered once, so
        // recursive and mutually recursive references terminate naturally.
        while ([...needed].some((n) => !rendered.has(n))) {
            for (const n of [...needed].sort()) {
                if (rendered.has(n)) continue;
                const scheme = imports.find((i) => i.definition.startsWith(`constructor/${n}/`))!;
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
            .join('\n');
    };
    const flow = (t: SemanticFlow): string =>
        t.tag === 'plain' ? type(t.value) : `Lens<${type(t.read)},${type(t.write)}>`;
    return { type, flow, declarations, usedVariables };
}
