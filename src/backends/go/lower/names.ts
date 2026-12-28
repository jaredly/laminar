import { localNames } from '@/src/backend/local-names.ts';
import type { PublishedNames } from '@/src/backend/boundary-published.ts';
import { References, typeDependencies } from '@/src/backend/reachable.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import { unionTagNames } from '@/src/backend/type-names.ts';
import { exported, functionNames, GoNames } from '../names.ts';
import { goTypes } from '../types.ts';
import { importNode } from '../reachable.ts';
import type { Layouts } from './layouts.ts';

/** What a call with this ABI gives back. */
type Returned = { result: string; error?: string };

/**
 * The Go name of every function and type, and the record of which declaration mentions which (see
 * `References`). Asking for a name can record a mention, which keeps what it names alive: so ask
 * only for what is printed, and use `spelling` for the rest.
 */
export class Names {
    readonly package: GoNames;
    /** The function of each concrete code. */
    readonly codes: ReadonlyMap<string, string>;
    /**
     * The function that a callable record holds for each `invoke` wrapper of code without captures.
     * Callable records retain their exact environment-first ABI, and ordinary capture-free
     * functions need that convention only at first-class entry points.
     */
    readonly callables = new Map<string, string>();
    /** The function of each native or host wrapper that has one, named by how many came before. */
    readonly natives = new Map<string, string>();
    /** The function of each `adapt-lens-result` wrapper. */
    readonly resultAdapters: ReadonlyMap<string, string>;
    /** Each body's parameter and local names, which avoid every package name it can call. */
    readonly bodies: ReadonlyMap<string, ReturnType<typeof localNames>>;
    /** The function type of each ABI. */
    readonly abis: ReadonlyMap<string, string>;
    /** The types that each type's declaration holds. */
    readonly dependencies: ReadonlyMap<string, readonly string[]>;
    readonly refs = new References();
    private readonly types: ReadonlyMap<string, string>;
    private readonly tags: ReadonlyMap<string, readonly string[]>;

    constructor(
        private readonly layouts: Layouts,
        /** Names that the program's own must avoid, beside those of every program. */
        avoid: readonly string[] = [],
        /** The types that a host shares, if values cross to it unchanged. */
        private readonly published?: PublishedNames,
        /** The context that the tasks of an instance have in common, if one can stop them all. */
        private readonly work?: string,
    ) {
        const { program } = layouts;
        const unexported = !!published;
        this.codes = functionNames(program, avoid, unexported);
        const { names, abis, allocator } = goTypes(
            program,
            [...avoid, ...this.codes.values()],
            unexported,
            published?.types,
        );
        this.package = allocator;
        this.types = names;
        this.abis = abis;
        this.tags = unionTagNames(program, names, allocator, published?.tags);
        for (const w of program.wrappers)
            if (w.kind === 'invoke' && !layouts.usesEnvironment(w.code))
                this.callables.set(w.id, allocator.unique(`${this.codes.get(w.code)}_callable`));
        const reserved = [
            ...avoid,
            ...this.codes.values(),
            ...this.callables.values(),
            ...names.values(),
            ...abis.values(),
            ...[...this.tags.values()].flat(),
            'environment',
            'task',
            'replacement',
            'focus',
            'write',
            'result',
        ];
        this.bodies = new Map(
            program.code.map((c) => [c.id, localNames(program, c, new GoNames(reserved))]),
        );
        this.dependencies = typeDependencies(program, names, abis);
        this.resultAdapters = new Map(
            program.wrappers
                .filter((w) => w.kind === 'adapt-lens-result')
                .map((w, n) => [w.id, `result_adapter${n}`]),
        );
    }

    /** Record a mention of `name` and return it unchanged. */
    readonly use = <T extends string>(name: T): T => this.refs.use(name);
    readonly type = (id: string): string => {
        const union = boxedUnion(id);
        return union === undefined
            ? this.use(this.types.get(id)!)
            : `*${this.type(this.layouts.variant(union, 0).layout)}`;
    };
    /** A type's name as part of another name, which is not a mention of the type. */
    readonly spelling = (id: string): string => this.refs.ignoring(() => this.type(id));
    readonly tagValue = (id: string, n: number): string => this.use(this.tags.get(id)![n]!);
    /**
     * A member of a generated type. A host reads those of its layouts, so if any is published they
     * are exported, whichever type has them.
     */
    readonly field = (name: string): string =>
        this.published && /^(?:tag|item\d+)$/.test(name) ? exported(name) : name;
    /** The member of a union that holds what case `n` does. */
    readonly caseMember = (id: string, n: number): string =>
        this.published?.members.get(id)?.[n] ?? `v${n}`;
    /**
     * The hidden parameter of a function that may be cancelled where it waits: the context of the
     * task that runs it, which is done once the task is cancelled. See `noTask`.
     */
    readonly taskParameters = (abi: { error?: string }): string[] =>
        this.layouts.takesTask(abi) ? [`task ${this.context('Context')}`] : [];
    /**
     * What is given for a task where nothing cancels what is called: in the main task, and in a
     * cleanup, where a cancel is only seen after it. So a mask needs no state at run time. One that
     * ends with its instance is done then, which is no cancel: see `proceed` in the bindings.
     */
    readonly noTask = (): string => this.work ?? `${this.context('Background')}()`;
    /** A name of the package `context`. */
    readonly context = (name: string): string => {
        this.use(importNode('context'));
        return `context.${name}`;
    };
    /** What a function returns: with errors, its result, the error, and whether it threw. */
    readonly returns = (abi: Returned): string =>
        abi.error
            ? `(${this.type(abi.result)}, ${this.type(abi.error)}, bool)`
            : this.type(abi.result);
}
