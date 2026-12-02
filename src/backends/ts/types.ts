import type { SemanticType, SemanticFlow } from '../../frontend/elaborated.ts';
import { BackendDiagnostic } from '../../backend/target.ts';
import { constructorsOfType, nominalCase, type IRScheme } from '../../typed-ir/typed-ir.ts';
import { OPENED } from '../../frontend/elaborated.ts';
import { identifier } from './syntax.ts';
const q = JSON.stringify;
const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
export function tsTypes(
    exact: boolean,
    imports: readonly IRScheme[] = [],
    variables?: ReadonlySet<string>,
    options: { readonly exportDeclarations?: boolean; readonly suspending?: boolean } = {},
) {
    const name = (id: string) => 'l_' + identifier(id);
    const type = (t: SemanticType): string => {
        switch (t.tag) {
            case 'variable':
                return !variables || variables.has(t.id) ? name(t.id) : 'unknown';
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
                                        ? `N_${identifier(t.name)}${t.args.length ? `<${t.args.map(type)}>` : ''}`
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
    const declarations = () =>
        [
            ...new Set(
                imports
                    .filter((i) => i.definition.startsWith('constructor/'))
                    .map((i) => i.definition.split('/')[1]!),
            ),
        ]
            .map((n) => {
                const scheme = imports.find((i) => i.definition.startsWith(`constructor/${n}/`))!;
                const f = scheme.type;
                if (f.tag !== 'fn' || f.result.tag !== 'plain' || f.result.value.tag !== 'con')
                    return fail('Constructor scheme');
                const t = f.result.value;
                return `${options.exportDeclarations ? 'export ' : ''}type N_${identifier(n)}${t.args.length ? `<${t.args.map((a) => type(a.tag === 'union' ? a.row : a))}>` : ''} = ${constructorsOfType(
                    imports,
                    n,
                )
                    .map(
                        (tag) =>
                            `{readonly tag:${q(tag)};readonly items:readonly [${nominalCase(imports, t, tag)!.map(type)}]}`,
                    )
                    .join(' | ')};`;
            })
            .join('\n');
    const flow = (t: SemanticFlow): string =>
        t.tag === 'plain' ? type(t.value) : `Lens<${type(t.read)},${type(t.write)}>`;
    return { type, flow, declarations };
}
