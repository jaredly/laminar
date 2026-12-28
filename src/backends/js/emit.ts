/**
 * Linear IR to JavaScript, dull enough to trust by eye: `let` is `const`, a lambda is an arrow
 * function, a tuple is an array, and `match` is a chain of `if`s ending in a trap. `drop`
 * emits nothing. The program must be verified.
 */
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { report } from '@/src/runtime-values.ts';
import type {
    Block,
    Expr,
    LinearProgram,
    Literal,
    Pattern,
    Statement,
    Var,
} from '@/src/linear-ir/linear-ir.ts';
import { createRuntime, type JsHost } from './runtime.ts';

const INDENT = '    ';
const indent = (lines: string[]): string[] => lines.map((line) => INDENT + line);

function literal(value: Literal): string {
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
    if (typeof value !== 'object') return JSON.stringify(value);
    return value.kind === 'char'
        ? `{ kind: "char", code: ${value.code} }`
        : `{ kind: "word", type: "${value.type}", value: ${value.value}n }`;
}

/** An identifier part. A source name has no `$`, so what it stands for cannot collide. */
const identifier = (name: string): string =>
    name.replace(/[^a-zA-Z0-9_]/g, (c) => `$${c.codePointAt(0)!.toString(16)}`);
/** The name of a top-level function or unit value. */
const globalName = (name: string): string => `$g_${identifier(name)}`;

/** Where a block's result goes: out of the function, or into a variable. */
type Finish = (result: string) => string[];
const returns: Finish = (result) => [`return ${result};`];

/** Emits one top-level function or unit entry, which name their variables on their own. */
class Scope {
    private readonly names = new Map<string, string>();
    private readonly counts = new Map<string, number>();
    private readonly taken = new Set<string>();
    private labels = 0;

    /** `globals` is what the program defines; any other global is a native. */
    constructor(private readonly globals: ReadonlySet<string>) {}

    declare(v: Var): string {
        const hint = identifier(v.hint) || 't';
        const stem = /^[0-9]/.test(hint) ? `_${hint}` : /[0-9]$/.test(hint) ? `${hint}_` : hint;
        let count = this.counts.get(stem) ?? 0;
        while (this.taken.has(`${stem}${count}`)) count++;
        const name = `${stem}${count}`;
        this.counts.set(stem, count + 1);
        this.taken.add(name);
        this.names.set(v.id, name);
        return name;
    }

    private ref(v: Var): string {
        return this.names.get(v.id)!;
    }

    private list(items: Var[]): string {
        return items.map((v) => this.ref(v)).join(', ');
    }

    /** A name for a value that only a pattern or a `match` needs. */
    private temporary(): string {
        return `$${this.labels++}`;
    }

    /** What must hold for `pattern` to match the value at `at`, and what it then binds. */
    private pattern(pattern: Pattern, at: string, tests: string[], bindings: string[]): void {
        const items = (patterns: Pattern[], path: (n: number) => string) =>
            patterns.forEach((p, n) => this.pattern(p, path(n), tests, bindings));
        switch (pattern.kind) {
            case 'bind':
                bindings.push(`const ${this.declare(pattern.var)} = ${at};`);
                return;
            case 'literal':
                tests.push(
                    typeof pattern.value === 'object'
                        ? `$.equal(${at}, ${literal(pattern.value)})`
                        : `${at} === ${literal(pattern.value)}`,
                );
                return;
            case 'tuple':
                if (!pattern.items.length) tests.push(`${at} === null`);
                else tests.push(`Array.isArray(${at}) && ${at}.length === ${pattern.items.length}`);
                items(pattern.items, (n) => `${at}[${n}]`);
                return;
            case 'construct':
                if (pattern.name === 'nil') tests.push(`$.isNil(${at})`);
                else if (pattern.name === 'cons') {
                    tests.push(`$.isCons(${at})`);
                    items(pattern.items, (n) => (n === 0 ? `${at}[0]` : `${at}.slice(1)`));
                } else {
                    tests.push(
                        `$.isVariant(${at}, ${JSON.stringify(pattern.name)}, ${pattern.items.length})`,
                    );
                    items(pattern.items, (n) => `${at}.items[${n}]`);
                }
                return;
            case 'record': {
                const names = JSON.stringify(pattern.fields.map((f) => f.name));
                tests.push(`$.${pattern.rest ? 'hasFields' : 'isRecord'}(${at}, ${names})`);
                for (const f of pattern.fields)
                    this.pattern(
                        f.pattern,
                        `$.field(${at}, ${JSON.stringify(f.name)})`,
                        tests,
                        bindings,
                    );
                if (pattern.rest)
                    this.pattern(pattern.rest, `$.without(${at}, ${names})`, tests, bindings);
                return;
            }
        }
    }

