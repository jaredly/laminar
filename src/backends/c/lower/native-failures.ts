import type { Expr } from '@/src/backend/imperative/code.ts';
import type { ConcreteABI } from '@/src/concrete-ir/concrete-ir.ts';
import type { DisplayShape } from '@/src/display-shape.ts';
import { cBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';

/** The function of a native wrapper, whose parameters are `arg0`, `arg1` and so on. */
export type NativeFunction = {
    readonly low: CLowering;
    /** The registered name of the native. */
    readonly op: string;
    /** The name of the function in C. */
    readonly name: string;
    readonly abi: ConcreteABI;
    readonly body: Statement[];
    /** On `assertEqual`: how a failure spells its operands. */
    readonly display?: DisplayShape;
};

/** Throws the native's error `label`. Without a payload, the error holds nothing. */
export function failure({ low, abi }: NativeFunction, label: string, payload?: Expr): Statement[] {
    const { tagOf, variant } = low.layouts;
    const { returns, tagValue, type, use } = low.names;
    const { caseMember, cc, zero } = low.code;
    if (!abi.error) return unsupported('A checked native requires an error ABI');
    const statements: Statement[] = [];
    const n = tagOf(abi.error, label);
    const v = variant(abi.error, n);
    let contents: Expr = payload ?? zero(v.layout);
    if (v.boxed) {
        statements.push(
            cc`${type(v.layout)} *failurePayload = ${use('allocate_context')}(sizeof *failurePayload);`,
            cc`*failurePayload = ${contents};`,
        );
        contents = 'failurePayload';
    }
    statements.push(
        cc`return (${returns(abi)}){.failed=true, .as.error=(${type(abi.error)}){.tag=${tagValue(abi.error, n)}, .as.${caseMember(abi.error, n)}=${contents}}};`,
    );
    return statements;
}

/** Whether a call of the native may raise `label`: its arguments can rule out some errors. */
export const raises = ({ low, abi }: Pick<NativeFunction, 'low' | 'abi'>, label: string): boolean =>
    !!abi.error && low.layouts.layout(abi.error).fields.some((f) => f.name === label);

/** The payload of the error `label` that is a record of `items`. */
export function recordPayload({ low, abi }: NativeFunction, label: string, items: Expr[]): Expr {
    const { layout, tagOf, variant } = low.layouts;
    const { cc, joinCode } = low.code;
    const payload = variant(abi.error!, tagOf(abi.error!, label)).layout;
    return cc`(${low.names.type(payload)}){${joinCode(
        layout(payload).fields.map((f, n) => cc`.${f.name}=${items[n]}`),
        ', ',
    )}}`;
}

export function newString(low: CLowering, text: string): Expr {
    const bytes = cBytes(text);
    return low.code.cc`${low.names.use('string_new')}(${bytes.literal}, ${bytes.length})`;
}
