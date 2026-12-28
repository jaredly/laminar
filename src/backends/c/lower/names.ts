import { localNames } from '@/src/backend/local-names.ts';
import { functionNames } from '@/src/backend/names.ts';
import type { PublishedNames as SharedNames } from '@/src/backend/boundary-published.ts';
import { References, typeDependencies } from '@/src/backend/reachable.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import { layoutNames, unionTagNames } from '@/src/backend/type-names.ts';
import { CNames, cScalars } from '../names.ts';
import type { Layouts } from './layouts.ts';

/** What a call with this ABI gives back. */
type Returned = { result: string; error?: string };

const publishedPrefix = /^(?:lm|LM)_/;

/** The names of the layouts that a host sees. */
export type PublishedNames = SharedNames & {
    /** The members of their unions, which the locals of a function avoid. */
    readonly reserved: readonly string[];
};

const outcomeKey = (abi: Returned): string => `${abi.result}>${abi.error}`;

/**
 * The C name of every function and type, and the record of which declaration mentions which (see
 * `References`). Asking for a name can record a mention, which keeps what it names alive: so ask
 * only for what is printed, and use `spelling` for the rest.
 */
export class Names {
    readonly package: CNames;
    /** The function of each concrete code. */
    readonly codes: ReadonlyMap<string, string>;
    /** The function of each dispose wrapper. */
    readonly disposers: ReadonlyMap<string, string>;
    /** The function of each native or host wrapper that has one, named by how many came before. */
    readonly natives = new Map<string, string>();
    /** The function of each `adapt-lens-result` wrapper. */
    readonly resultAdapters: ReadonlyMap<string, string>;
    /** The function of each `adapt-borrows` wrapper. */
    readonly borrowAdapters: ReadonlyMap<string, string>;
    /** Each body's parameter and local names, which avoid every package name it can call. */
    readonly bodies: ReadonlyMap<string, ReturnType<typeof localNames>>;
    /** The function pointer type of each ABI. */
    readonly abis: ReadonlyMap<string, string>;
    /** A call that may throw returns its result or its error, and which of the two it is. */
    readonly outcomes = new Map<string, { name: string; result: string; error: string }>();
    /** The types that each type's declaration holds. */
    readonly dependencies: Map<string, string[]>;
    readonly refs = new References();
    /**
     * Whether naming a type mentions it. Type declarations list their own dependencies, so this
     * is off until the executable code starts.
     */
    recordTypes = false;
    private readonly types: ReadonlyMap<string, string>;
    private readonly tags: ReadonlyMap<string, readonly string[]>;

    /**
     * Host export symbols are fixed by the caller, in `reserved`: every other name avoids them.
     * So are the names of the types that are `published`, whose declarations are in the header.
     */
    constructor(
        private readonly layouts: Layouts,
        reserved: Iterable<string>,
        private readonly published?: PublishedNames,
    ) {
        const { program } = layouts;
        // The header has all names that start with `lm_`, whatever it declares.
        this.package = published
            ? new CNames([...reserved, ...published.reserved], publishedPrefix)
            : new CNames(reserved);
        this.codes = functionNames(program, this.package);
        const { names, abis } = layoutNames(program, this.package, cScalars, published?.types);
        this.types = names;
        this.abis = abis;
        this.tags = unionTagNames(program, names, this.package, published?.tags);
        this.bodies = new Map(
            program.code.map((c) => [c.id, localNames(program, c, new CNames(this.package.taken))]),
        );
        this.dependencies = typeDependencies(program, names, abis);
        this.disposers = new Map(
            program.wrappers
                .filter((w) => w.kind === 'dispose')
                .map((w, i) => [w.id, `dispose${i}`]),
        );
        this.resultAdapters = new Map(
            program.wrappers
                .filter((w) => w.kind === 'adapt-lens-result')
                .map((w, n) => [w.id, `result_adapter${n}`]),
        );
        this.borrowAdapters = new Map(
            program.wrappers
                .filter((w) => w.kind === 'adapt-borrows')
                .map((w, n) => [w.id, `borrow_adapter${n}`]),
        );
        this.nameOutcomes();
    }

    private nameOutcomes(): void {
        for (const a of this.layouts.program.abis) {
            if (!a.error) continue;
            const key = outcomeKey(a);
            let outcome = this.outcomes.get(key);
            if (!outcome) {
                const name = this.package.unique(`Outcome${this.outcomes.size}`);
                outcome = { name, result: a.result, error: a.error };
                this.outcomes.set(key, outcome);
                this.dependencies.set(name, [this.types.get(a.result)!, this.types.get(a.error)!]);
            }
            this.dependencies.get(this.abis.get(a.id)!)!.push(outcome.name);
        }
    }

    /** Record a mention of `name` and return it unchanged. */
    readonly use = <T extends string>(name: T): T => this.refs.use(name);
    readonly type = (id: string): string => {
        const union = boxedUnion(id);
        if (union !== undefined) return `${this.type(this.layouts.variant(union, 0).layout)} *`;
        return this.typeName(this.types.get(id)!);
    };
    /** A type's name as part of another name, which is not a mention of the type. */
    readonly spelling = (id: string): string => this.refs.ignoring(() => this.type(id));
    /** The constant for a case. It is declared with its union's type, which a mention keeps. */
    readonly tagValue = (id: string, n: number): string => {
        this.typeName(this.types.get(id)!);
        return this.tags.get(id)![n]!;
    };
    /** The member of a union that holds case `n`. See `Code.caseMember`, for expressions. */
    readonly caseMember = (id: string, n: number): string =>
        this.published?.members.get(id)?.[n] ?? `v${n}`;
    readonly isPublished = (id: string): boolean => !!this.published?.types.has(id);
    /** The type of the code in `field` of the record `id`, if the host is not told it. */
    readonly untypedCode = (id: string, field: string): string | undefined => {
        if (!this.isPublished(id)) return undefined;
        const code = this.layouts.layout(id).fields.find((f) => f.name === field);
        return code?.kind === 'code' ? this.typeName(this.abis.get(code.abi)!) : undefined;
    };
    /** The C type a function with this ABI returns. */
    readonly returns = (abi: Returned): string =>
        abi.error ? this.typeName(this.outcomes.get(outcomeKey(abi))!.name) : this.type(abi.result);

    private typeName(name: string): string {
        return this.recordTypes ? this.use(name) : name;
    }
}
