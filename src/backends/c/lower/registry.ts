import { Declaration, reachableNames } from '@/src/backend/reachable.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import type { Names } from './names.ts';
import { markUnusedParameters } from './unused.ts';
import { nativeName } from '@/src/definition-names.ts';

export type UnionHelperKind =
    | 'drop'
    | 'dup'
    | 'share'
    | 'print'
    | 'char_list'
    | 'rewrap'
    | 'host_random';

/**
 * What the translation unit is made of so far. The order of `declarations`, `auxTypes` and
 * `helpers` is the order they are printed in, so it is the order in which they are first needed.
 */
export class Registry {
    readonly declarations: (string | Declaration)[] = [];
    /**
     * Struct types generated while lowering bodies (lens backing, restoration contexts). They
     * are printed with the other types, not among the prototypes.
     */
    readonly auxTypes: Declaration[] = [];
    /** How many of `declarations` come before `auxTypes`. */
    executableStart = 0;
    /** Functions made because some code needed them. */
    readonly helpers: TranslationUnit['functions'] = [];
    /** The backing struct of each shape a call adapter needs. */
    readonly backingTypes = new Map<string, string>();
    /** The function that turns one error union into another, by both layouts. */
    readonly conversions = new Map<string, string>();
    /** The helpers already made, by kind and layout. */
    private readonly made = new Map<string, string>();
    private readonly shapes = new Map<string, number>();
    private helperCount = 0;
    private raisedCount = 0;
    private loopCount = 0;

    constructor(
        private readonly names: Names,
        /** The definition of each native the program imports. */
        readonly imports: readonly string[],
    ) {}

    readonly usesImport = (name: string): boolean =>
        this.imports.some((d) => nativeName(d) === name);
    /** A number for each display shape, which names the helpers that render by it. */
    readonly shapeNumber = (key: string): number => {
        const found = this.shapes.get(key) ?? this.shapes.size;
        this.shapes.set(key, found);
        return found;
    };
    /** The next number for a helper function made for a lens context or restoration. */
    readonly nextHelper = (): number => this.helperCount++;
    /** The next number for the name of a raised error value. */
    readonly nextRaised = (): number => this.raisedCount++;
    /** The next number for a printed vector's index. Nested vectors nest loops. */
    readonly nextLoop = (): number => this.loopCount++;

    readonly declareType = (name: string, text: string): void => {
        this.declarations.push(new Declaration(name, text, this.names.dependencies.get(name)));
    };
    /** Union operations are recursive C functions, generated once per layout on first use. */
    readonly unionHelper = (
        kind: UnionHelperKind,
        id: string,
        result: () => string,
        /** Given the function's own name, for a body that calls it. */
        generate: (body: Statement[], self: string) => void,
        parameter: () => string = () => this.names.type(id),
    ): string =>
        this.helper(
            kind,
            id,
            result,
            () => `${parameter()} value`,
            (body, self) => {
                generate(body, self);
                markUnusedParameters(body, ['value']);
            },
        );
    /** A helper generated for a native, keyed by a layout id, once per program. */
    readonly nativeHelper = (
        kind: string,
        key: string,
        result: () => string,
        parameters: () => string,
        generate: (body: Statement[]) => void,
    ): string => this.helper(kind, key, result, parameters, (body) => generate(body));
    /** Two-argument helpers (structural equality), generated once per layout on first use. */
    readonly pairHelper = (
        kind: string,
        id: string,
        generate: (body: Statement[]) => void,
    ): string =>
        this.helper(
            kind,
            id,
            () => '_Bool',
            () => `${this.names.type(id)} left, ${this.names.type(id)} right`,
            (body) => {
                generate(body);
                markUnusedParameters(body, ['left', 'right']);
            },
        );
    /** Vector operations are C functions generated once per vector layout on first use. */
    readonly vectorHelper = (
        kind: string,
        id: string,
        result: () => string,
        parameters: () => string,
        generate: (body: Statement[]) => void,
    ): string => this.helper(`vector_${kind}`, id, result, parameters, generate);

    /** The function `<kind>_<layout>`, made the first time it is asked for. */
    private helper(
        kind: string,
        id: string,
        result: () => string,
        parameters: () => string,
        generate: (body: Statement[], self: string) => void,
    ): string {
        const { refs, spelling, use } = this.names;
        const key = `${kind}:${id}`;
        const existing = this.made.get(key);
        if (existing) return use(existing);
        const name = `${kind}_${spelling(id)}`;
        // Before its body, which may call it.
        this.made.set(key, name);
        use(name);
        // The signature's types are the helper's, not its first caller's.
        refs.within(name, () => {
            const returned = result();
            const signature = `${returned}${returned.endsWith('*') ? '' : ' '}${name}(${parameters()})`;
            this.declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [];
            generate(body, name);
            this.helpers.push({ name, signature, body });
        });
        return name;
    }

    /** Everything reachable from the roots: functions and types alike, by recorded mention. */
    readonly retained = (): Set<string> =>
        reachableNames(this.names.refs.graph(this.names.dependencies), this.names.refs.roots);
    /** The unit, without what nothing reachable from `main` or a host export mentions. */
    readonly finish = (functions: TranslationUnit['functions']): TranslationUnit => {
        const live = this.retained();
        return {
            declarations: [
                ...this.declarations.slice(0, this.executableStart),
                ...this.auxTypes,
                ...this.declarations.slice(this.executableStart),
            ]
                .filter((d) => !(d instanceof Declaration) || live.has(d.name))
                .map(String),
            // The library's exported functions are unnamed: they are the roots themselves.
            functions: functions.filter((f) => f.name === undefined || live.has(f.name)),
        };
    };
}
