import { con, printType, type Solver, type Ty } from '../types.ts';
import { isWordType, maxInt, maxWord, minInt } from '../../scalars.ts';
import type { InferContext, InferOptions } from './context.ts';

/**
 * The integer literals of one body: written without a point, so each is whichever number type
 * its surroundings make it, and is checked once they have settled.
 */
export class IntegerLiterals {
    private readonly solver: Solver;
    private readonly options: InferOptions;
    /** The literals written without a point, whose types are checked once they are settled. */
    private literals: { digits: string; type: Ty; loc: number }[] = [];
    constructor(private readonly context: InferContext) {
        this.solver = context.solver;
        this.options = context.options;
    }
    /** `1.0` is a `Float`; `1` is whichever number its surroundings make it. */
    numberLiteral(n: { int?: string; loc: number }): Ty {
        if (n.int === undefined) return con('Float');
        const type = this.solver.fresh();
        this.solver.markLiteral(type, n);
        this.solver.require('Numeric', type, n.loc, [
            'type-mismatch',
            'A number literal must be a number type',
        ]);
        this.literals.push({ digits: n.int, type, loc: n.loc });
        return type;
    }
    /**
     * Make each literal that nothing has decided an `Int`, apart from those whose type is in
     * `waiting`, which a signature may yet decide. A literal never makes a definition generic.
     */
    defaultLiterals(waiting: ReadonlySet<number> = new Set()): void {
        for (const { type, loc } of this.literals) {
            const found = this.solver.prune(type);
            if (found.tag === 'meta' && !waiting.has(found.id))
                this.solver.unify(found, con('Int'), loc);
        }
    }
    /**
     * Check each literal against the type it has ended up with. `instance` says what a
     * signature made of a variable of the inferred type.
     */
    checkLiterals(instance: (id: number) => Ty | undefined = () => undefined): void {
        for (const { digits, type, loc } of this.literals) {
            let found = this.solver.prune(type);
            const stated = found.tag === 'meta' ? instance(found.id) : undefined;
            if (stated) {
                found = this.solver.prune(stated);
                if (found.tag === 'meta') {
                    this.solver.unify(found, con('Int'), loc);
                    found = con('Int');
                }
            }
            const name = found.tag === 'con' ? found.name : undefined;
            if (name === 'Int') {
                const value = BigInt(digits);
                if (value < minInt || value > maxInt)
                    this.context.error('literal-range', loc, `${digits} does not fit in an Int`);
            } else if (name && isWordType(name)) {
                const value = BigInt(digits);
                if (value < 0n || value > maxWord(name))
                    this.context.error(
                        'literal-range',
                        loc,
                        `${digits} does not fit in a ${name}, which holds 0 to ${maxWord(name)}`,
                    );
            } else if (name === 'Float') {
                if (BigInt(Number(digits)) !== BigInt(digits))
                    this.context.error(
                        'literal-range',
                        loc,
                        `A Float cannot hold ${digits} exactly; write it with a point to accept the nearest Float`,
                    );
            } else if (found.tag === 'rigid')
                this.context.error(
                    'type-mismatch',
                    loc,
                    `The literal ${digits} is one particular number type, so its type cannot be a type parameter`,
                );
            else
                this.context.error(
                    'type-mismatch',
                    loc,
                    `Cannot use the number ${digits} as ${printType(
                        this.solver.resolve(found),
                        undefined,
                        this.options.linearTypes,
                    )}`,
                );
        }
    }
}
