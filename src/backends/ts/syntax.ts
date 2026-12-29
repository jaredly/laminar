import { fuseAdjacent } from '@/src/backend/imperative/fusion.ts';
/** Small target syntax tree. Type annotations are target type syntax, never Laminar source. */
export type Expression =
    // Migration boundaries are never assumed pure or duplicated by target passes.
    | { kind: 'opaque'; source: string }
    | { kind: 'reference'; id: string; spelling: string }
    | { kind: 'verbatim-literal'; source: string }
    | { kind: 'name'; name: string }
    | { kind: 'literal'; value: string | number | boolean | null }
    | { kind: 'array'; items: Expression[] }
    | { kind: 'object'; fields: { name: string; value: Expression }[] }
    | { kind: 'member'; object: Expression; key: string | Expression }
    | { kind: 'call' | 'new'; callee: Expression; args: Expression[]; types?: string[] }
    | {
          kind: 'binary';
          operator: '+' | '-' | '*' | '/' | '%' | '===' | '!==' | '<' | '>' | '<=' | '>=';
          left: Expression;
          right: Expression;
      }
    | { kind: 'delegate'; value: Expression }
    | { kind: 'unary'; operator: '-' | '!'; value: Expression }
    | { kind: 'assign'; target: Expression; value: Expression }
    | { kind: 'arrow'; parameters: Parameter[]; body: Expression | Statement[]; returns?: string };
