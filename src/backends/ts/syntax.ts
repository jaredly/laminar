/** Small target syntax tree. Type annotations are target type syntax, never Laminar source. */
export type Expression =
    | { kind: 'name'; name: string }
    | { kind: 'literal'; value: string | number | boolean | null }
    | { kind: 'array'; items: Expression[] }
    | { kind: 'object'; fields: { name: string; value: Expression }[] }
    | { kind: 'member'; object: Expression; key: string | Expression }
    | { kind: 'call'; callee: Expression; args: Expression[]; types?: string[] }
    | {
          kind: 'binary';
          operator: '+' | '-' | '*' | '===' | '!==';
          left: Expression;
          right: Expression;
      }
    | { kind: 'assign'; target: Expression; value: Expression }
    | { kind: 'arrow'; parameters: Parameter[]; body: Expression | Statement[]; returns?: string };
export type Parameter = { name: string; type?: string };
export type Statement =
    | { kind: 'variable'; name: string; mutable?: boolean; type?: string; value: Expression }
    | { kind: 'expression'; value: Expression }
    | { kind: 'return'; value?: Expression }
    | { kind: 'block'; body: Statement[] }
    | { kind: 'if'; condition: Expression; then: Statement[]; otherwise?: Statement[] }
    | {
          kind: 'function';
          name: string;
          exported?: boolean;
          parameters: Parameter[];
          returns: string;
          generics?: string[];
          body: Statement[];
      };
export type TsModule = { statements: Statement[] };

const keywords = new Set(
    'await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield abstract as asserts any async boolean constructor declare get infer intrinsic is keyof module namespace never number object of readonly require set string symbol type undefined unique unknown from global bigint using eval arguments'.split(
        ' ',
    ),
);
/** Injective encoding: underscores are escaped too, so source names cannot mimic escapes. */
export function identifier(name: string): string {
    const encoded =
        [...name]
            .map((char, index) =>
                (index === 0 ? /^[A-Za-z$]$/ : /^[A-Za-z0-9$]$/).test(char)
                    ? char
                    : `_u${char.codePointAt(0)!.toString(16)}_`,
            )
            .join('') || '_empty';
    return keywords.has(encoded) ? `_kw_${encoded}` : encoded;
}
export class Names {
    private readonly names = new Map<string, string>();
    private readonly counts = new Map<string, number>();
    get(id: string, hint = id): string {
        const found = this.names.get(id);
        if (found) return found;
        const base = identifier(hint);
        const count = this.counts.get(base) ?? 0;
        this.counts.set(base, count + 1);
        const name = count ? `${base}_${count}` : base;
        this.names.set(id, name);
        return name;
    }
}
const annotation = (type?: string) => (type ? `: ${type}` : '');
const parameters = (items: Parameter[]) =>
    items.map((p) => `${identifier(p.name)}${annotation(p.type)}`).join(', ');
function expression(e: Expression, depth: number): string {
    switch (e.kind) {
        case 'name':
            return identifier(e.name);
        case 'literal': {
            if (
                typeof e.value === 'number' &&
                (!Number.isFinite(e.value) || Object.is(e.value, -0))
            )
                return Object.is(e.value, -0)
                    ? '-0'
                    : Number.isNaN(e.value)
                      ? 'Number.NaN'
                      : e.value < 0
                        ? 'Number.NEGATIVE_INFINITY'
                        : 'Number.POSITIVE_INFINITY';
            return JSON.stringify(e.value);
        }
        case 'array':
            return `[${e.items.map((v) => expression(v, depth)).join(', ')}]`;
        case 'object':
            return `({ ${e.fields.map((f) => `${JSON.stringify(f.name)}: ${expression(f.value, depth)}`).join(', ')} })`;
        case 'member':
            return `${expression(e.object, depth)}[${typeof e.key === 'string' ? JSON.stringify(e.key) : expression(e.key, depth)}]`;
        case 'call':
            return `${expression(e.callee, depth)}${e.types?.length ? `<${e.types.join(', ')}>` : ''}(${e.args.map((v) => expression(v, depth)).join(', ')})`;
        case 'assign':
            return `(${expression(e.target, depth)} = ${expression(e.value, depth)})`;
        case 'binary':
            return `(${expression(e.left, depth)} ${e.operator} ${expression(e.right, depth)})`;
        case 'arrow':
            return `((${parameters(e.parameters)})${annotation(e.returns)} => ${Array.isArray(e.body) ? block(e.body, depth) : expression(e.body, depth)})`;
    }
}
function block(body: Statement[], depth: number): string {
    return `{\n${body.map((s) => statement(s, depth + 1)).join('')}${'    '.repeat(depth)}}`;
}
function statement(s: Statement, depth: number): string {
    const indent = '    '.repeat(depth);
    let text: string;
    switch (s.kind) {
        case 'variable':
            text = `${s.mutable ? 'let' : 'const'} ${identifier(s.name)}${annotation(s.type)} = ${expression(s.value, depth)};`;
            break;
        case 'expression':
            text = `${expression(s.value, depth)};`;
            break;
        case 'return':
            text = `return${s.value ? ` ${expression(s.value, depth)}` : ''};`;
            break;
        case 'block':
            text = block(s.body, depth);
            break;
        case 'if':
            text = `if (${expression(s.condition, depth)}) ${block(s.then, depth)}${s.otherwise ? ` else ${block(s.otherwise, depth)}` : ''}`;
            break;
        case 'function':
            text = `${s.exported ? 'export ' : ''}function ${identifier(s.name)}${s.generics?.length ? `<${s.generics.join(', ')}>` : ''}(${parameters(s.parameters)}): ${s.returns} ${block(s.body, depth)}`;
            break;
    }
    return `${indent}${text}\n`;
}
export function printModule(module: TsModule): string {
    return module.statements.map((s) => statement(s, 0)).join('\n');
}
