import type { Expr } from '@/src/backend/imperative/code.ts';
import { CANCELLED } from '@/src/core/semantic.ts';
import type { ConcreteABI } from '@/src/concrete-ir/concrete-ir.ts';
import type { DisplayShape } from '@/src/display-shape.ts';
import type { Statement } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

/** The function of a native wrapper, whose parameters are `arg0`, `arg1` and so on. */
export type NativeFunction = {
    readonly low: GoLowering;
    /** The registered name of the native. */
    readonly op: string;
    readonly abi: ConcreteABI;
    readonly body: Statement[];
    /** On `assertEqual`: how a failure spells its operands. */
    readonly display?: DisplayShape;
};

/** Throws the reserved case: the task is cancelled, and is to unwind. */
export const cancelled = (n: Pick<NativeFunction, 'low' | 'abi'>): Statement[] =>
    failure(n, CANCELLED, 'true');

/** Throws the native's error `label`. Without a payload, the error holds nothing. */
export function failure(
    { low, abi }: Pick<NativeFunction, 'low' | 'abi'>,
    label: string,
    payload?: Expr,
): Statement[] {
    const { tagOf, variant } = low.layouts;
    const { go, tagged, zero } = low.code;
    if (!abi.error) return unsupported('A checked native requires an error ABI');
    const statements: Statement[] = [];
    const n = tagOf(abi.error, label);
    const v = variant(abi.error, n);
    let contents: Expr = payload ?? zero(v.layout);
    if (v.boxed) {
        statements.push(go`failurePayload := ${contents}`);
        contents = '&failurePayload';
    }
    statements.push(go`return ${zero(abi.result)}, ${tagged(abi.error, n, contents)}, true`);
    return statements;
}

/** Whether a call of the native may raise `label`: its arguments can rule out some errors. */
export const raises = ({ low, abi }: Pick<NativeFunction, 'low' | 'abi'>, label: string): boolean =>
    !!abi.error && low.layouts.layout(abi.error).fields.some((f) => f.name === label);

/** The payload of the error `label` that is a record of `items`. */
export function recordPayload({ low, abi }: NativeFunction, label: string, items: Expr[]): Expr {
    const { layout, tagOf, variant } = low.layouts;
    const { go, joinCode, member } = low.code;
    const payload = variant(abi.error!, tagOf(abi.error!, label)).layout;
    return go`${low.names.type(payload)}{${joinCode(
        layout(payload).fields.map((f, n) => go`${member(f.name)}: ${items[n]}`),
        ', ',
    )}}`;
}
