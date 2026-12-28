import type { Expr } from '@/src/backend/imperative/code.ts';
import { CANCELLED } from '@/src/core/semantic.ts';
import type { ConcreteABI } from '@/src/concrete-ir/concrete-ir.ts';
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
    const { tagValue, type } = low.names;
    const { go, zero } = low.code;
    if (!abi.error) return unsupported('A checked native requires an error ABI');
    const statements: Statement[] = [];
    const n = tagOf(abi.error, label);
    const v = variant(abi.error, n);
    let contents: Expr = payload ?? zero(v.layout);
    if (v.boxed) {
        statements.push(go`failurePayload := ${contents}`);
        contents = '&failurePayload';
    }
    statements.push(
        go`return ${zero(abi.result)}, ${type(abi.error)}{tag: ${tagValue(abi.error, n)}, v${n}: ${contents}}, true`,
    );
    return statements;
}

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