    /** The lines that bind `pattern` to the value named `at`, trapping if it does not match. */
    private destructure(pattern: Pattern, at: string): string[] {
        const tests: string[] = [],
            bindings: string[] = [];
        this.pattern(pattern, at, tests, bindings);
        return [
            ...(tests.length
                ? [`if (!(${tests.join(' && ')})) $.trap("A pattern did not match");`]
                : []),
            ...bindings,
        ];
    }

    block(block: Block, finish: Finish): string[] {
        const last = block.statements.at(-1);
        // A `match` that gives the block's result can finish the block from inside its arms.
        const tail =
            last?.op === 'let' &&
            last.value.op === 'match' &&
            last.pattern.kind === 'bind' &&
            last.pattern.var.id === block.result.id
                ? last.value
                : undefined;
        const statements = tail ? block.statements.slice(0, -1) : block.statements;
        const lines = statements.flatMap((s) => this.statement(s));
        if (!tail) return [...lines, ...finish(this.ref(block.result))];
        // Past the last arm of a `match` that does not return, there must be no way on.
        return [...lines, ...this.arms(tail, finish)];
    }

    private arms(match: Expr & { op: 'match' }, finish: Finish): string[] {
        const scrutinee = this.ref(match.value);
        return [
            ...match.arms.flatMap((arm) => {
                const tests: string[] = [],
                    bindings: string[] = [];
                this.pattern(arm.pattern, scrutinee, tests, bindings);
                const body = indent([...bindings, ...this.block(arm.body, finish)]);
                return [`if (${tests.join(' && ') || 'true'}) {`, ...body, '}'];
            }),
            'return $.trap("No arm of a match matched");',
        ];
    }

    private statement(statement: Statement): string[] {
        if (statement.op === 'drop') return [];
        const { pattern, value } = statement;
        if (value.op === 'loop') {
            const target = pattern.kind === 'bind' ? this.declare(pattern.var) : this.temporary();
            const initial = this.list(value.initial);
            const params = value.params.map((p) => this.declare(p));
            const step = this.temporary();
            const body = this.block(value.body, (result) => [
                `const ${step} = ${result};`,
                ...(value.throws ? [
                    `if (${step}.tag === "Raised") { ${target} = ${step}; break; }`,
                    `if (!${step}.items[0]) { ${target} = $.construct("Ok", ${step}.items.slice(1)); break; }`,
                    ...(params.length ? [`[${params.join(', ')}] = ${step}.items.slice(1);`] : []),
                ] : [
                    `if (!${step}[0]) { ${target} = ${params.length ? step + '.slice(1)' : 'null'}; break; }`,
                    ...(params.length ? [`[${params.join(', ')}] = ${step}.slice(1);`] : []),
                ]),
                'continue;',
            ]);
            return [
                `let ${target};`,
                '{',
                ...indent([
                    ...(params.length ? [`let [${params.join(', ')}] = [${initial}];`] : []),
                    'for (;;) {',
                    ...indent(body),
                    '}',
                ]),
                '}',
                ...(pattern.kind === 'bind' ? [] : this.destructure(pattern, target)),
            ];
        }
        if (value.op === 'match') {
            // The value goes where the pattern binds it, or somewhere the pattern can read.
            const target = pattern.kind === 'bind' ? this.declare(pattern.var) : this.temporary();
            const label = `match${this.labels++}`;
            const scrutinee = this.ref(value.value);
            const arms = value.arms.flatMap((arm) => {
                const tests: string[] = [],
                    bindings: string[] = [];
                this.pattern(arm.pattern, scrutinee, tests, bindings);
                const body = this.block(arm.body, (result) => [
                    `${target} = ${result};`,
                    `break ${label};`,
                ]);
                return [
                    `if (${tests.join(' && ') || 'true'}) {`,
                    ...indent([...bindings, ...body]),
                    '}',
                ];
            });
            return [
                `let ${target};`,
                `${label}: {`,
                ...indent([...arms, '$.trap("No arm of a match matched");']),
                '}',
                ...(pattern.kind === 'bind' ? [] : this.destructure(pattern, target)),
            ];
        }
        const text = this.expr(value);
        if (pattern.kind === 'bind') return [`const ${this.declare(pattern.var)} = ${text};`];
        if (value.op === 'use') return this.destructure(pattern, text);
        const whole = this.temporary();
        return [`const ${whole} = ${text};`, ...this.destructure(pattern, whole)];
    }

