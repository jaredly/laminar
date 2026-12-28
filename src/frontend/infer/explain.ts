import { decodeDeclarationIdentity } from '../identity.ts';
import { explainMismatch, type Reason, type Spot } from '../mismatch.ts';
import {
    namedCases,
    printType,
    type FlowTy,
    type Mismatch,
    type Solver,
    type Ty,
} from '../types.ts';
import type { Lens, Linear, Term } from '../ast.ts';
import type { Hazard } from '../../unwind.ts';

/** The types of checked expressions, which the explainer reads to say what things were. */
export interface NodeTypes {
    /** The type `node` was checked at, if it has been. */
    valueType(node: object): Ty | undefined;
}

/** The constant whose value `n` is, or is a part of, if it is of one. */
export const constantUnder = (n: Linear | Lens): string | undefined => {
    if (n.type === 'field' || n.type === 'index') return constantUnder(n.target);
    return n.type === 'apply' && 'constant' in n ? n.constant : undefined;
};

/**
 * Words for why a check failed: the failure as plain data, the solver's types and the node
 * types it is given. It never reads the inferencer.
 */
export class DiagnosticExplainer {
    constructor(
        private readonly solver: Solver,
        private readonly types: NodeTypes,
    ) {}
    /** The type of an expression that has been checked, as one word or so. */
    shownType(node: object): string | undefined {
        const type = this.types.valueType(node as Linear);
        return type && this.solver.printTogether([type])[0];
    }
    /**
     * A label on the source `label`, and where it is a name, one on what gave the name its
     * type, if that is somewhere else.
     */
    typedBy(node: Linear, label: (type: string) => string): { at: Spot; label: string }[] {
        const type = this.shownType(node);
        if (type === undefined) return [];
        const found = [{ at: node as Spot, label: label(type) }];
        const origin =
            node.type === 'id' ? this.solver.originOf(this.types.valueType(node)!) : undefined;
        if (node.type === 'id' && origin && origin.loc !== node.loc && origin.loc >= 0)
            found.push({
                at: origin,
                label: `\`${node.text}\` is \`${type}\` because of this`,
            });
        return found;
    }
    /** Why the callee of `n` and what the call passes it had to match. */
    callReason(
        n: (Linear | Lens) & { type: 'apply' },
        callee: Ty,
        used: Ty & { tag: 'fn' },
        { path }: Mismatch,
        /** The arguments as given, which a dot call's receiver has been prepended to. */
        args: readonly Term[] = n.args,
        calleeNode: Linear = n.fn,
    ): Reason {
        const name =
            calleeNode.type === 'id' || calleeNode.type === 'op' ? calleeNode.text : undefined;
        const step = path[0],
            known = this.solver.prune(callee);
        const constant = constantUnder(calleeNode);
        if (constant !== undefined && calleeNode.type === 'apply' && known.tag !== 'fn')
            return {
                subject: 'what is called here',
                expected: 1,
                sentence: (_, found) =>
                    `\`${constant}\` is a constant, whose value \`${found}\` is not a function, so it cannot be called; leave out the parentheses`,
            };
        if (step?.kind !== 'parameter' || known.tag !== 'fn')
            return {
                subject: 'what is called here',
                expected: 1,
            };
        const index = step.index,
            argument = args[index]!;
        // What is written another way is called by what it is written as.
        const first = args[0];
        const negation =
            name === '*' &&
            first?.type === 'number' &&
            first.value === -1 &&
            first.loc === (n as Spot).loc;
        const written: Record<string, string[]> = {
            cons: ['this element of the list', 'the rest of the list'],
            '[]': ['what is indexed', 'the index'],
            '[:push:]': ['the vector', 'this element of the vector'],
        };
        // A declared name is spelled by its identity (`@<source>@name`), which is no operator.
        const operator =
            !negation &&
            name !== undefined &&
            /^[^\w[]/.test(name) &&
            decodeDeclarationIdentity(name) === undefined &&
            args.length === 2;
        const subject = negation
            ? 'what `-` negates'
            : name !== undefined && written[name]?.[index]
              ? written[name][index]
              : operator
                ? `the ${index ? 'right' : 'left'} side of \`${name}\``
                : name === 'not' || name === 'Bool.not'
                  ? 'what `not` applies to'
                  : `argument ${index + 1} of ${name === undefined ? 'this call' : `\`${name}\``}`;
        const value = (t: FlowTy) => (t.tag === 'plain' ? t.value : t.read);
        const other = operator && index === 1 ? first : undefined;
        return {
            subject,
            expected: 0,
            at: argument.type === 'lens' ? argument.lens : argument,
            within: {
                whole: [value(known.args[index]!), value(used.args[index]!)],
                steps: 1,
            },
            related:
                other && other.type !== 'lens'
                    ? this.typedBy(other, (type) => `the left side is \`${type}\``)
                    : [],
        };
    }
    /** What a match was written as, which `if`, `&&` and `||` also are. */
    branchKind(n: Linear & { type: 'case' }): 'match' | 'if' | '&&' | '||' {
        const [yes, no] = n.cases;
        // The parts of what is written another way have the position of the whole.
        if (!yes || !no || yes.pat.type !== 'bool' || yes.pat.loc !== n.loc) return 'match';
        const value = (n.value as Spot).loc,
            made = (body: Linear) => body.type === 'bool' && body.loc === value;
        return made(no.body) ? '&&' : made(yes.body) ? '||' : 'if';
    }
    /** Why the arm at `at` had to give what the match as a whole does. */
    armReason(n: Linear & { type: 'case' }, at: number): Reason {
        const kind = this.branchKind(n);
        if (kind === '&&' || kind === '||') {
            const written = n.cases[kind === '&&' ? 0 : 1]!.body;
            // Whichever arm disagrees, it is the side that was written that is wrong.
            return {
                subject: `the right side of \`${kind}\``,
                expected: n.cases[at]!.body === written ? 0 : 1,
                at: written,
            };
        }
        const first = n.cases[0]!.body as Linear;
        const arm = kind === 'if' ? 'branch' : 'arm';
        const body = n.cases[at]!.body as Linear;
        // A missing `else` has the position of the whole `if`.
        if (kind === 'if' && at === 1 && body.type === 'tuple' && body.loc === n.loc)
            return {
                subject: 'an `if` without `else`',
                expected: 1,
                sentence: (_, found) =>
                    `an \`if\` without \`else\` gives \`()\`, but its block gives \`${found}\``,
                at: first,
            };
        return {
            subject: `this ${arm} of the \`${kind}\``,
            expected: 0,
            related: at > 0 ? this.typedBy(first, (type) => `the first ${arm} is \`${type}\``) : [],
        };
    }
    /** Two branches that leave one binding at different types. */
    explainBranchStates(error: unknown): void {
        explainMismatch(this.solver, error, () => ({
            subject: 'a binding',
            expected: 0,
            sentence: (one, other) => `one branch leaves it \`${one}\` and another \`${other}\``,
        }));
    }
    /** Why a value being matched had to be what the pattern `p` takes. */
    patternReason(): Reason {
        return {
            subject: 'this pattern',
            expected: 0,
            sentence: (value, pattern) =>
                `this pattern matches \`${pattern}\`, but the value matched is \`${value}\``,
        };
    }
    describe(hazard: Hazard): string {
        const row = this.solver.prune(hazard.row);
        // A call that only waits throws nothing a source can name.
        if (this.solver.onlyCancelled(row)) {
            const cancelled = `${hazard.what} waits, so this may be cancelled here, and that`;
            switch (hazard.kind) {
                case 'hole':
                    return `${cancelled} would leave nothing to restore to ${hazard.name}, which is empty. Put a value back first`;
                case 'lost':
                    return `${cancelled} would lose ${hazard.name}, which is still live`;
                case 'retyped':
                    return `${cancelled} must leave ${hazard.name} ${printType(
                        this.solver.resolve(hazard.expected),
                    )}, but it is ${printType(this.solver.resolve(hazard.found))}`;
            }
        }
        const listed =
            row.tag === 'record'
                ? namedCases(row.fields)
                      .map((f) => f.name)
                      .join(', ')
                : '';
        const throws = `${hazard.what} ${listed ? `can throw ${listed}` : 'may throw'}`;
        switch (hazard.kind) {
            case 'hole':
                return `${hazard.name} is empty where ${throws}, so a throw there would leave nothing to restore. Put a value back first`;
            case 'lost':
                return `${hazard.name} is still live where ${throws}, and a throw there would lose it`;
            case 'retyped':
                return `${hazard.name} is ${printType(
                    this.solver.resolve(hazard.found),
                )} where ${throws}, but a throw must leave it ${printType(
                    this.solver.resolve(hazard.expected),
                )}`;
        }
    }
}
