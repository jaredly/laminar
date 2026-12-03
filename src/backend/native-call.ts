import { nativeSemantics, type NativeSemantics } from '../native-semantics.ts';
import type { ConcreteInstruction, ConcreteWrapper } from '../concrete-ir/concrete-ir.ts';

/** Canonical native identity comes from the semantic instruction. First-class native
 * calls use the verified concrete wrapper. Neither target rediscovers a global/call
 * or acquire/dup pattern. Unknown/indirect callees stay unknown. */
export function nativeCallOperation(
    instruction: Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>,
    wrapper: ConcreteWrapper | undefined,
): NativeSemantics | undefined {
    return nativeSemantics(
        instruction.op === 'native'
            ? instruction.instance.definition
            : wrapper?.kind === 'native'
              ? wrapper.definition
              : '',
    );
}
