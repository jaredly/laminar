/**
 * The text form of the linear IR. It is for reading: there is no parser for it.
 *
 * It also has to print programs that fail verification, since those are the ones worth
 * reading. So a binding is only folded into its use when there is exactly one use, after it.
 */
import { displayChar, displayValue } from '../frontend/display.ts';
import {
    forEachUse,
    operands,
    type Block,
    type Expr,
    type LinearFunction,
    type LinearProgram,
    type LinearUnit,
    type Literal,
    type Pattern,
    type Statement,
    type Var,
} from './linear-ir.ts';

const INDENT = '    ';
const indent = (text: string): string =>
    text
        .split('\n')
        .map((line) => INDENT + line)
        .join('\n');

export function printLiteral(value: Literal): string {
    if (typeof value === 'string') return displayValue(value, true);
    if (typeof value === 'number')
        return Object.is(value, -0)
            ? '-0.0'
            : Number.isInteger(value) && !String(value).includes('e')
              ? `${value}.0`
              : String(value);
    if (typeof value !== 'object') return String(value);
    return value.kind === 'char'
        ? displayChar(String.fromCodePoint(value.code))
        : `${value.value}:${value.type}`;
}

/** Text between the quotes of an interpolated string. */
const stringText = (text: string): string => displayValue(text, true).slice(1, -1);

/** Expressions that only build a value, so printing one later reorders nothing. */
const builds = (expr: Expr): boolean => expr.op !== 'call' && expr.op !== 'match';

type Binding = Statement & { op: 'let'; pattern: Pattern & { kind: 'bind' } };
const isBinding = (s: Statement): s is Binding => s.op === 'let' && s.pattern.kind === 'bind';

const droppedIds = (block: Block): string[] =>
    block.statements.flatMap((s) => {
        if (s.op === 'drop') return [s.value.id];
        if (s.value.op === 'lambda') return droppedIds(s.value.body);
        return s.value.op === 'match' ? s.value.arms.flatMap((a) => droppedIds(a.body)) : [];
    });

/** Prints one top-level function or unit entry, which number their variables on their own. */
class Printer {
    /** The printed name of each variable that has one, by id. */
    readonly names = new Map<string, string>();
    private readonly taken = new Set<string>();
    private readonly counts = new Map<string, number>();
    private readonly uses = new Map<string, number>();
    /** What a `drop` names is never folded away. */
    private readonly dropped: ReadonlySet<string>;
    /** Bindings folded into their use, by the id of what they bind. */
    private readonly folded = new Map<string, Expr>();

    constructor(body: Block) {
        forEachUse(body, (v) => this.uses.set(v.id, (this.uses.get(v.id) ?? 0) + 1));
        this.dropped = new Set(droppedIds(body));
    }

