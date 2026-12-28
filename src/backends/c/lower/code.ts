import { derefText, memberText, type Expr } from '@/src/backend/imperative/code.ts';
import type { Locals } from '@/src/backend/imperative/locals.ts';
import { reportingName } from '@/src/reporting.ts';
import { identifier } from '../syntax.ts';
import type { Layouts } from './layouts.ts';
import type { Names } from './names.ts';

/** Text for a declaration, a signature or a name, which never needs structure. */
export const cText = (strings: TemplateStringsArray, ...parts: unknown[]): string =>
    strings.reduce((s, piece, i) => s + (i ? String(parts[i - 1]) : '') + piece, '');

/**
 * Builds expressions. Function bodies assemble them as trees for the shared passes, through the
 * locals of the function being lowered. Other code is text.
 */
export class Code {
    /** The locals of the function being lowered, if one is. */
    activeLocals: Locals | undefined;

    constructor(
        private readonly names: Names,
        private readonly layouts: Layouts,
    ) {}

    readonly cc = (strings: TemplateStringsArray, ...parts: unknown[]): Expr =>
        this.activeLocals
            ? this.activeLocals.template(strings, ...parts)
            : cText(strings, ...parts);
    readonly joinCode = (parts: readonly unknown[], separator: string): Expr =>
        this.activeLocals ? this.activeLocals.join(parts, separator) : parts.join(separator);
    /** Member names are syntax, even when a source local has the same spelling. */
    readonly member = (name: string): Expr =>
        this.activeLocals ? this.activeLocals.literal(identifier(name)) : identifier(name);
    /** A constructor's tag, as text of a string. A nested wrapper's has dots, as in `G.R`. */
    readonly tagText = (name: string): Expr => {
        const text = reportingName(name);
        return this.activeLocals ? this.activeLocals.literal(text) : text;
    };
    /** `base.name` and `*operand`, parenthesizing only where binding requires it. */
    readonly dot = (base: Expr, name: string): Expr =>
        this.activeLocals
            ? this.activeLocals.access(base, '.', this.member(name))
            : memberText(base, '.', identifier(name));
    readonly star = (operand: Expr): Expr =>
        this.activeLocals ? this.activeLocals.deref(operand) : derefText(operand);
    readonly zero = (id: string): Expr => this.cc`(${this.names.type(id)}){0}`;
    readonly field = (expr: Expr, n: number): Expr => this.dot(expr, `item${n}`);
    /**
     * The code in `field` of the closure record `value`. A host sees the record of a published
     * function, but not what its code takes, so there it has a type that says nothing.
     */
    readonly entry = (value: Expr, id: string, field: string): Expr => {
        const code = this.dot(value, field);
        const abi = this.names.untypedCode(id, field);
        return abi === undefined ? code : this.cc`((${abi})${code})`;
    };
    /** The function `name` as a member of a closure record of the layout `id`. */
    readonly asEntry = (name: string, id: string): Expr =>
        this.names.isPublished(id) ? this.cc`(lm_code)${name}` : this.cc`${name}`;
    /** The member of a union's `as` that holds what case `n` does. */
    readonly caseMember = (id: string, n: number): Expr =>
        this.member(this.names.caseMember(id, n));
    readonly variantField = (expr: Expr, id: string, n: number): Expr =>
        this.dot(this.dot(expr, 'as'), this.names.caseMember(id, n));
    /** Payload of variant `n`, read through its box when the variant is boxed. */
    readonly payload = (expr: Expr, id: string, n: number): Expr =>
        this.layouts.variant(id, n).boxed
            ? this.star(this.variantField(expr, id, n))
            : this.variantField(expr, id, n);
    /** What a function with this ABI returns when it does not throw. */
    readonly returning = (abi: { result: string; error?: string }, value: Expr): Expr =>
        abi.error ? this.cc`(${this.names.returns(abi)}){.as.ok = ${value}}` : value;
}
