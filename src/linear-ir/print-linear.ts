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

/** What happens to one variable on the `Raised` path: dropped, or put into the raised form. */
type TryEntry = { tag: '-' | '--' | '+' | '='; var: Var };
/** A `match` on an outcome that prints as a `try`. */
type TryView = {
    value: Var;
    /** The `Ok` arm's pattern; its items are the payload. */
    okPattern: Pattern & { kind: 'construct' };
    /** The `Raised` arm's pattern, whose variables the entries name. */
    raisedPattern: Pattern & { kind: 'construct' };
    okBody: Block;
    entries: TryEntry[];
};

/**
 * The view of a `match` that prints as a `try`, if the block's result is one. The shape is
 * the error protocol's: `Ok(...) -> continuation` and `Raised(error, ...) ->` drops then a
 * re-raise. Everything else, including malformed IR, keeps the `match`.
 */
const tryView = (block: Block, uses: ReadonlyMap<string, number>): TryView | undefined => {
    const last = block.statements.at(-1);
    if (!last || !isBinding(last) || last.value.op !== 'match') return undefined;
    const bound = last.pattern.var;
    if (block.result.id !== bound.id || uses.get(bound.id) !== 1) return undefined;
    const { value, arms } = last.value;
    if (arms.length !== 2) return undefined;
    const okArm = arms[0]!,
        raisedArm = arms[1]!;
    if (okArm.pattern.kind !== 'construct' || okArm.pattern.name !== 'Ok') return undefined;
    if (raisedArm.pattern.kind !== 'construct' || raisedArm.pattern.name !== 'Raised')
        return undefined;
    const [errorPattern, ...payloadPatterns] = raisedArm.pattern.items;
    if (!errorPattern || errorPattern.kind !== 'bind') return undefined;
    if (payloadPatterns.some((p) => p.kind !== 'bind')) return undefined;
    const error = errorPattern.var;
    const payload = payloadPatterns as (Pattern & { kind: 'bind' })[];
    const patternIds = new Set([error.id, ...payload.map((p) => p.var.id)]);
    const raisedBody = raisedArm.body;
    const final = raisedBody.statements.at(-1);
    if (!final || final.op !== 'let' || final.pattern.kind !== 'bind') return undefined;
    if (raisedBody.result.id !== final.pattern.var.id) return undefined;
    if (final.value.op !== 'construct' || final.value.name !== 'Raised') return undefined;
    const [errorUse, ...out] = final.value.items;
    if (!errorUse || errorUse.id !== error.id) return undefined;
    // Only drops may come before the re-raise.
    const dropped: Var[] = [];
    for (const statement of raisedBody.statements.slice(0, -1)) {
        if (statement.op !== 'drop' || statement.value.must) return undefined;
        dropped.push(statement.value);
    }
    // The whole arm is the drops and the re-raise, each variable consumed once.
    const consumed = [error, ...out, ...dropped];
    if (new Set(consumed.map((v) => v.id)).size !== consumed.length) return undefined;
    if (payload.some((p) => !consumed.some((v) => v.id === p.var.id))) return undefined;
    const entries: TryEntry[] = [
        ...dropped.filter((v) => patternIds.has(v.id)).map((v): TryEntry => ({ tag: '-', var: v })),
        ...dropped
            .filter((v) => !patternIds.has(v.id))
            .map((v): TryEntry => ({ tag: '--', var: v })),
        ...out.map((v): TryEntry => ({ tag: patternIds.has(v.id) ? '=' : '+', var: v })),
    ];
    return {
        value,
        okPattern: okArm.pattern,
        raisedPattern: raisedArm.pattern,
        okBody: okArm.body,
        entries,
    };
};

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
    /** A variable a `try` annotation names as added: folding it would print a literal there. */
    private readonly pinned: ReadonlySet<string>;
    /** The matches that print as a `try`, by the match expression. */
    private readonly views = new WeakMap<Expr, TryView>();
    private readonly found: TryView[] = [];
    /** Bindings folded into their use, by the id of what they bind. */
    private readonly folded = new Map<string, Expr>();

    constructor(body: Block) {
        forEachUse(body, (v) => this.uses.set(v.id, (this.uses.get(v.id) ?? 0) + 1));
        this.dropped = new Set(droppedIds(body));
        this.collect(body);
        this.pinned = new Set(
            this.found.flatMap((view) =>
                view.entries.filter((e) => e.tag === '+').map((e) => e.var.id),
            ),
        );
    }

    /** Records the `try` view of every block, before anything is laid out or folded. */
    private collect(block: Block): void {
        const view = tryView(block, this.uses);
        if (view) {
            this.views.set((block.statements.at(-1) as Binding).value, view);
            this.found.push(view);
        }
        for (const statement of block.statements) {
            if (statement.op === 'drop') continue;
            if (statement.value.op === 'lambda') this.collect(statement.value.body);
            else if (statement.value.op === 'match')
                statement.value.arms.forEach((arm) => this.collect(arm.body));
        }
    }

    private viewOf(block: Block): TryView | undefined {
        const last = block.statements.at(-1);
        return last && isBinding(last) ? this.views.get(last.value) : undefined;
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
        const single = (id: string) =>
            this.uses.get(id) === 1 && !this.dropped.has(id) && !this.pinned.has(id);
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

    /** One statement's line. */
    private statementLine(statement: Statement): string {
        if (statement.op === 'drop') return `drop ${this.ref(statement.value)}`;
        // The value is printed first: its own bindings are numbered before the pattern's.
        const value = this.expr(statement.value);
        return `let ${this.pattern(statement.pattern)} = ${value}`;
    }

    /** A block's lines: its statements, then its result. */
    lines(block: Block): string[] {
        const folded = this.fold(block);
        const view = this.viewOf(block);
        if (view) return this.tryLines(block, view, folded);
        const lines: string[] = [];
        for (const statement of block.statements) {
            if (folded.has(statement)) continue;
            lines.push(this.statementLine(statement));
        }
        lines.push(this.ref(block.result));
        return lines;
    }

    /**
     * A block whose result is a `try` match. The statements before the match, then the
     * continuation, with what the failure path does in the braces.
     */
    private tryLines(block: Block, view: TryView, folded: Set<Statement>): string[] {
        const lines: string[] = [];
        const last = block.statements.at(-1);
        for (const statement of block.statements) {
            if (statement === last || folded.has(statement)) continue;
            lines.push(this.statementLine(statement));
        }
        // The payload is the `Ok` pattern without its wrapper, declared before the continuation.
        const items = view.okPattern.items;
        const payload =
            items.length === 0
                ? '()'
                : items.length === 1
                  ? this.pattern(items[0]!)
                  : `(${items.map((p) => this.pattern(p)).join(', ')})`;
        const body = this.lines(view.okBody);
        // The `Raised` variables keep the names the `match` print gave them, though only the
        // entries show them.
        for (const pattern of view.raisedPattern.items) this.pattern(pattern);
        const entries = view.entries.map((e) => `${e.tag}${this.ref(e.var)}`).join(', ');
        lines.push(`let ${payload} = try{${entries}} ${this.ref(view.value)}`);
        lines.push(...body);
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
