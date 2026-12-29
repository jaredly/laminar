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

/**
 * Where a block's result goes: out of the function, or into a variable. `made` is what the result
 * was just built as, for a finish that only takes it apart, and then `result` is not written.
 */
type Finish = {
    (result: string): string[];
    apart?: (made: Expr & { op: 'tuple' | 'construct' }) => string[];
};
const returns: Finish = (result) => [`return ${result};`];

/** Emits one top-level function or unit entry, which name their variables on their own. */
class Scope {
    private readonly names = new Map<string, string>();
    private readonly counts = new Map<string, number>();
    private readonly taken = new Set<string>();
    private labels = 0;
    /** The text of the variables that are known to hold `true` or `false`. */
    private readonly answers = new Map<string, string>();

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
        const built =
            finish.apart &&
            last?.op === 'let' &&
            (last.value.op === 'tuple' || last.value.op === 'construct') &&
            last.pattern.kind === 'bind' &&
            last.pattern.var.id === block.result.id
                ? last.value
                : undefined;
        const statements = tail || built ? block.statements.slice(0, -1) : block.statements;
        const lines = statements.flatMap((s) => this.statement(s));
        if (built) return [...lines, ...finish.apart!(built)];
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

    /**
     * A `loop` as a `for (;;)`. What passes hand on is in variables of the loop, and each pass has
     * constants of its own for what it was given, since a function that it makes may keep those.
     */
    private loop(pattern: Pattern, loop: Expr & { op: 'loop' }): string[] {
        const { each, throws } = loop;
        const state = loop.params.map(() => this.temporary());
        const given = loop.initial.map((v) => this.ref(v));
        const items = each && this.temporary(),
            at = each && this.temporary();
        const target = pattern.kind === 'bind' ? this.declare(pattern.var) : this.temporary();
        const list = each && !each.reads ? [items!] : [];
        const gives = [...list, ...state];
        const several = (values: string[]): string =>
            values.length === 1 ? values[0]! : values.length ? `[${values.join(', ')}]` : 'null';
        const ok = throws ? `$.construct("Ok", [${gives.join(', ')}])` : several(gives);
        /** What a pass gives, as text for each part. */
        const next = (again: string, parts: string[]): string[] => {
            // The element goes back into its list, which nothing else holds.
            const element = list.length ? [`${items}[${at}] = ${parts[0]};`] : [];
            const values = parts.slice(list.length);
            // What they are set to is constant, so one at a time will do.
            const assign = state.flatMap((name, n) =>
                values[n] === this.ref(loop.params[n]!) ? [] : [`${name} = ${values[n]};`],
            );
            const stop = [`${target} = ${ok};`, 'break;'];
            if (again === 'false') return [...element, ...assign, ...stop];
            return [
                ...element,
                ...assign,
                ...(again === 'true' ? [] : [`if (!${again}) {`, ...indent(stop), '}']),
                ...(each ? [`${at}++;`] : []),
                'continue;',
            ];
        };
        const raise = (parts: string[]): string[] => {
            const [error, ...rest] = parts;
            const element = list.length ? [`${items}[${at}] = ${rest[0]};`] : [];
            const left = [error, ...list, ...rest.slice(list.length)].join(', ');
            return [...element, `${target} = $.construct("Raised", [${left}]);`, 'break;'];
        };
        const count = 1 + gives.length;
        const finish: Finish = (result) => {
            const part = (from: string, n: number) =>
                Array.from({ length: n }, (_, k) => `${from}[${k}]`);
            if (!throws) {
                if (count === 1) return next(result, []);
                const [again, ...rest] = part(result, count);
                return next(again!, rest);
            }
            const [again, ...rest] = part(`${result}.items`, count);
            const error = [`${result}.items[0]`, ...list.map(() => `${result}.items[1]`)];
            return [
                `if (${result}.name === "Raised") {`,
                ...indent(raise([...error, `...${result}.items.slice(${1 + list.length})`])),
                '}',
                ...next(again!, rest),
            ];
        };
        finish.apart = (made) => {
            const parts = made.items.map((v) => this.ref(v));
            if (made.op === 'construct' && made.outcome === 'raised') return raise(parts);
            const [again, ...rest] = parts;
            return next(this.answers.get(made.items[0]!.id) ?? again!, rest);
        };
        const bound = [
            ...(each ? [`const ${this.declare(each.element)} = ${items}[${at}];`] : []),
            ...loop.params.map((param, n) => `const ${this.declare(param)} = ${state[n]};`),
        ];
        const body = this.block(loop.body, finish);
        return [
            `let ${target};`,
            ...(each ? [`const ${items} = ${this.ref(each.list)};`, `let ${at} = 0;`] : []),
            ...state.map((name, n) => `let ${name} = ${given[n]};`),
            'for (;;) {',
            ...indent([
                ...(each ? [`if (${at} === ${items}.length) { ${target} = ${ok}; break; }`] : []),
                ...bound,
                ...body,
            ]),
            '}',
            ...(pattern.kind === 'bind' ? [] : this.destructure(pattern, target)),
        ];
    }

    private statement(statement: Statement): string[] {
        if (statement.op === 'drop') return [];
        const { pattern, value } = statement;
        if (value.op === 'loop') return this.loop(pattern, value);
        if (value.op === 'constant' && typeof value.value === 'boolean' && pattern.kind === 'bind')
            this.answers.set(pattern.var.id, String(value.value));
        // Both are the value itself, so there is no pair to make.
        if (value.op === 'view' && pattern.kind === 'tuple')
            return pattern.items.flatMap((item) => this.destructure(item, this.ref(value.value)));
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
            case 'view':
                return `[${this.ref(expr.value)}, ${this.ref(expr.value)}]`;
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
