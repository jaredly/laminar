import type { Expr } from '@/src/backend/imperative/code.ts';
import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { expression as code, type Data, type Expression } from '../storage.ts';
import { unsupported } from './layouts.ts';
import { fresh, type FunctionState } from './state.ts';

/**
 * The operands of an instruction, as they are where it is lowered. Deferred restoration can lower
 * the same IR block on several edges, so an instruction captures its operands before a later edge
 * installs another physical version under the same IR value ID.
 */
export class Operands {
    private readonly expressions: Map<string, Expression>;
    private readonly data: Map<string, Data>;

    constructor(f: FunctionState, i: ConcreteInstruction) {
        const ids = operandIds(i);
        this.expressions = new Map(ids.map((id) => [id, f.values.get(id)!]));
        this.data = new Map(
            ids.map((id) => [
                id,
                f.dataValues.get(id) ?? {
                    expression: this.expressions.get(id)!,
                    layout: f.outputLayouts.get(id)!,
                    key: fresh(f),
                },
            ]),
        );
    }

    readonly expression = (id: string): Expression =>
        this.expressions.get(id) ?? unsupported('Missing Go operand');
    readonly value = (id: string): Expr => code(this.expression(id));
    /** The operand as data, whose parts may be known. */
    readonly datum = (id: string): Data =>
        this.data.get(id) ?? unsupported('Missing Go data operand');
    /** From here on, the instruction reads `expression` for the operand `id`. */
    readonly replace = (id: string, expression: Expression): void => {
        this.expressions.set(id, expression);
    };
}

function operandIds(i: ConcreteInstruction): readonly string[] {
    switch (i.op) {
        case 'bind':
        case 'swap':
        case 'case':
        case 'throw':
            return [i.value];
        case 'aslens':
            return [i.initial];
        case 'native':
            return i.args;
        case 'invoke':
            return [i.callee, ...i.args];
        case 'make-callable':
            return i.captures.map((c) => c.value);
        case 'string':
            return i.parts.map((p) => p.value);
        case 'tuple':
        case 'construct':
            return i.items;
        default:
            return [];
    }
}
