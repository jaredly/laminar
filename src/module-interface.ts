// The public surface of one checked module, as the modules that import it and the option types
// see it. It lives beside `module-check.ts` rather than in it, so that the front end can name the
// type without importing the checker.
import type { CheckedInterface } from './frontend/check.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { CheckedSchema } from './schema-shapes.ts';
import type { SourceUnit } from './sources.ts';

export type ModuleExport = {
    identity: string;
    kind: 'type' | 'value';
    constant: boolean;
    loc: number;
};

export type ModuleInterface = {
    effectInterfaceVersion: number;
    source: SourceUnit;
    exports: ReadonlyMap<string, ModuleExport>;
    /** Public paths that could not be published, with why. Only deferral leaves any. */
    poisoned: ReadonlyMap<string, Diagnostic>;
    checked: CheckedInterface;
    /** Type identities that publish a schema, with the identity of their `schema` member. */
    schemaMembers: ReadonlyMap<string, string>;
    /**
     * Each authorized type's checked shape, by canonical identity. This includes nested
     * private types, so an external artifact can inline the shape its owner published.
     */
    schemaShapes: ReadonlyMap<string, CheckedSchema>;
    /**
     * Canonical identities of the resources this module publishes. The package coordinator
     * authorizes these for the foreign boundary; no adapter symbol or path grants access.
     */
    resourceTypes: ReadonlySet<string>;
};

export type UnitBindings = {
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    constants: ReadonlySet<string>;
};