export type Parameter = { name: string; type?: string };
export type Statement =
    | { kind: 'opaque'; source: string }
    | { kind: 'local'; id: string; spelling: string; type?: string; value: Expression }
    | { kind: 'declare'; spelling: string; type?: string }
    | { kind: 'variable'; name: string; mutable?: boolean; type?: string; value: Expression }
    | { kind: 'expression'; value: Expression }
    | { kind: 'return'; value?: Expression }
    | { kind: 'throw'; value: Expression }
    | { kind: 'try'; body: Statement[]; caught: string; handler: Statement[] }
    /** `always` runs however `body` is left. */
    | { kind: 'finally'; body: Statement[]; always: Statement[] }
    | {
          kind: 'switch';
          value: Expression;
          /** `also`: more values with the same body. */
          cases: {
              value?: Expression;
              also?: Expression[];
              body: Statement[];
              terminal?: boolean;
          }[];
      }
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
/** Larger values bind more tightly. Opaque fragments are conservative boundaries. */
function precedence(e: Expression): number {
    if (e.kind === 'opaque' || e.kind === 'arrow' || e.kind === 'assign') return 1;
    if (e.kind === 'delegate') return 2;
    if (e.kind === 'unary') return 16;
    if (e.kind === 'binary')
        return ['*', '/', '%'].includes(e.operator)
            ? 14
            : e.operator === '+' || e.operator === '-'
              ? 13
              : 10;
    if (
        e.kind === 'literal' &&
        typeof e.value === 'number' &&
        (e.value < 0 || Object.is(e.value, -0))
    )
        return 16;
    if (e.kind === 'object') return 1;
    return 20;
}
export function printExpression(e: Expression, depth = 0, context = 0): string {
    const source = expression(e, depth);
    return precedence(e) < context ? `(${source})` : source;
}
function expression(e: Expression, depth: number): string {
    switch (e.kind) {
        case 'opaque':
        case 'verbatim-literal':
            return e.source;
        case 'reference':
            return e.spelling;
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
            return `[${e.items.map((v) => printExpression(v, depth)).join(', ')}]`;
        case 'object':
            return `{ ${e.fields.map((f) => `${JSON.stringify(f.name)}: ${printExpression(f.value, depth)}`).join(', ')} }`;
        case 'member':
            return `${printExpression(e.object, depth, 19)}[${typeof e.key === 'string' ? JSON.stringify(e.key) : printExpression(e.key, depth)}]`;
        case 'new':
        case 'call':
            return `${e.kind === 'new' ? 'new ' : ''}${printExpression(e.callee, depth, 19)}${e.types?.length ? `<${e.types.join(', ')}>` : ''}(${e.args.map((v) => printExpression(v, depth)).join(', ')})`;
        case 'delegate':
            return `yield* ${printExpression(e.value, depth, 2)}`;
        case 'unary':
            return e.operator === '-'
                ? `-(${printExpression(e.value, depth)})`
                : `!${printExpression(e.value, depth, 17)}`;
        case 'assign':
            return `${printExpression(e.target, depth, 2)} = ${printExpression(e.value, depth, 1)}`;
        case 'binary':
            return `${printExpression(e.left, depth, precedence(e))} ${e.operator} ${printExpression(e.right, depth, precedence(e) + 1)}`;
        case 'arrow':
            return `(${parameters(e.parameters)})${annotation(e.returns)} => ${Array.isArray(e.body) ? block(e.body, depth) : printExpression(e.body, depth, e.body.kind === 'object' ? 2 : 0)}`;
    }
}
function block(body: Statement[], depth: number): string {
    return `{\n${body.map((s) => statement(s, depth + 1)).join('')}${'    '.repeat(depth)}}`;
}
function statement(s: Statement, depth: number): string {
    const indent = '    '.repeat(depth);
    let text: string;
    switch (s.kind) {
        case 'opaque':
            return `${indent}${s.source}\n`;
        case 'local':
            text = `const ${s.spelling}${annotation(s.type)} = ${printExpression(s.value, depth)};`;
            break;
        case 'declare':
            text = `let ${s.spelling}${annotation(s.type)};`;
            break;
        case 'variable':
            text = `${s.mutable ? 'let' : 'const'} ${identifier(s.name)}${annotation(s.type)} = ${printExpression(s.value, depth)};`;
            break;
        case 'expression':
            text = `${s.value.kind === 'opaque' || s.value.kind === 'object' ? `(${printExpression(s.value, depth)})` : printExpression(s.value, depth)};`;
            break;
        case 'try':
            text = `try ${block(s.body, depth)} catch (${s.caught}) ${block(s.handler, depth)}`;
            break;
        case 'finally':
            text = `try ${block(s.body, depth)} finally ${block(s.always, depth)}`;
            break;
        case 'throw':
            text = `throw ${printExpression(s.value, depth)};`;
            break;
        case 'switch':
            text = `switch (${printExpression(s.value, depth)}) {\n${s.cases.map((c) => `${'    '.repeat(depth + 1)}${c.value ? [c.value, ...(c.also ?? [])].map((v) => `case ${printExpression(v, depth)}:`).join(' ') : 'default:'} ${block(c.terminal ? c.body : [...c.body, { kind: 'opaque', source: 'break;' }], depth + 1)}\n`).join('')}${indent}}`;
            break;
        case 'return':
            text = `return${s.value ? ` ${printExpression(s.value, depth)}` : ''};`;
            break;
        case 'block':
            text = block(s.body, depth);
            break;
        case 'if':
            text = `if (${printExpression(s.condition, depth)}) ${block(s.then, depth)}${s.otherwise ? ` else ${s.otherwise.length === 1 && s.otherwise[0]!.kind === 'if' ? statement(s.otherwise[0]!, depth).trim() : block(s.otherwise, depth)}` : ''}`;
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

export function printStatements(body: Statement[]): string {
    return body.map((s) => statement(s, 0)).join('');
}

/** Structural traversal deliberately stops at closures and opaque migration
 * boundaries. Those regions can capture arbitrary locals and forbid forwarding. */
function expressionParts(e: Expression): Expression[] | undefined {
    switch (e.kind) {
        case 'reference':
        case 'literal':
        case 'verbatim-literal':
        case 'name':
            return [];
        case 'array':
            return e.items;
        case 'new':
        case 'call':
            return [e.callee, ...e.args];
        case 'binary':
            return [e.left, e.right];
        case 'unary':
        case 'delegate':
            return [e.value];
        default:
            return undefined;
    }
}
function expressionReads(e: Expression): string[] | undefined {
    if (e.kind === 'reference') return [e.id];
    const parts = expressionParts(e);
    if (!parts) return;
    const reads = parts.map(expressionReads);
    return reads.some((r) => !r) ? undefined : reads.flatMap((r) => r!);
}
function replacePart(e: Expression, parts: Expression[]): Expression {
    switch (e.kind) {
        case 'array':
            return { ...e, items: parts };
        case 'new':
        case 'call':
            return { ...e, callee: parts[0]!, args: parts.slice(1) };
        case 'binary':
            return { ...e, left: parts[0]!, right: parts[1]! };
        case 'unary':
        case 'delegate':
            return { ...e, value: parts[0]! };
        default:
            return e;
    }
}
const stable = (e: Expression): boolean =>
    ['reference', 'name', 'literal', 'verbatim-literal'].includes(e.kind);
/** Forward only into the first evaluating operand. All preceding operands must
 * be stable: a call/trap/read must retain its position relative to every effect. */
function substitute(e: Expression, id: string, value: Expression): Expression | undefined {
    if (e.kind === 'reference' && e.id === id) return value;
    const parts = expressionParts(e);
    if (!parts) return;
    for (let n = 0; n < parts.length; n++) {
        const reads = expressionReads(parts[n]!);
        if (!reads) return;
        if (reads.includes(id)) {
            const replaced = substitute(parts[n]!, id, value);
            if (!replaced) return;
            return replacePart(
                e,
                parts.map((p, k) => (k === n ? replaced : p)),
            );
        }
        if (!stable(parts[n]!)) return;
    }
}
function statementReads(s: Statement): string[] | undefined {
    if (s.kind === 'local' || s.kind === 'return' || s.kind === 'throw' || s.kind === 'expression')
        return s.value && expressionReads(s.value);
    if (s.kind === 'if') {
        const reads = [
            expressionReads(s.condition),
            ...s.then.map(statementReads),
            ...(s.otherwise ?? []).map(statementReads),
        ];
        return reads.some((r) => !r) ? undefined : reads.flatMap((r) => r!);
    }
    return undefined;
}
/** TS adapter for the shared imperative adjacent-local pass. Numeric folding is
 * absent; checked arithmetic, throws and generator delegation remain ordered. */
export function simplifyValues(body: Statement[], contextual = true): Statement[] {
    const nested = body.map((s): Statement => {
        if (s.kind === 'block' || s.kind === 'finally')
            return { ...s, body: simplifyValues(s.body, contextual) };
        if (s.kind === 'if')
            return {
                ...s,
                then: simplifyValues(s.then, contextual),
                otherwise: s.otherwise && simplifyValues(s.otherwise, contextual),
            };
        if (s.kind === 'try')
            return {
                ...s,
                body: simplifyValues(s.body, contextual),
                handler: simplifyValues(s.handler, contextual),
            };
        return s;
    });
    return fuseAdjacent(nested, {
        definition: (s) =>
            s.kind === 'local' &&
            (!s.type || (s.value.kind !== 'opaque' && (contextual || s.value.kind !== 'array')))
                ? { id: s.id, value: s.value }
                : undefined,
        reads: statementReads,
        substitute: (s, id, value) => {
            if (
                s.kind !== 'local' &&
                s.kind !== 'return' &&
                s.kind !== 'throw' &&
                s.kind !== 'expression' &&
                s.kind !== 'if'
            )
                return;
            const original = s.kind === 'if' ? s.condition : s.value;
            if (!original) return;
            const replaced = substitute(original, id, value);
            if (replaced)
                return s.kind === 'if' ? { ...s, condition: replaced } : { ...s, value: replaced };
        },
    });
}
