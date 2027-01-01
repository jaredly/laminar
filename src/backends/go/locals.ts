import { Code, children, type Node } from '@/src/backend/imperative/code.ts';
import { Locals } from '@/src/backend/imperative/locals.ts';
import { expressions, visit, type Statement } from '@/src/backend/imperative/statements.ts';
import { goSyntax, usesMath } from './syntax.ts';

const needsMath = (node: Node): boolean =>
    node.kind === 'scalar' ? usesMath(node.value) : children(node).some(needsMath);

/** The shared expression/declaration passes, spelling synthesized code as Go. `mention` is told
 * of each package that a constant which survives those passes needs. */
export class GoLocals extends Locals {
    constructor(private readonly mention: (path: string) => void = () => {}) {
        super(goSyntax);
    }

    /** Spelling a constant is not a mention: the statement it is in may yet be dropped. */
    override place(body: Statement[]): Statement[] {
        const placed = super.place(body);
        visit(placed, (s) => {
            if (expressions(s).some((e) => e instanceof Code && needsMath(e.node)))
                this.mention('math');
        });
        return placed;
    }
}
