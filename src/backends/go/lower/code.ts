import { derefText, memberText, type Expr } from '@/src/backend/imperative/code.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import { reportingName } from '@/src/reporting.ts';
import { isWordStorage } from '@/src/scalars.ts';
import type { GoLocals } from '../locals.ts';
import { identifier } from '../syntax.ts';
import { goScalars } from '../types.ts';
import type { Layouts } from './layouts.ts';
import type { Names } from './names.ts';

/** Text for a declaration, a signature or a name, which never needs structure. */
export const goText = (strings: TemplateStringsArray, ...parts: unknown[]): string =>
    strings.reduce((s, piece, i) => s + (i ? String(parts[i - 1]) : '') + piece, '');

/**
 * Builds expressions. Function bodies assemble them as trees for the shared passes, through the
 * locals of the function being lowered. Other code is text.
 */
export class Code {
    /** The locals of the function being lowered, if one is. */
    activeLocals: GoLocals | undefined;

    constructor(
        private readonly names: Names,
        private readonly layouts: Layouts,
    ) {}

    readonly go = (strings: TemplateStringsArray, ...parts: unknown[]): Expr =>
        this.activeLocals
            ? this.activeLocals.template(strings, ...parts)
            : goText(strings, ...parts);
    readonly joinCode = (parts: readonly unknown[], separator: string): Expr =>
        this.activeLocals ? this.activeLocals.join(parts, separator) : parts.join(separator);
    private readonly field = (name: string): string => identifier(this.names.field(name));
    /** Member names are syntax, even when a source local has the same spelling. */
    readonly member = (name: string): Expr =>
        this.activeLocals ? this.activeLocals.literal(this.field(name)) : this.field(name);
    /** The member of a union that holds what case `n` does. */
    readonly caseMember = (id: string, n: number): Expr =>
        this.member(this.names.caseMember(id, n));
    /** A value of the union `id` that is its case `n`, with `contents`, in a box if it needs one. */
    readonly tagged = (id: string, n: number, contents: Expr): Expr =>
        this
            .go`${this.names.type(id)}{${this.member('tag')}: ${this.names.tagValue(id, n)}, ${this.caseMember(id, n)}: ${contents}}`;
    /** A constructor's tag, as text of a string. A nested wrapper's has dots, as in `G.R`. */
    readonly tagText = (name: string): Expr => {
        const text = reportingName(name);
        return this.activeLocals ? this.activeLocals.literal(text) : text;
    };
    /** `base.name` and `*operand`, parenthesizing only where binding requires it. */
    readonly dot = (base: Expr, name: string): Expr =>
        this.activeLocals
            ? this.activeLocals.access(base, '.', this.member(name))
            : memberText(base, '.', this.field(name));
    readonly star = (operand: Expr): Expr =>
        this.activeLocals ? this.activeLocals.deref(operand) : derefText(operand);
    readonly zero = (id: string): Expr => {
        if (boxedUnion(id) !== undefined) return 'nil';
        const l = this.layouts.layout(id);
        if (l.kind === 'i64') return 'int64(0)';
        if (isWordStorage(l.kind)) return `${goScalars[l.kind]}(0)`;
        if (l.kind === 'char') return 'rune(0)';
        if (l.kind === 'f64') return '0.0';
        if (l.kind === 'bool') return 'false';
        if (l.kind === 'string') return '""';
        return this.go`${this.names.type(id)}{}`;
    };
    /**
     * Payload of variant `n`, read through its box when the variant is boxed. A boxed payload has
     * exactly one owner: `dup` copies it (`duplicate`) and a move leaves its source dead, so the
     * owner may write it in place.
     */
    readonly payload = (expr: Expr, id: string, n: number): Expr =>
        this.layouts.variant(id, n).boxed
            ? this.star(this.dot(expr, this.names.caseMember(id, n)))
            : this.dot(expr, this.names.caseMember(id, n));
    /** The values a function with this ABI returns when it does not throw. */
    readonly returning = (abi: { error?: string }, value: Expr): Expr =>
        abi.error ? this.go`${value}, ${this.zero(abi.error)}, false` : value;
    /** A call of a code's function, which is given the environment and the task if it takes them. */
    readonly callCode = (
        id: string,
        environment: () => Expr,
        task: () => Expr,
        args: readonly Expr[],
    ): Expr => {
        const { abi, code, takesTask, usesEnvironment } = this.layouts;
        const given = [
            ...(usesEnvironment(id) ? [environment()] : []),
            ...(takesTask(abi(code(id).abi)) ? [task()] : []),
            ...args,
        ];
        return this.go`${this.names.use(this.names.codes.get(id)!)}(${this.joinCode(given, ', ')})`;
    };
}