    private expr(expr: Exclude<Expr, { op: 'match' | 'loop' }>): string {
        switch (expr.op) {
            case 'constant':
                return literal(expr.value);
            case 'trap':
                return `$.fatal(${JSON.stringify(expr.diagnostic)})`;
            case 'use':
                return this.ref(expr.value);
            case 'tuple':
                return expr.items.length ? `[${this.list(expr.items)}]` : 'null';
            case 'construct':
                return `$.construct(${JSON.stringify(expr.name)}, [${this.list(expr.items)}], ${JSON.stringify(expr.reporting)})`;
            case 'global':
                return this.globals.has(expr.name)
                    ? globalName(expr.name)
                    : `$.natives[${JSON.stringify(expr.name)}]`;
            case 'lambda': {
                const params = expr.params.map((p) => this.declare(p)).join(', ');
                const body = indent(this.block(expr.body, returns)).join('\n');
                return `(${params}) => {\n${body}\n}`;
            }
            case 'call':
                return `${this.ref(expr.callee)}(${this.list(expr.args)})`;
            case 'string':
                return [
                    JSON.stringify(expr.head),
                    ...expr.parts.flatMap((p) => [
                        `$.show(${this.ref(p.value)})`,
                        JSON.stringify(p.tail),
                    ]),
                ].join(' + ');
            case 'record': {
                const names = JSON.stringify(expr.fields.map((f) => f.name));
                const values = this.list(expr.fields.map((f) => f.value));
                const rest = expr.rest ? `, ${this.ref(expr.rest)}` : '';
                return `$.record(${names}, [${values}]${rest})`;
            }
        }
    }
}

function define(head: string, globals: ReadonlySet<string>, params: Var[], body: Block): string[] {
    const scope = new Scope(globals);
    const names = params.map((p) => scope.declare(p)).join(', ');
    return [`function ${head}(${names}) {`, ...indent(scope.block(body, returns)), '}'];
}

/**
 * The statements of a function of the runtime, `$`, that defines the program's functions,
 * runs its units in order and returns the last entry's result.
 */
export function emitJsBody(program: LinearProgram): string {
    const globals = new Set([
        ...program.functions.map((f) => f.name),
        ...program.units.flatMap((u) => (u.name === undefined ? [] : [u.name])),
    ]);
    const lines = program.functions.flatMap((f) =>
        define(globalName(f.name), globals, f.params, f.body),
    );
    let result = 'null',
        entries = 0;
    for (const unit of program.units) {
        const head = `$entry${entries++}`;
        lines.push(...define(head, globals, [], unit.entry));
        if (unit.name !== undefined) lines.push(`const ${globalName(unit.name)} = ${head}();`);
        else {
            // An earlier entry runs for its effects.
            if (result !== 'null') lines.push(`${result};`);
            result = `${head}()`;
        }
    }
    lines.push(`return ${result};`);
    return lines.join('\n');
}

/** A module whose default export runs the program, given the runtime. */
export function emitJs(program: LinearProgram): string {
    return [
        '// Emitted from the linear IR. `$` is made by createRuntime in src/backends/js/runtime.ts.',
        'export default function program($) {',
        ...indent(emitJsBody(program).split('\n')),
        '}',
        '',
    ].join('\n');
}

/** Emits and runs a verified program, giving its result as the reference evaluator reports it. */
export function runJs(program: LinearProgram, host: JsHost = {}): unknown {
    if (!program.units.some((u) => u.name === undefined))
        throw new BackendDiagnostic('missing-entry', 'No top-level expression to run');
    const run = new Function('$', emitJsBody(program));
    return report(run(createRuntime(host)));
}
