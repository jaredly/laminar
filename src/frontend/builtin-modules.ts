// Public builtin spellings and their existing native identities. Runtime contracts remain
// in builtins.ts, independent of which names the source prelude makes visible.
import { bundledPlatformSelection } from '../compatibility-platform.ts';
import { isHostService } from '../host-services.ts';
import { runtimeImports, type RuntimeImport } from '../runtime-imports.ts';
import { builtinTypes } from './builtins.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import type { Scheme } from './types.ts';

export type BuiltinSourceEntry = { native: string } & (
    | { visibility: 'member'; owner: string; member: string }
    | { visibility: 'global' | 'intrinsic' | 'internal' | 'service' }
);

/**
 * Bundled compatibility operations that survive only as internal runtime plumbing: the
 * final-expression display and the backend runtime implementations. They are never
 * source-visible names. Stage 5 decides what display means and deletes this path.
 */
export const internalCompatibilityOperations: ReadonlySet<string> = new Set(['print', 'write']);

/** Whether a bundled compatibility binding must stay out of every source scope. */
export const isInternalCompatibilityOperation = (name: string): boolean =>
    internalCompatibilityOperations.has(name);

/** Every native must have an explicit source-visibility decision, including retained globals. */
export const builtinSourceInventory: readonly BuiltinSourceEntry[] = [
    { native: 'array', visibility: 'member', owner: 'Vector', member: 'array' },
    { native: 'size', visibility: 'member', owner: 'Vector', member: 'size' },
    { native: 'swapElements', visibility: 'member', owner: 'Vector', member: 'swapElements' },
    { native: 'slice', visibility: 'member', owner: 'Vector', member: 'slice' },
    { native: 'charList', visibility: 'member', owner: 'String', member: 'charList' },
    { native: 'charCode', visibility: 'member', owner: 'Char', member: 'code' },
    { native: 'charFromCode', visibility: 'member', owner: 'Char', member: 'fromCode' },
    { native: 'toFloat', visibility: 'member', owner: 'Float', member: 'fromInt' },
    { native: 'round', visibility: 'member', owner: 'Float', member: 'round' },
    { native: 'floor', visibility: 'member', owner: 'Float', member: 'floor' },
    { native: 'ceil', visibility: 'member', owner: 'Float', member: 'ceil' },
    { native: 'trunc', visibility: 'member', owner: 'Float', member: 'trunc' },
    { native: 'toInt', visibility: 'member', owner: 'Int', member: 'fromInteger' },
    { native: 'toU8', visibility: 'member', owner: 'U8', member: 'fromInteger' },
    { native: 'toU32', visibility: 'member', owner: 'U32', member: 'fromInteger' },
    { native: 'toU64', visibility: 'member', owner: 'U64', member: 'fromInteger' },
    { native: 'not', visibility: 'member', owner: 'Bool', member: 'not' },
    ...[
        '+',
        '-',
        '*',
        '/',
        '%',
        '~-',
        '==',
        '!=',
        '<',
        '>',
        '>=',
        '<=',
        '[]',
        '[::]',
        '[:push:]',
    ].map((native): BuiltinSourceEntry => ({ native, visibility: 'intrinsic' })),
    ...[
        // General-purpose operations.
        'dup',
        'fst',
        'panic',
        'assert',
        'assertEqual',
        'heapsize',
        // Polymorphic word operations retain their generic signatures.
        'bitAnd',
        'bitOr',
        'bitXor',
        'bitNot',
        'bitShiftLeft',
        'bitShiftRight',
        'bitRotateLeft',
        'bitRotateRight',
    ].map((native): BuiltinSourceEntry => ({ native, visibility: 'global' })),
    // Display-only plumbing for platformless final expressions. Deleted with the
    // compatibility display in Stage 5; never a source binding in the meantime.
    ...[...internalCompatibilityOperations].map(
        (native): BuiltinSourceEntry => ({ native, visibility: 'internal' }),
    ),
    // Compiler runtime-service templates. Only an explicit platform's runtimeServices slots
    // bind these names; they are never part of the default source prelude.
    ...[
        'spawn',
        'sleep',
        'chanNew',
        'chanSend',
        'chanRecv',
    ].map((native): BuiltinSourceEntry => ({ native, visibility: 'service' })),
];

/** Reject incomplete inventories and aliases that would silently overwrite one another. */
export function validateBuiltinSourceInventory(
    inventory: readonly BuiltinSourceEntry[] = builtinSourceInventory,
    imports: readonly RuntimeImport[] = runtimeImports,
): void {
    const targets = new Set(imports.map((entry) => entry.name));
    const classified = new Set<string>(),
        members = new Set<string>();
    for (const entry of inventory) {
        if (!targets.has(entry.native))
            throw new Error(`Unknown builtin native target: ${entry.native}`);
        if (classified.has(entry.native))
            throw new Error(`Duplicate builtin native classification: ${entry.native}`);
        classified.add(entry.native);
        if (entry.visibility !== 'member') continue;
        if (!isBuiltinTypeName(entry.owner) && !isPreludeTypeName(entry.owner))
            throw new Error(`Unknown builtin member owner: ${entry.owner}`);
        const name = `${entry.owner}.${entry.member}`;
        if (!/^[a-z_][a-zA-Z0-9_]*$/.test(entry.member))
            throw new Error(`Invalid builtin member name: ${name}`);
        if (members.has(name)) throw new Error(`Duplicate builtin member: ${name}`);
        members.add(name);
    }
    for (const target of targets)
        if (!classified.has(target)) throw new Error(`Unclassified builtin native: ${target}`);
}

/**
 * Qualified source bindings, with contracts derived from the same policy-aware authority as
 * legacy globals. Definition IDs remain native IDs, even when a public spelling changes.
 */
export function builtinMemberBindings(
    linearTypes = false,
): Map<string, { scheme: Scheme; definition: string }> {
    validateBuiltinSourceInventory();
    const schemes = builtinTypes(linearTypes);
    return new Map(
        builtinSourceInventory.flatMap((entry) =>
            entry.visibility === 'member'
                ? [
                      [
                          `${entry.owner}.${entry.member}`,
                          {
                              scheme: schemes.get(entry.native)!,
                              definition: `native/${entry.native}`,
                          },
                      ] as const,
                  ]
                : [],
        ),
    );
}

/** Source prelude: retained globals, protected syntax natives and qualified members. */
export function builtinSourceBindings(
    linearTypes = false,
    compatibility = true,
): Map<string, { scheme: Scheme; definition: string }> {
    const schemes = builtinTypes(linearTypes);
    return new Map([
        ...builtinSourceInventory.flatMap((entry) =>
            entry.visibility === 'member' ||
            entry.visibility === 'internal' ||
            entry.visibility === 'service' ||
            isHostService(entry.native)
                ? []
                : [
                      [
                          entry.native,
                          {
                              scheme: schemes.get(entry.native)!,
                              definition: `native/${entry.native}`,
                          },
                      ] as const,
                  ],
        ),
        ...builtinMemberBindings(linearTypes),
        ...(compatibility
            ? [...bundledPlatformSelection(linearTypes).bindings].filter(
                  ([name]) => !isInternalCompatibilityOperation(name),
              )
            : []),
    ]);
}

/** Old spellings are diagnostic hints only, never source bindings. */
export const movedBuiltinNames = new Map(
    builtinSourceInventory.flatMap((entry) =>
        entry.visibility === 'member'
            ? [[entry.native, `${entry.owner}.${entry.member}`] as const]
            : [],
    ),
);