    declare(v: Var): string {
        const mark = v.must ? '!' : '';
        // A variable bound twice, which is invalid, must read as one.
        const known = this.names.get(v.id);
        if (known !== undefined) return mark + known;
        const hint = v.hint.replace(/[^a-zA-Z0-9_']/g, '_') || 't';
        // `x1` numbered 0 would read as `x` numbered 10.
        const stem = /[0-9]$/.test(hint) ? `${hint}_` : hint;
        let count = this.counts.get(stem) ?? 0;
        while (this.taken.has(`${stem}${count}`)) count++;
        const name = `${stem}${count}`;
        this.counts.set(stem, count + 1);
        this.taken.add(name);
        this.names.set(v.id, name);
        return mark + name;
    }

    private ref(v: Var): string {
        const expr = this.folded.get(v.id);
        return expr ? this.expr(expr) : (this.names.get(v.id) ?? `?${v.hint}.${v.id}`);
    }

    private list(items: Var[]): string {
        return items.map((v) => this.ref(v)).join(', ');
    }

    /**
     * Chooses what to fold in a block: an unnamed constant or global used once, and the
     * values that make up the block's result.
     */
    private fold(block: Block): Set<Statement> {
        const folded = new Set<Statement>();
        const here = new Map<string, { statement: Binding; at: number }>();
        block.statements.forEach((statement, at) => {
            if (isBinding(statement)) here.set(statement.pattern.var.id, { statement, at });
        });
        const take = (statement: Binding) => {
            folded.add(statement);
            this.folded.set(statement.pattern.var.id, statement.value);
        };
        const single = (id: string) => this.uses.get(id) === 1 && !this.dropped.has(id);
        /** Whether the one use of `id` is somewhere after statement `at`. */
        const usedAfter = (id: string, at: number): boolean => {
            let found = false;
            const rest = block.statements.slice(at + 1);
            forEachUse({ statements: rest, result: block.result }, (v) => {
                if (v.id === id) found = true;
            });
            return found;
        };
        // A call whose outcome is matched at once is written as what is matched.
        for (const [id, { statement, at }] of here) {
            const next = block.statements[at + 1];
            if (
                statement.value.op === 'call' &&
                statement.pattern.var.hint === 't' &&
                next?.op === 'let' &&
                next.value.op === 'match' &&
                next.value.value.id === id &&
                single(id)
            )
                take(statement);
        }
        for (const [id, { statement, at }] of here) {
            const op = statement.value.op;
            // A `must` variable stays, so that its mark can be seen.
            // So does one named after something in the source.
            const plain =
                (op === 'constant' || op === 'global') &&
                !statement.pattern.var.must &&
                statement.pattern.var.hint === 't';
            if (plain && single(id) && usedAfter(id, at)) take(statement);
        }
        /** `v` is named by the result, or by something folded into it that is bound at `user`. */
        const result = (v: Var, user: number) => {
            const found = here.get(v.id);
            if (!found || found.at >= user || !single(v.id)) return;
            const { statement, at } = found;
            const last = user === block.statements.length && at === user - 1;
            // Only the last statement can be a call or a `match` and not move past another.
            // A call is only folded if the source did not name what it gives.
            const named = statement.value.op === 'call' && statement.pattern.var.hint !== 't';
            if (!builds(statement.value) && (!last || named)) return;
            // Printing it later must not make an earlier use of a later binding look right.
            let early = false;
            const none = { id: '', hint: '' };
            forEachUse({ statements: [statement], result: none }, (used) => {
                if ((here.get(used.id)?.at ?? -1) >= at) early = true;
            });
            if (early) return;
            take(statement);
            const value = statement.value;
            if (value.op === 'tuple' || value.op === 'construct')
                value.items.forEach((item) => result(item, at));
            else if (value.op === 'use') result(value.value, at);
            else if (value.op === 'record') operands(value).forEach((v) => result(v, at));
            // Nothing is folded into a string: a literal inside one is hard to read.
        };
        result(block.result, block.statements.length);
        return folded;
    }

    /** A block's lines: its statements, then its result. */
    lines(block: Block): string[] {
        const folded = this.fold(block);
        const lines: string[] = [];
        for (const statement of block.statements) {
            if (folded.has(statement)) continue;
            if (statement.op === 'drop') lines.push(`drop ${this.ref(statement.value)}`);
            else {
                // The value is printed first: its own bindings are numbered before the pattern's.
                const value = this.expr(statement.value);
                lines.push(`let ${this.pattern(statement.pattern)} = ${value}`);
            }
        }
        lines.push(this.ref(block.result));
        return lines;
    }

    /** A lambda or arm body: bare when it is only its result, and in braces otherwise. */
    private body(block: Block): string {
        const lines = this.lines(block);
        return lines.length === 1 ? lines[0]! : `{\n${indent(lines.join('\n'))}\n}`;
    }

    private pattern(pattern: Pattern): string {
        const all = (items: Pattern[]) => items.map((p) => this.pattern(p)).join(', ');
        switch (pattern.kind) {
            case 'bind':
                return this.declare(pattern.var);
            case 'literal':
                return printLiteral(pattern.value);
            case 'tuple':
                return pattern.items.length === 1
                    ? `(${all(pattern.items)},)`
                    : `(${all(pattern.items)})`;
            case 'construct':
                return pattern.items.length
                    ? `${pattern.name}(${all(pattern.items)})`
                    : pattern.name;
            case 'record': {
                const parts = pattern.fields.map((f) => `${f.name}: ${this.pattern(f.pattern)}`);
                if (pattern.rest) parts.push(`..${this.pattern(pattern.rest)}`);
                return `{${parts.join(', ')}}`;
            }
        }
    }

    private expr(expr: Expr): string {
        switch (expr.op) {
            case 'constant':
                return printLiteral(expr.value);
            case 'use':
                return this.ref(expr.value);
            case 'string':
                return `"${stringText(expr.head)}${expr.parts
                    .map((p) => `\${${this.ref(p.value)}}${stringText(p.tail)}`)
                    .join('')}"`;
            case 'tuple':
                return expr.items.length === 1
                    ? `(${this.list(expr.items)},)`
                    : `(${this.list(expr.items)})`;
            case 'record': {
                const parts = expr.fields.map((f) => `${f.name}: ${this.ref(f.value)}`);
                if (expr.rest) parts.push(`..${this.ref(expr.rest)}`);
                return `{${parts.join(', ')}}`;
            }
            case 'construct':
                return expr.items.length ? `${expr.name}(${this.list(expr.items)})` : expr.name;
            case 'global':
                return `@${expr.name}`;
            case 'lambda': {
                const params = expr.params.map((p) => this.declare(p));
                const head = params.length === 1 ? params[0]! : `(${params.join(', ')})`;
                return `\\${head} -> ${this.body(expr.body)}`;
            }
            case 'call':
                return `${this.ref(expr.callee)}(${this.list(expr.args)})`;
            case 'match': {
                const value = this.ref(expr.value);
                const arms = expr.arms.map((arm) => {
                    const pattern = this.pattern(arm.pattern);
                    return `${pattern} -> ${this.body(arm.body)}`;
                });
                return arms.length
                    ? `match ${value} {\n${indent(arms.join('\n'))}\n}`
                    : `match ${value} {}`;
            }
        }
    }
}

function scope(params: Var[], body: Block) {
    const printer = new Printer(body);
    const declared = params.map((p) => printer.declare(p));
    const text = indent(printer.lines(body).join('\n'));
    return { printer, declared, text };
}

export function printLinearFunction(fn: LinearFunction): string {
    const { declared, text } = scope(fn.params, fn.body);
    return `fn @${fn.name}(${declared.join(', ')}) =\n${text}`;
}

export function printLinearUnit(unit: LinearUnit): string {
    const head = unit.name === undefined ? 'entry' : `entry @${unit.name}`;
    return `${head} =\n${scope([], unit.entry).text}`;
}

export function printLinearProgram(program: LinearProgram): string {
    return [
        ...program.functions.map(printLinearFunction),
        ...program.units.map(printLinearUnit),
    ].join('\n\n');
}

/**
 * The names a function or unit prints its variables under, by id, so that a message can
 * point into the printed text. A binding folded into its use has none.
 */
export function linearNames(params: Var[], body: Block): ReadonlyMap<string, string> {
    return scope(params, body).printer.names;
}
