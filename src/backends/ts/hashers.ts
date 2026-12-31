import { BackendDiagnostic } from '@/src/backend/target.ts';
import { isWordType } from '@/src/scalars.ts';
import type { SemanticType } from '@/src/core/semantic.ts';
import { constructorsOfType, nominalCase, typeKey, type Schemes } from '@/src/typed-ir/typed-ir.ts';
import type { HashNode } from './runtime.ts';

export const createsHashTable = (name: string): boolean => name === 'mapNew' || name === 'setNew';

export function hashKeyType(type: SemanticType): SemanticType {
    if (
        type.tag !== 'fn' ||
        type.result.tag !== 'plain' ||
        type.result.value.tag !== 'con' ||
        !type.result.value.args[0]
    )
        throw new BackendDiagnostic('ts-unsupported', 'Hash table constructor has no key type');
    return type.result.value.args[0];
}

type Plan = {
    readonly nodes: readonly HashNode[];
    readonly parameters: readonly string[];
    name?: string;
};

export function createTsHashers(
    imports: Schemes,
    reserveName: (key: string) => string,
    parameterName: (id: string) => string,
    javascript: boolean,
) {
    const plans = new Map<string, Plan>();
    function plan(type: SemanticType): Plan {
        const key = typeKey(type);
        const prior = plans.get(key);
        if (prior) return prior;
        const nodes: HashNode[] = [];
        const seen = new Map<string, number>();
        const parameters: string[] = [];
        function visit(type: SemanticType): number {
            const key = typeKey(type);
            const prior = seen.get(key);
            if (prior !== undefined) return prior;
            const at = nodes.length;
            if (at >= 1024)
                throw new BackendDiagnostic(
                    'ts-unsupported',
                    'The type of a hash table key does not stop growing',
                );
            seen.set(key, at);
            nodes.push({ kind: 'tuple', items: [] });
            nodes[at] = node(type);
            return at;
        }
        function node(type: SemanticType): HashNode {
            switch (type.tag) {
                case 'variable': {
                    const prior = parameters.indexOf(type.id);
                    const parameter = prior === -1 ? parameters.push(type.id) - 1 : prior;
                    return { kind: 'parameter', parameter };
                }
                case 'tuple':
                    return { kind: 'tuple', items: type.items.map(visit) };
                case 'record':
                    return {
                        kind: 'record',
                        fields: [...type.fields]
                            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
                            .map(({ name, type }) => [name, visit(type)]),
                        ...(type.rest ? { rest: visit(type.rest) } : {}),
                    };
                case 'union':
                    return { kind: 'union', row: visit(type.row) };
                case 'con': {
                    if (type.name === 'Int') return { kind: 'int' };
                    if (type.name === 'String') return { kind: 'string' };
                    if (type.name === 'Bool') return { kind: 'bool' };
                    if (type.name === 'Char') return { kind: 'char' };
                    if (isWordType(type.name)) return { kind: 'word', word: type.name };
                    if (type.name === 'List') return { kind: 'list', item: visit(type.args[0]!) };
                    return {
                        kind: 'variant',
                        cases: constructorsOfType(imports, type.name).map((tag) => [
                            tag,
                            nominalCase(imports, type, tag)!.map(visit),
                        ]),
                    };
                }
                default:
                    throw new BackendDiagnostic('ts-unsupported', 'Expected a Hashable key type');
            }
        }
        visit(type);
        const made: Plan = { nodes, parameters };
        plans.set(key, made);
        return made;
    }
    return {
        parameters: (type: SemanticType): readonly string[] => plan(type).parameters,
        expression(type: SemanticType): string {
            if (type.tag === 'variable') return parameterName(type.id);
            const made = plan(type);
            made.name ??= reserveName(typeKey(type));
            const parameters = made.parameters.map(parameterName);
            return parameters.length
                ? `makeHashKey(${made.name},[${parameters.join(',')}])`
                : `makeHashKey(${made.name})`;
        },
        declarations(): string {
            return [...plans.values()]
                .filter(({ name }) => name)
                .map(
                    ({ name, nodes }) =>
                        `const ${name} = ${JSON.stringify(nodes)}${javascript ? '' : ' as const'};`,
                )
                .join('\n');
        },
    };
}
