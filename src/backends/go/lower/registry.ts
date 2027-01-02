import { Declaration } from '@/src/backend/reachable.ts';
import { importNode, reachableGo } from '../reachable.ts';
import { printGoStatements, type GoFile, type GoFunction } from '../syntax.ts';
import type { Names } from './names.ts';

export type UnionHelperKind =
    | 'print'
    | 'char_list'
    | 'string_split'
    | 'string_join'
    | 'string_strip_prefix'
    | 'string_from_utf8'
    | 'rewrap'
    | 'hostPrint'
    | 'hostWrite'
    | 'hostTaskStart';

/**
 * What the file is made of so far. The order of `declarations` and `helpers` is the order they are
 * printed in, so it is the order in which they are first needed.
 */
export class Registry {
    readonly declarations: Declaration[] = [];
    /** Functions made because some code needed them. */
    readonly helpers: GoFunction[] = [];
    /** The packages that the program may need besides the ones every file lists. */
    readonly hostImports = new Set<string>();
    /** The backing struct of each shape a call adapter needs. */
    readonly backingTypes = new Map<string, string>();
    /** The function that turns one error union into another, by both layouts. */
    readonly conversions = new Map<string, string>();
    /** The helpers already made, by kind and layout. */
    private readonly made = new Map<string, string>();
    /** The host functions and package variables already made. */
    private readonly host = new Set<string>();
    private helperCount = 0;
    private raisedCount = 0;
    private loopCount = 0;

    constructor(
        private readonly names: Names,
        /** The definition of each native the program imports. */
        readonly imports: readonly string[],
    ) {}

    /** The next number for the backing of a lens argument. */
    readonly nextHelper = (): number => this.helperCount++;
    /** The next number for the name of a raised error value. */
    readonly nextRaised = (): number => this.raisedCount++;
    /** The next number for a printed vector's index. Nested vectors nest loops. */
    readonly nextLoop = (): number => this.loopCount++;

    /** A mention of an imported package, by import path. */
    readonly pkg = (path: string): void => {
        this.names.use(importNode(path));
    };
    readonly declare = (
        name: string,
        text: string,
        dependencies: readonly string[] = this.names.dependencies.get(name) ?? [],
    ): void => {
        this.declarations.push(new Declaration(name, text, dependencies));
    };
    private readonly shapes = new Map<string, number>();
    /** A number for each display shape, which names the helpers that render by it. */
    readonly shapeNumber = (key: string): number => {
        const found = this.shapes.get(key) ?? this.shapes.size;
        this.shapes.set(key, found);
        return found;
    };
    /** Add a generated function. What its text mentions belongs to it, not to whoever asked for it. */
    readonly addHelper = (
        name: string,
        make: () => GoFunction,
        into: GoFunction[] = this.helpers,
    ): void =>
        this.names.refs.within(name, () => {
            into.push(make());
        });
    /** Union operations are recursive Go functions, generated once per layout on first use. */
    readonly unionHelper = (
        kind: UnionHelperKind,
        id: string,
        make: (name: string) => GoFunction,
    ): string => this.helper(kind, id, make);
    /** Vector operations are Go functions generated once per vector layout on first use. */
    readonly vectorHelper = (
        kind: string,
        id: string,
        make: (name: string) => GoFunction,
    ): string => this.helper(`vector_${kind}`, id, make);

    /** The function `<kind>_<layout>`, made the first time it is asked for. */
    private helper(kind: string, id: string, make: (name: string) => GoFunction): string {
        const key = `${kind}:${id}`;
        const existing = this.made.get(key);
        if (existing) return this.names.use(existing);
        const name = this.names.package.unique(`${kind}_${this.names.type(id)}`);
        // Before its body, which may call it.
        this.made.set(key, name);
        this.addHelper(name, () => make(name));
        return this.names.use(name);
    }

    /** A package variable of the host functions, declared once. */
    readonly declareOnce = (name: string, text: string, uses: readonly string[] = []): string => {
        const key = `var ${name}`;
        if (!this.host.has(key)) {
            this.host.add(key);
            this.declare(name, text, uses);
        }
        return this.names.use(name);
    };
    /**
     * Makes a host function available, built (and so its mentions attributed to it) the first time.
     * This is no mention of it: the file has it only if the `uses` of something live name it. An
     * instance binds its functions to local variables, and Go refuses one that nothing uses.
     */
    readonly defineHostFunction = (name: string, make: () => GoFunction): void => {
        if (this.host.has(name)) return;
        this.host.add(name);
        this.addHelper(name, make);
    };
    /** A host function that the code being built calls. */
    readonly hostFunction = (name: string, make: () => GoFunction): string => {
        this.defineHostFunction(name, make);
        return this.names.use(name);
    };

    /** The file, without what nothing reachable from `main`, `init` or `roots` mentions. */
    readonly finish = (
        file: Pick<GoFile, 'packageName'> & { imports: string[]; functions: GoFunction[] },
        roots: readonly string[] = [],
    ): GoFile => {
        const live = reachableGo(
            {
                packageName: file.packageName,
                imports: [...new Set([...file.imports, ...this.hostImports])],
                declarations: this.declarations,
                functions: file.functions,
            },
            this.names.refs,
            roots,
        );
        return { ...live, imports: live.imports!.filter(spelledIn(live)) };
    };
}

/**
 * Whether a package is named in the text of `file`. Mentions are recorded as code is lowered, and
 * a discarded pure value is removed after that. Go allows an unused function, but no unused import.
 */
function spelledIn(file: GoFile): (path: string) => boolean {
    const text = [
        ...file.declarations!.map(String),
        ...file.functions!.flatMap((f) => [f.signature, ...printGoStatements(f.body)]),
    ].join('\n');
    return (path) => new RegExp(`\\b${path.slice(path.lastIndexOf('/') + 1)}\\.`).test(text);
}
