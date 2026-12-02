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
    | { kind: 'call'; callee: Expression; args: Expression[]; types?: string[] }
    | {
          kind: 'binary';
          operator: '+' | '-' | '*' | '/' | '%' | '===' | '!==';
          left: Expression;
          right: Expression;
      }
    | { kind: 'unary'; operator: '-' | '!'; value: Expression }
    | { kind: 'assign'; target: Expression; value: Expression }
    | { kind: 'arrow'; parameters: Parameter[]; body: Expression | Statement[]; returns?: string };
export type Parameter = { name: string; type?: string };
export type Statement =
    | { kind: 'opaque'; source: string }
    | { kind: 'local'; id: string; spelling: string; type?: string; value: Expression }
    | { kind: 'variable'; name: string; mutable?: boolean; type?: string; value: Expression }
    | { kind: 'expression'; value: Expression }
    | { kind: 'return'; value?: Expression }
    | { kind: 'throw'; value: Expression }
    | {
          kind: 'switch';
          value: Expression;
          cases: { value?: Expression; body: Statement[]; terminal?: boolean }[];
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
        case 'call':
            return `${printExpression(e.callee, depth, 19)}${e.types?.length ? `<${e.types.join(', ')}>` : ''}(${e.args.map((v) => printExpression(v, depth)).join(', ')})`;
        case 'unary':
            return `${e.operator}${printExpression(e.value, depth, 17)}`;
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
        case 'variable':
            text = `${s.mutable ? 'let' : 'const'} ${identifier(s.name)}${annotation(s.type)} = ${printExpression(s.value, depth)};`;
            break;
        case 'expression':
            text = `${s.value.kind === 'opaque' || s.value.kind === 'object' ? `(${printExpression(s.value, depth)})` : printExpression(s.value, depth)};`;
            break;
        case 'throw':
            text = `throw ${printExpression(s.value, depth)};`;
            break;
        case 'switch':
            text = `switch (${printExpression(s.value, depth)}) {\n${s.cases.map((c) => `${'    '.repeat(depth + 1)}${c.value ? `case ${printExpression(c.value, depth)}:` : 'default:'} ${block(c.terminal ? c.body : [...c.body, { kind: 'opaque', source: 'break;' }], depth + 1)}\n`).join('')}${indent}}`;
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

/** Stable local identities, rather than display spellings, control forwarding. An
 * opaque expression is forwarded only at its original evaluation point: the last
 * declaration immediately followed by its return. No trap, cleanup or read moves. */
export function completeReturn(
    body: Statement[],
    value: Expression,
    contextual = true,
): Statement[] {
    const last = body.at(-1);
    if (
        last?.kind === 'local' &&
        value.kind === 'reference' &&
        last.id === value.id &&
        (!last.type ||
            (last.value.kind !== 'opaque' && (contextual || last.value.kind !== 'array')))
    ) {
        return [...body.slice(0, -1), { kind: 'return', value: last.value }];
    }
    return [...body, { kind: 'return', value }];
}
export function printStatements(body: Statement[]): string {
    return body.map((s) => statement(s, 0)).join('');
}

/** Fuse only adjacent, single-use expressions whose evaluation order is explicit.
 * Unknown/native fragments are barriers, including their unknown reads and traps. */
export function simplifyValues(body: Statement[], contextual = true): Statement[] {
    const result = [...body];
    const children = (e: Expression): Expression[] =>
        e.kind === 'array' ? e.items : e.kind === 'call' ? [e.callee, ...e.args] : [];
    const reads = (e: Expression, id: string): number =>
        e.kind === 'reference'
            ? Number(e.id === id)
            : children(e).reduce((n, c) => n + reads(c, id), 0);
    const hasOpaque = (e: Expression): boolean =>
        e.kind === 'array' || e.kind === 'call'
            ? children(e).some(hasOpaque)
            : !['reference', 'literal', 'verbatim-literal'].includes(e.kind);
    const stable = (e: Expression): boolean =>
        e.kind === 'reference' || e.kind === 'literal' || e.kind === 'verbatim-literal';
    const substitute = (e: Expression, id: string, value: Expression): Expression | undefined => {
        if (e.kind === 'reference' && e.id === id) return value;
        const parts = children(e);
        let prefixStable = true;
        for (let k = 0; k < parts.length; k++) {
            if (reads(parts[k]!, id)) {
                if (!prefixStable) return;
                const replaced = substitute(parts[k]!, id, value);
                if (!replaced) return;
                const copy = parts.slice();
                copy[k] = replaced;
                return e.kind === 'array'
                    ? { ...e, items: copy }
                    : e.kind === 'call'
                      ? { ...e, callee: copy[0]!, args: copy.slice(1) }
                      : undefined;
            }
            prefixStable &&= stable(parts[k]!);
        }
    };
    for (let k = result.length - 2; k >= 0; k--) {
        const current = result[k]!,
            next = result[k + 1]!;
        if (current.kind !== 'local' || !['local', 'return'].includes(next.kind)) continue;
        if (
            current.type &&
            (current.value.kind === 'opaque' || (!contextual && current.value.kind === 'array'))
        )
            continue;
        // The trailing tree is the entire remaining observation region. Opaque
        // statements and nested scopes prevent proving that a read is unique.
        if (result.slice(k + 1).some((s) => s.kind !== 'local' && s.kind !== 'return')) continue;
        const expressionOf = (s: Statement) =>
            s.kind === 'local' || s.kind === 'return' ? s.value : undefined;
        const trailing = result.slice(k + 1).map(expressionOf);
        if (trailing.some((e) => !e || hasOpaque(e))) continue;
        if (trailing.reduce((n, e) => n + reads(e!, current.id), 0) !== 1) continue;
        const value = expressionOf(next);
        if (!value || reads(value, current.id) !== 1) continue;
        const replaced = substitute(value, current.id, current.value);
        if (!replaced) continue;
        result[k + 1] = { ...next, value: replaced } as Statement;
        result.splice(k, 1);
    }
    return result;
}
