import { runtimeDefinition } from '@/src/runtime-services.ts';
import { verifyIR } from '@/src/verification.ts';
import { forwardedErrorCleanup } from '@/src/optimized-ir/errors.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingName } from '@/src/reporting.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import { decodeDeclarationIdentity, defaultSourceId } from '@/src/frontend/identity.ts';
import { outOfMemoryExitStatus, outOfMemoryPrefix } from '@/src/resource-limits.ts';
import { spellNominal } from '@/src/concrete-ir/layout-definitions.ts';
import {
    Declaration,
    References,
    reachableNames,
    typeDependencies,
} from '@/src/backend/reachable.ts';
import type {
    ConcreteProgram,
    ConcreteBlock,
    ConcreteLayout,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import { type Cell, type Data, type Leaf, type View } from './storage.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import {
    decodeLiteral,
    isEncodedChar,
    isEncodedInt,
    isEncodedWord,
    type IRPattern,
    type SlotRef,
    positions,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import type { LowerContext } from './lower/context.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { equalityFamily } from './lower/equality.ts';
import { storageFamily } from './lower/storage.ts';
import { ownershipFamily } from './lower/ownership.ts';
import { nativeFamily } from './lower/natives.ts';
import { wrapperFamily } from './lower/wrappers.ts';
import { printFamily } from './lower/print.ts';
import { unionFamily } from './lower/unions.ts';
import { vectorFamily } from './lower/vectors.ts';
import { cSyntax, identifier, type Statement, type TranslationUnit } from './syntax.ts';
import { Locals } from '@/src/backend/imperative/locals.ts';
import { derefText, isExpr, memberText, same, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, isScope, mapScope, visit } from '@/src/backend/imperative/statements.ts';
import { appendFunction, cBytes, stringRuntime, stringType } from './strings.ts';
import { intRuntime } from './numbers.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import { cChar, cScalar, cWord } from './syntax.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { importName, infixImports, requireImport, usesHost } from '@/src/runtime-imports.ts';
import { functionNames } from '@/src/backend/names.ts';
import { localNames, takesName } from '@/src/backend/local-names.ts';
import { layoutNames, unionTagNames } from '@/src/backend/type-names.ts';
import { CNames, importReserved, cScalars } from './names.ts';
import type { CBoundaryOptions } from '@/src/backend/boundary-plan.ts';

type Completion = (body: Statement[]) => void;
/**
 * `forwarded`: the lens is an existing runtime lens struct whose restoration is entirely its
 * own callback or direct write. `rest` is what must still run after it (argument backing,
 * block cleanup); a function may return the struct as is when `rest` emits nothing.
 */
type Lens = {
    view: View;
    finish: Completion;
    forwarded?: { expression: string; rest: Completion };
};
type Variable = { name: string; type: string; layout?: string };
const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-c', message);
};
/** -Wall -Werror rejects unread locals and parameters; mark exactly those as used. */
function suppressUnused(
    locals: Locals,
    body: Statement[],
    parameters: readonly string[],
): Statement[] {
    const used = locals.reads(body);
    const walk = (array: Statement[]): Statement[] =>
        array.flatMap((s): Statement[] => {
            if (Array.isArray(s)) return [walk(s)];
            if (isLocal(s) && s.kind === 'local' && !used.has(s.name))
                return [s, locals.template`(void)${s.name};`];
            if (isScope(s)) return [mapScope(s, (e) => e, walk)];
            return [s];
        });
    return [
        ...parameters.filter((n) => !used.has(n)).map((n) => locals.template`(void)${n};`),
        ...walk(body),
    ];
}
/** A host export: the program entry at `entry` becomes the public C function `symbol`. */
export type CExport = { symbol: string; entry: number };

/**
 * Lower to C. Without exports, the translation unit is a test program whose `main`
 * prints each entry's result. With exports, it is a library: each export is a public
 * function with a host ABI, described by the returned header, and there is no `main`.
 */
export function lowerC(
    program: ConcreteProgram,
    options: {
        exports?: readonly CExport[];
        optimize?: boolean;
        dispatch?: boolean;
        /** Stage-2 synchronous host boundary: generated wire marshalling and entry guards. */
        boundary?: CBoundaryOptions;
    } = {},
): TranslationUnit {
    if (verifyIR) verifyConcreteProgram(program);
    // Every import reaching C must be registered, implemented and available on the target.
    const imports = program.semantic.program.imports
        .map((i) => runtimeDefinition(program.semantic.program, i.definition))
        .filter((d) => d.startsWith('native/'));
    program.semantic.program.imports.forEach((entry) => {
        const definition = runtimeDefinition(program.semantic.program, entry.definition);
        if (definition.startsWith('native/'))
            requireImport(
                definition,
                'c',
                program.target,
                definitionOrigin(program.semantic.program, entry.definition),
            );
    });
    const layouts = new Map(program.layouts.map((l) => [l.id, l]));
    // Host export symbols are fixed by the caller; every other name avoids them.
    const packageNames = new CNames([
        ...(options.exports ?? []).map((e) => e.symbol),
        ...imports.flatMap((d) => importReserved[importName(d)] ?? []),
    ]);
    const codes = functionNames(program, packageNames);
    const { names, abis: abiNames } = layoutNames(program, packageNames, cScalars);
    const tags = unionTagNames(program, names, packageNames);
    // The constants are declared with their union's type, which a mention keeps.
    const tagValue = (id: string, n: number) => {
        if (trackTypeUses) use(names.get(id)!);
        return tags.get(id)![n]!;
    };
    // Each body's parameter and local names avoid every package name it can call.
    const naming = new Map(
        program.code.map((c) => [c.id, localNames(program, c, new CNames(packageNames.taken))]),
    );
    const declarationTypes = typeDependencies(program, names, abiNames);
    // Which functions and types each generated function mentions, recorded as lowering
    // mentions them (see References). Type declarations list their own dependencies, so they
    // are not recorded: `trackTypeUses` is off until the executable code starts.
    let trackTypeUses = false;
    const refs = new References();
    const use = <T extends string>(name: T): T => refs.use(name);
    const type = (id: string): string => {
        const union = boxedUnion(id);
        if (union !== undefined) return `${type(variant(union, 0).layout)} *`;
        const name = names.get(id)!;
        if (trackTypeUses) use(name);
        return name;
    };
    /** A type's name as part of another name, which is not a mention of the type. */
    const spelling = (id: string): string => refs.ignoring(() => type(id));
    const layout = (id: string): ConcreteLayout =>
        boxedUnion(id) !== undefined
            ? // A pointer, which nothing looks inside of: see `boxLayout`.
              { id, key: id, kind: 'bool', fields: [] }
            : layouts.get(id)!;
    /** The one case of a union with a single case, which a wrapper is. */
    const onlyCase = (id: string) =>
        layout(id).kind === 'union' && layout(id).fields.length === 1 ? variant(id, 0) : undefined;
    // Unit captures carry no information or ownership. Keep the concrete ABI and
    // verifier contract intact; reconstruct these values at the C boundary.
    const erasedEnvironment = (captures: readonly { layout: string }[]) =>
        !!options.optimize && captures.every((c) => layout(c.layout).kind === 'unit');
    const unit = program.layouts.find((l) => l.kind === 'unit')!;
    // Function bodies assemble expressions as trees for the shared passes. Package
    // text (declarations, signatures, helper bodies) needs no structure.
    let activeLocals: Locals | undefined;
    const cText = (strings: TemplateStringsArray, ...parts: unknown[]): string =>
        strings.reduce((s, piece, i) => s + (i ? String(parts[i - 1]) : '') + piece, '');
    const cc = (strings: TemplateStringsArray, ...parts: unknown[]): Expr =>
        activeLocals ? activeLocals.template(strings, ...parts) : cText(strings, ...parts);
    const joinCode = (parts: readonly unknown[], separator: string): Expr =>
        activeLocals ? activeLocals.join(parts, separator) : parts.join(separator);
    // Member names are syntax, even when a source local has the same spelling.
    const member = (name: string): Expr =>
        activeLocals ? activeLocals.literal(identifier(name)) : identifier(name);
    /** A constructor's tag, as text of a string. A nested wrapper's has dots, as in `G.R`. */
    const tagText = (name: string): Expr => {
        const text = reportingName(name);
        return activeLocals ? activeLocals.literal(text) : text;
    };
    /** `base.name` and `*operand`, parenthesizing only where binding requires it. */
    const dot = (base: Expr, name: string): Expr =>
        activeLocals
            ? activeLocals.access(base, '.', member(name))
            : memberText(base, '.', identifier(name));
    const star = (operand: Expr): Expr =>
        activeLocals ? activeLocals.deref(operand) : derefText(operand);
    const zero = (id: string): Expr => cc`(${type(id)}){0}`;
    const field = (expr: Expr, n: number): Expr => dot(expr, `item${n}`);
    /** Element layout of a vector layout. */
    const element = (id: string): string => {
        const f = layout(id).fields[0];
        return f?.kind === 'pointer' && f.layout
            ? f.layout
            : unsupported('Malformed vector layout');
    };
    // waitKey and random need POSIX headers, which -std=c11 hides unless asked for.
    const usesImport = (name: string) => imports.some((d) => importName(d) === name);
    const declarations: (string | Declaration)[] = [
        ...(usesImport('waitKey') || usesImport('random')
            ? ['#define _POSIX_C_SOURCE 200809L']
            : []),
        ...(options.boundary
            ? [
                  ...options.boundary.headers.map((header) => `#include "${header}"`),
                  '#include <string.h>',
                  // List arrays and recursive nodes hold structs and doubles, so `bytes` must be
                  // aligned for any wire element. Other boundaries keep the byte-aligned declaration.
                  ...(options.boundary.aggregates.some(
                      (entry) =>
                          entry.kind === 'list' ||
                          ((entry.kind === 'record' || entry.kind === 'union') && entry.recursive),
                  )
                      ? [
                            '#include <stddef.h>',
                            'typedef struct lm_arena_block { struct lm_arena_block *previous; _Alignas(max_align_t) unsigned char bytes[]; } lm_arena_block;',
                        ]
                      : [
                            'typedef struct lm_arena_block { struct lm_arena_block *previous; unsigned char bytes[]; } lm_arena_block;',
                        ]),
                  'typedef struct { lm_arena_block *last; size_t length; } lm_arena;',
                  'enum { LM_CONV_OK = 0, LM_CONV_INVALID = 1, LM_CONV_ALLOC = 2 };',
                  // Platform unions 04: the deepest nesting of recursive values a conversion
                  // accepts (see `LM_WIRE_MAX_DEPTH` in the generator).
                  ...(options.boundary.aggregates.some(
                      (entry) =>
                          (entry.kind === 'record' || entry.kind === 'union') && entry.recursive,
                  )
                      ? [`#define LM_WIRE_MAX_DEPTH ${LM_WIRE_MAX_DEPTH}u`]
                      : []),
              ]
            : []),
        '#include <stdio.h>',
        '#include <stdlib.h>',
        '#include <math.h>',
        '#include <stdint.h>',
        '#include <stdbool.h>',
        '#include <errno.h>',
        ...(usesImport('waitKey')
            ? ['#include <poll.h>', '#include <termios.h>', '#include <unistd.h>']
            : []),
        ...(usesImport('random') ? ['#include <time.h>'] : []),
    ];
    const declareType = (name: string, text: string) =>
        declarations.push(new Declaration(name, text, declarationTypes.get(name)));
    /** How a host passes each scalar the C ABI takes by value. */
    const byValue = {
        i64: 'int64_t',
        char: 'uint32_t',
        f64: 'double',
        u8: 'uint8_t',
        u32: 'uint32_t',
        u64: 'uint64_t',
        bool: '_Bool',
    } as const;
    /** Everything reachable from the roots: functions and types alike, by recorded mention. */
    const retained = () => reachableNames(refs.graph(declarationTypes), refs.roots);
    /** Struct types generated while lowering bodies (lens backing, restoration contexts). They
     * are printed with the other types, not among the prototypes. */
    const auxTypes: Declaration[] = [];
    let executableStart = 0;
    const retainedDeclarations = (): string[] => {
        const live = retained();
        return [
            ...declarations.slice(0, executableStart),
            ...auxTypes,
            ...declarations.slice(executableStart),
        ]
            .filter((d) => !(d instanceof Declaration) || live.has(d.name))
            .map(String);
    };
    /** Functions that nothing reachable from `main` or a host export mentions are dropped. */
    const retainedFunctions = (all: TranslationUnit['functions']) => {
        const live = retained();
        // The library's exported functions are unnamed: they are the roots themselves.
        return all.filter((f) => f.name === undefined || live.has(f.name));
    };
    const strings = program.layouts.some((l) => l.kind === 'string');
    const runtime = strings ? stringRuntime() : undefined;
    if (runtime) declarations.push('#include <string.h>', ...runtime.types);
    for (const l of program.layouts)
        if (l.kind === 'string')
            declareType(type(l.id), cText`typedef ${stringType} *${type(l.id)};`);
        else if (!isScalarStorage(l.kind))
            declareType(type(l.id), cText`typedef struct ${type(l.id)} ${type(l.id)};`);
    // A call that may throw returns its result or its error, and which of the two it is.
    const abiOf = (id: string) => program.abis.find((a) => a.id === id)!;
    const outcomes = new Map<string, { name: string; result: string; error: string }>();
    const outcomeKey = (abi: { result: string; error?: string }) =>
        cText`${abi.result}>${abi.error}`;
    for (const a of program.abis) {
        if (!a.error) continue;
        const key = outcomeKey(a);
        if (!outcomes.has(key)) {
            const name = packageNames.unique(cText`Outcome${outcomes.size}`);
            outcomes.set(key, { name, result: a.result, error: a.error });
            declarationTypes.set(name, [names.get(a.result)!, names.get(a.error)!]);
            declareType(name, cText`typedef struct ${name} ${name};`);
        }
        declarationTypes.get(abiNames.get(a.id)!)!.push(outcomes.get(key)!.name);
    }
    /** The C type a function with this ABI returns. */
    const returns = (abi: { result: string; error?: string }): string => {
        if (!abi.error) return type(abi.result);
        const { name } = outcomes.get(outcomeKey(abi))!;
        if (trackTypeUses) use(name);
        return name;
    };
    /** What a function with this ABI returns when it does not throw. */
    const returning = (abi: { result: string; error?: string }, value: Expr): Expr =>
        abi.error ? cc`(${returns(abi)}){.as.ok = ${value}}` : value;
    for (const a of program.abis)
        declareType(
            abiNames.get(a.id)!,
            cText`typedef ${a.error ? outcomes.get(outcomeKey(a))!.name : type(a.result)} (*${abiNames.get(a.id)})(void *${a.arguments.map((id) => `, ${type(id)}`).join('')});`,
        );
    for (const l of program.layouts)
        if (l.kind === 'union') {
            declareType(
                type(l.id),
                cText`enum { ${l.fields.map((_, n) => `${tagValue(l.id, n)} = ${n}`).join(', ')} };`,
            );
            // Tagged union; boxed variants hold an owned heap payload.
            const variants = l.fields.map((f, n) =>
                f.kind === 'value'
                    ? cc`${type(f.layout)} v${n};`
                    : f.kind === 'pointer' && f.layout
                      ? cc`${type(f.layout)} *v${n};`
                      : unsupported('Union variant requires data storage'),
            );
            declareType(
                type(l.id),
                cText`struct ${type(l.id)} { uint32_t tag; union { ${variants.join(' ')} } as; };`,
            );
        } else if (l.kind === 'vector') {
            // Owned element buffer; the struct itself moves by value.
            declareType(
                type(l.id),
                cText`struct ${type(l.id)} { ${type(element(l.id))} *elements; size_t length; size_t capacity; };`,
            );
        } else if (!isScalarStorage(l.kind)) {
            declareType(
                type(l.id),
                cText`struct ${type(l.id)} { ${l.fields.map((f) => (f.kind === 'value' ? cc`${type(f.layout)} ${member(f.name)};` : f.kind === 'pointer' ? cc`${f.layout ? type(f.layout) : 'void'} *${member(f.name)};` : f.kind === 'tag' ? cc`uint32_t ${member(f.name)};` : cc`${abiNames.get(f.abi)} ${member(f.name)};`)).join(' ') || 'unsigned char inhabitant;'} };`,
            );
        }
    // Complete only now, after everything they hold by value.
    for (const { name, result, error } of outcomes.values())
        declareType(
            name,
            cText`struct ${name} { bool failed; union { ${type(result)} ok; ${type(error)} error; } as; };`,
        );
    // Everything below is retained executable code or its auxiliary declarations.
    // Type uses are conservative roots, including declarations later simplified away.
    trackTypeUses = true;
    executableStart = declarations.length;
    const signature = (c: ConcreteProgram['code'][number]) =>
        cText`${returns(abiOf(c.abi))} ${codes.get(c.id)}(void *environment${c.parameters.map((p, i) => `, ${type(p.layout)} ${naming.get(c.id)!.parameterNames[i]}`).join('')})`;
    // The allocation counter is a package symbol: only code that mentions it keeps it.
    declarations.push(
        new Declaration('live_contexts', 'static size_t live_contexts = 0;'),
        new Declaration(
            'laminar_out_of_memory',
            'void laminar_out_of_memory(const char *operation);',
        ),
        new Declaration('allocate_context', 'void *allocate_context(size_t size);'),
        new Declaration('release_context', 'void release_context(void *context);'),
        new Declaration('retain_context', 'void retain_context(void *context);'),
        new Declaration('unique_context', '_Bool unique_context(void *context);'),
        new Declaration(
            'reuse_context',
            'void *reuse_context(void *context, size_t held, size_t size);',
        ),
        ...(runtime?.functions.map((f) => new Declaration(f.name, f.signature + ';')) ?? []),
    );
    // A prototype's types belong to its function: nothing keeps them if the function goes.
    program.code.forEach((c) =>
        refs.within(codes.get(c.id)!, () =>
            declarations.push(new Declaration(codes.get(c.id)!, signature(c) + ';')),
        ),
    );
    const helpers: TranslationUnit['functions'] = [];
    let helperCounter = 0;
    const backingTypes = new Map<string, string>();
    const disposers = new Map(
        program.wrappers.filter((w) => w.kind === 'dispose').map((w, i) => [w.id, `dispose${i}`]),
    );
    // The shared context for the families in `lower/`. Entries defined further down are
    // forwarded lazily: a family only calls them once lowering reaches its use, after they exist.
    const unionHelpers = new Map<string, string>();
    const ctx: LowerContext = {
        use,
        spelling,
        type,
        element,
        cc,
        cText,
        zero,
        refs,
        declarations,
        helpers,
        usesImport,
        drop: (data, body) => drop(data, body),
        duplicate: (expr, id) => duplicate(expr, id),
        field,
        joinCode,
        layout,
        layouts,
        payload: (expr, id, n) => payload(expr, id, n),
        tagValue,
        unit,
        star,
        onlyCase,
        variantField: (expr, n) => variantField(expr, n),
        tagOf: (id, name) => tagOf(id, name),
        unionHelpers,
        get activeLocals() {
            return activeLocals;
        },
        member,
        returning,
        auxTypes,
        disposers,
        get storage() {
            return storage;
        },
        read: (data, id) => read(data, id),
        endpoint: (id, which) => endpoint(id, which),
        incoming: (expression, id) => incoming(expression, id),
        flush: (expression, id, data, body) => flush(expression, id, data, body),
        slices: usesImport('slice'),
        vectorHelper: (kind, id, result, parameters, generate) =>
            vectorHelper(kind, id, result, parameters, generate),
        vectorSlice: (id) => vectorSlice(id),
        swapElements: (id, result) => swapElements(id, result),
        vectorPush: (id) => vectorPush(id),
        vectorArray: (id) => vectorArray(id),
        vectorAt: (id) => vectorAt(id),
        pairHelper: (kind, id, generate) => pairHelper(kind, id, generate),
        isDirect: (kind) => isDirect(kind),
        equalValues: (left, right, id) => equalValues(left, right, id),
        simpleNative: (op, args, result, parameters) => simpleNative(op, args, result, parameters),
        variant: (id, n) => variant(id, n),
        unsupported,
        imports,
        tagText,
        unionHelper: (kind, id, result, generate, parameter) =>
            unionHelper(kind, id, result, generate, parameter),
        dot,
        program,
        packageNames,
        codes,
        returns,
        boundary: options.boundary,
    };
    const { unionHelper, converted } = unionFamily(ctx);
    let raisedCounter = 0;
    const variant = (id: string, n: number) => {
        const f = layout(id).fields[n]!;
        if (f.kind === 'code' || !f.layout)
            return unsupported('Union variant requires data storage');
        return { boxed: f.kind === 'pointer', layout: f.layout, name: f.name };
    };
    const tagOf = (id: string, name: string): number => {
        const n = layout(id).fields.findIndex((f) => f.name === name);
        return n < 0 ? unsupported(cText`Constructor ${name} is absent from its union layout`) : n;
    };
    /** Payload of variant `n`, read through its box when the variant is boxed. */
    const variantField = (expr: Expr, n: number): Expr => dot(dot(expr, 'as'), `v${n}`);
    const payload = (expr: Expr, id: string, n: number): Expr =>
        variant(id, n).boxed ? star(variantField(expr, n)) : variantField(expr, n);
    const { storage, read, endpoint, noFinish, sumParts, sumValue, sumWriteBack, incoming, flush } =
        storageFamily(ctx);
    const { duplicate, reaches, shareValue, drop } = ownershipFamily(ctx);
    const { vectorHelper, vectorSlice, swapElements, vectorPush, vectorArray, vectorAt } =
        vectorFamily(ctx);
    const { pairHelper, isDirect, equalValues } = equalityFamily(ctx);
    const { print } = printFamily(ctx);
    const { simpleNative } = nativeFamily(ctx);
    const {
        resultAdapters,
        takesEnvironment,
        wrapperFunction,
        emitBoundaryExport,
        boundaryHelpers,
        nativeCodes,
    } = wrapperFamily(ctx);
    const functions: TranslationUnit['functions'] = program.code.map((c) =>
        refs.within(codes.get(c.id)!, () => {
            // A value nothing reads is never spelled, so it mentions no types.
            const values = new Map<string, Expr | (() => Expr)>(),
                lenses = new Map<string, Lens>(),
                places = new Map<string, View>();
            const locals = new Locals(cSyntax);
            activeLocals = locals;
            let counter = 0,
                contexts = 0;
            const fresh = () => locals.reference(`v${counter++}`);
            const { parameterNames: sources, bindingName, versionName, hint } = naming.get(c.id)!;
            const parameterNames = ['environment', ...sources];
            parameterNames.forEach((n) => locals.reference(n));
            const variables: Variable[] = c.parameters.map((p, i) => ({
                name: sources[i]!,
                type: type(p.layout),
            }));
            const lensSlots = new Map<string, SlotRef>();
            const own = abiOf(c.abi);
            /** Where an error goes: the nearest `try` being lowered, or out of the function. */
            type Handler = {
                label: string;
                error: string;
                layout: string;
                forwarding: readonly import('@/src/optimized-ir/errors.ts').ErrorRoute[];
                /** Each way into the handler, with the storage it arrives with. */
                edges: {
                    nested: Statement[];
                    state: Map<Cell, Data>;
                    lenses: Map<string, Lens>[];
                }[];
            };
            const handlers: Handler[] = [];
            /** Owned lenses this function was handed, by place, until it ends or moves them. */
            const held = new Map<string, Lens>();
            const source = program.semantic.program.units
                .find((u) => u.id === c.unit)
                ?.functions.find((f) => f.id === c.function);
            const ownsParameter = (n: number): boolean => {
                const argument = source?.type.args[n];
                return argument?.tag === 'flow' && !!argument.owned;
            };
            /** The layout of each local `declare` made, by name. */
            const declaredLayouts = new Map<string, string>();
            /** Mention the types of the declarations that survive in `body`. */
            const mentionDeclared = <T extends Statement[]>(body: T): T => {
                visit(body, (s) => {
                    const id =
                        isLocal(s) && s.kind === 'local' ? declaredLayouts.get(s.name) : undefined;
                    if (id !== undefined) type(id);
                });
                return body;
            };
            const declare = (
                id: string,
                expression: Expr,
                body: Statement[],
                name = fresh(),
                options: { pure?: boolean; inline?: boolean; effect?: boolean } = {},
            ): string => {
                // A declaration the passes prune mentions nothing: `mentionDeclared` records the
                // types of those that survive.
                declaredLayouts.set(name, id);
                const [declaredType, zeroed] = refs.ignoring(() => [type(id), zero(id)] as const);
                variables.push({ name, type: declaredType, layout: id });
                const zeroInitial = same(expression, zeroed);
                body.push(
                    locals.declaration(name, declaredType, expression, {
                        ...options,
                        // A zero value nothing reads or writes has no purpose.
                        pure: options.pure || zeroInitial,
                        zeroInitial,
                    }),
                );
                return name;
            };
            /** A local that raw statements write through or address: never substituted or pruned. */
            const cell = (
                name: string,
                ctype: string,
                init: Expr | undefined,
                body: Statement[],
            ) => {
                variables.push({ name, type: ctype });
                body.push(locals.declaration(name, ctype, init));
                locals.mutable(name);
                return name;
            };
            const setup: Statement[] = [];
            /** Storage cells that are a focus view over its owner's own storage. */
            const inPlaceCells = new Set<Cell>();
            /** The live leaf an in-place field had before a move emptied it, by cell and path. */
            const homes = new Map<Cell, Map<string, Data>>();
            const rememberHome = (view: View) => {
                if (Array.isArray(view) || !inPlaceCells.has(view.cell)) return;
                const leaf = storage.get(view);
                if (Array.isArray(leaf) || !leaf.address) return;
                const at = homes.get(view.cell) ?? new Map<string, Data>();
                at.set(JSON.stringify(view.path), leaf);
                homes.set(view.cell, at);
            };
            const home = (view: View): Data | undefined =>
                Array.isArray(view)
                    ? undefined
                    : homes.get(view.cell)?.get(JSON.stringify(view.path));
            /** An lvalue for the storage behind an address. */
            const through = (leaf: Leaf): Expr => leaf.lvalue ?? star(leaf.address!);
            /** Store each payload field that no longer reads its own live storage. */
            const writeBack = (before: Data, after: Data, id: string, body: Statement[]) => {
                if (Array.isArray(before) || !before.address) return;
                if (!Array.isArray(after) && same(after.address, before.address)) return;
                const items = layout(id).fields.filter((f) => f.name.startsWith('item'));
                if (layout(id).kind !== 'record' || !items.length) {
                    body.push(cc`${through(before)} = ${read(after, id)};`);
                    return;
                }
                const from = storage.parts(before),
                    to = storage.parts(after);
                items.forEach((f, n) =>
                    writeBack(from[n]!, to[n]!, (f as { layout: string }).layout, body),
                );
            };
            const bind = (
                p: IRPattern,
                data: Data,
                body: Statement[] = setup,
                /** The value may be shared, so a box is emptied only if nothing else holds it. */
                dynamic = false,
            ) => {
                if (p.kind === 'bind') places.set(p.slot.place, storage.own(data));
                else if (p.kind === 'tuple')
                    p.items.forEach((p, i) => bind(p, storage.parts(data)[i]!, body, dynamic));
                else if (p.kind === 'constructor') {
                    if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
                    const n = tagOf(data.layout, p.name),
                        v = variant(data.layout, n);
                    // The case already selected this variant; take its payload and free the box.
                    let contents: Data = {
                        expression: payload(data.expression, data.layout, n),
                        layout: v.layout,
                    };
                    if (v.boxed) {
                        const taken =
                            dynamic && reaches(v.layout)
                                ? cc`(${use('unique_context')}(${variantField(data.expression, n)}) ? ${contents.expression} : ${shareValue(contents.expression, v.layout)})`
                                : contents.expression;
                        contents = {
                            expression: declare(v.layout, taken, body),
                            layout: v.layout,
                        };
                        body.push(
                            cc`${use('release_context')}(${variantField(data.expression, n)});`,
                        );
                    }
                    if (p.items.length === 1) bind(p.items[0]!, contents, body, dynamic);
                    else
                        p.items.forEach((item, k) =>
                            bind(item, storage.parts(contents)[k]!, body, dynamic),
                        );
                } else if (p.kind === 'drop' || p.kind === 'literal') drop(data, body);
            };
            /** A copy of what `data` holds now, which later writes to its storage leave alone. */
            const copied = (data: Data, body: Statement[]): Data =>
                Array.isArray(data)
                    ? data.map((d) => copied(d, body))
                    : data.address
                      ? {
                            expression: declare(data.layout, data.expression, body),
                            layout: data.layout,
                        }
                      : data;
            /** What a focus arm borrows at one position, and what ending the focus leaves there. */
            type Opened = {
                view: Data;
                /** The position's new value, in the layout `to`, from the view's final contents. */
                close: (view: Data, to: string, body: Statement[]) => Data;
            };
            const nothing = (): Data => ({ expression: zero(unit.id), layout: unit.id });
            const fieldLayout = (id: string, n: number): string =>
                (layout(id).fields[n] as { layout: string }).layout;
            /**
             * Leave `after` where `before` was opened in place. What has an address is written
             * through it, and the answer is `before` itself unless some part has none.
             */
            const settle = (before: Data, after: Data, body: Statement[]): Data => {
                if (before === after) return before;
                if (Array.isArray(before)) {
                    const parts = storage.parts(after);
                    const settled = before.map((d, n) => settle(d, parts[n]!, body));
                    return settled.every((d, n) => d === before[n]) ? before : settled;
                }
                if (!before.address) return after;
                writeBack(before, after, before.layout, body);
                return before;
            };
            /**
             * Open the value `data`, of layout `from`, along a focus pattern. In place, the
             * view is `data`'s own storage, and closing answers `data` itself unless some
             * changed part has no address, so an untouched owner is never written. Otherwise
             * the view is a copy, and closing builds the new value. `matched` is a copy of
             * `data` the match already made, good for finding its box.
             */
            const open = (
                p: IRPattern,
                data: Data,
                from: string,
                body: Statement[],
                inPlace: boolean,
                matched?: Expr,
            ): Opened => {
                const held = (): Data => (inPlace ? data : copied(data, body));
                if (p.kind === 'drop') {
                    return {
                        view: held(),
                        close: (view, _, output) => (inPlace ? settle(data, view, output) : view),
                    };
                }
                // What matched a literal is not part of the view, and goes back as it was.
                if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) {
                    const kept = held();
                    return { view: nothing(), close: () => kept };
                }
                if (p.kind === 'tuple') {
                    const parts = storage.parts(data);
                    const items = p.items.map((q, n) =>
                        open(q, parts[n]!, fieldLayout(from, n), body, inPlace),
                    );
                    return {
                        view: items.map((o) => o.view),
                        close: (view, to, output) => {
                            const views = storage.parts(view);
                            const closed = items.map((o, n) =>
                                o.close(views[n]!, fieldLayout(to, n), output),
                            );
                            return inPlace && closed.every((c, n) => c === parts[n])
                                ? data
                                : closed;
                        },
                    };
                }
                if (p.kind !== 'constructor') return unsupported('Unknown focus pattern');
                const n = tagOf(from, p.name),
                    v = variant(from, n);
                if (!Array.isArray(data) && data.scattered)
                    return openScattered(p, data, from, n, body);
                const whole =
                    matched ??
                    (!Array.isArray(data) && data.layout === from
                        ? data.expression
                        : declare(from, read(data, from), body));
                let contents: Leaf = { expression: payload(whole, from, n), layout: v.layout };
                let box: string | undefined;
                if (v.boxed) {
                    box = cell(fresh(), `${type(v.layout)} *`, variantField(whole, n), body);
                    contents = {
                        expression: cc`(*${box})`,
                        layout: v.layout,
                        ...(inPlace ? { address: box, heap: true } : {}),
                    };
                } else if (inPlace && !Array.isArray(data) && data.address) {
                    const place = variantField(star(data.address), n);
                    contents = {
                        expression: place,
                        layout: v.layout,
                        address: cc`&${place}`,
                        lvalue: place,
                        ...(data.heap ? { heap: true } : {}),
                    };
                }
                if (p.items.length && !inPlace)
                    contents = {
                        expression: declare(v.layout, contents.expression, body),
                        layout: v.layout,
                    };
                const parts: Data[] =
                    p.items.length === 1
                        ? [contents]
                        : p.items.length
                          ? storage.parts(contents)
                          : [];
                const items = p.items.map((q, k) =>
                    open(
                        q,
                        parts[k]!,
                        p.items.length === 1 ? v.layout : fieldLayout(v.layout, k),
                        body,
                        inPlace,
                    ),
                );
                return {
                    view:
                        items.length === 1
                            ? items[0]!.view
                            : items.length
                              ? items.map((o) => o.view)
                              : nothing(),
                    close: (view, to, output) => {
                        const m = tagOf(to, p.name),
                            w = variant(to, m);
                        const views = items.length > 1 ? storage.parts(view) : [view];
                        const closed = items.map((o, k) =>
                            o.close(
                                views[k]!,
                                items.length === 1 ? w.layout : fieldLayout(w.layout, k),
                                output,
                            ),
                        );
                        if (inPlace && closed.every((c, k) => c === parts[k])) return data;
                        let made: Expr = !closed.length
                            ? zero(w.layout)
                            : read(closed.length === 1 ? closed[0]! : closed, w.layout);
                        // The view is made of copies, so the new payload may go in the old
                        // box, which has a single owner and is not read again.
                        let kept = false;
                        if (w.boxed) {
                            const size = cText`sizeof(${type(w.layout)})`;
                            const into =
                                box !== undefined && w.layout === v.layout
                                    ? box
                                    : cell(
                                          fresh(),
                                          `${type(w.layout)} *`,
                                          box === undefined
                                              ? cc`${use('allocate_context')}(${size})`
                                              : cc`${use('reuse_context')}(${box}, sizeof *${box}, ${size})`,
                                          output,
                                      );
                            kept = box !== undefined;
                            output.push(cc`*${into} = ${made};`);
                            made = into;
                        }
                        const result = declare(
                            to,
                            cc`(${type(to)}){.tag=${tagValue(to, m)}, .as.v${m}=${made}}`,
                            output,
                        );
                        if (box !== undefined && !kept)
                            output.push(cc`${use('release_context')}(${box});`);
                        return { expression: result, layout: to };
                    },
                };
            };
            /**
             * A scattered lens already is a pointer to each field, so its view is those
             * pointers, and the lens itself is what the owner goes on holding.
             */
            const openScattered = (
                p: IRPattern & { kind: 'constructor' },
                data: Leaf,
                from: string,
                n: number,
                body: Statement[],
            ): Opened => {
                const { lens, layout: lensLayout } = data.scattered!;
                const pointers = sumParts(lensLayout)!
                    .pointers.filter((q) => q.variant === n)
                    .sort((a, b) => a.index - b.index);
                const leaf = (q: (typeof pointers)[number]): Leaf => ({
                    expression: star(dot(lens, q.name)),
                    layout: q.layout,
                    address: dot(lens, q.name),
                    heap: true,
                });
                const contents: Data = !pointers.length
                    ? { expression: zero(variant(from, n).layout), layout: variant(from, n).layout }
                    : pointers[0]!.name.includes('_')
                      ? pointers.map(leaf)
                      : leaf(pointers[0]!);
                const parts: Data[] =
                    p.items.length === 1
                        ? [contents]
                        : p.items.length
                          ? storage.parts(contents)
                          : [];
                const held = variant(from, n).layout;
                const layoutOf = (k: number) =>
                    p.items.length === 1 ? held : fieldLayout(held, k);
                // Each field is storage the lens points at, whatever the pattern does inside it.
                const items = p.items.map((q, k) => open(q, parts[k]!, layoutOf(k), body, true));
                return {
                    view:
                        items.length === 1
                            ? items[0]!.view
                            : items.length
                              ? items.map((o) => o.view)
                              : nothing(),
                    close: (view, _, output) => {
                        const views = items.length > 1 ? storage.parts(view) : [view];
                        items.forEach((o, k) => {
                            const closed = o.close(views[k]!, layoutOf(k), output);
                            // A part with no address of its own is made of parts that have one.
                            if (closed !== parts[k]) settle(parts[k]!, closed, output);
                        });
                        return data;
                    },
                };
            };
            /**
             * Lend a focus arm its view. Ending the arm's loan on it puts the owner back and
             * ends the owner's lens.
             */
            const enterFocus = (
                i: { value: string },
                arm: {
                    pattern: IRPattern;
                    place: string;
                    loan: string;
                    form: 'in-place' | 'rebuild';
                },
                subject: Expr,
                body: Statement[],
            ): void => {
                const owner = lenses.get(i.value)!,
                    lensLayout = outputLayouts.get(i.value)!;
                const from = endpoint(lensLayout, 'read'),
                    to = endpoint(lensLayout, 'replacement');
                const held = storage.get(owner.view),
                    inPlace = arm.form === 'in-place';
                // The match already has the owner's header; a rebuild opens all of that copy.
                const matched = !Array.isArray(held) && !held.scattered ? subject : undefined;
                const opened = open(
                    arm.pattern,
                    !inPlace && matched !== undefined
                        ? { expression: matched, layout: from }
                        : held,
                    from,
                    body,
                    inPlace,
                    matched,
                );
                const view = storage.own(opened.view);
                // A write into an in-place view reaches the owner's storage where it happens.
                if (inPlace && !Array.isArray(view)) inPlaceCells.add(view.cell);
                places.set(arm.place, view);
                loans.set(arm.loan, {
                    view,
                    finish: (output) => {
                        storage.put(owner.view, opened.close(storage.get(view), to, output));
                        // The view is gone with the focus, so no join has to carry it.
                        storage.put(view, nothing());
                        owner.finish(output);
                    },
                });
            };
            const parameters: { expression: string; layout: string; view: View }[] = [];
            // Incoming lenses as passed, so a call that needs the same lens can forward one.
            const physicalLenses: { expression: string; layout: string; data: Data }[] = [];
            c.parameters.forEach((p, i) => {
                // An owned lens is not written back for the caller: it ends here, or moves on.
                if (p.lensPlace && ownsParameter(i)) return;
                if (p.lensPlace) {
                    const view = incoming(sources[i]!, p.layout);
                    places.set(p.lensPlace, view);
                    parameters.push({ expression: sources[i]!, layout: p.layout, view });
                    physicalLenses.push({
                        expression: sources[i]!,
                        layout: p.layout,
                        data: storage.get(view),
                    });
                } else
                    bind(p.pattern, { expression: sources[i]!, layout: p.layout }, undefined, true);
            });
            const flushParameters = (body: Statement[]) =>
                parameters.forEach((p) => flush(p.expression, p.layout, storage.get(p.view), body));
            const ref = (s: SlotRef) =>
                storage.project(
                    places.get(s.place) ?? unsupported('Unavailable C place'),
                    positions(s.path),
                );
            const spelled = (v: Expr | (() => Expr) | undefined): Expr | undefined =>
                typeof v === 'function' ? v() : v;
            const value = (id: string): Expr =>
                spelled(values.get(id)) ?? unsupported('Indirect/function value requires phase 6');
            // A lens needs no restoration when every endpoint is a plain read pointer.
            const homogeneous = (id: string): boolean => {
                const l = layout(id);
                if (l.fields.some((f) => f.name === 'replacement')) return false;
                if (l.fields.some((f) => f.name === 'read')) return true;
                return l.fields
                    .filter((f) => f.name.startsWith('item'))
                    .every((f) => f.kind === 'value' && homogeneous(f.layout));
            };
            /** Both denote the same live storage at every endpoint. Equal values are not enough. */
            const sameStorage = (a: Data, b: Data): boolean => {
                if (
                    !Array.isArray(a) &&
                    !Array.isArray(b) &&
                    a.layout === b.layout &&
                    a.address &&
                    same(a.address, b.address)
                )
                    return true;
                if (!Array.isArray(a) && !Array.isArray(b)) return false;
                const left = storage.parts(a),
                    right = storage.parts(b);
                return (
                    left.length === right.length && left.every((d, n) => sameStorage(d, right[n]!))
                );
            };
            /**
             * A lens as a heap-allocated runtime lens struct: a context holding the frame locals
             * its restoration reads, and a function that runs `lens.finish` (and, for the
             * function's own result, the incoming lenses' write-back).
             */
            const closureLens = (
                lens: Lens,
                layoutId: string,
                body: Statement[],
                flush: boolean,
            ): string => {
                const h = helperCounter++,
                    context = `Restore${h}`,
                    restore = `restore${h}`;
                // The context's local here; a function that moves lenses can build several.
                const ctx = contexts++ ? `moved_context${h}` : 'ctx';
                // This body hands out the restoration function and its context.
                use(context);
                use(restore);
                const candidates = [...variables];
                const contextFields: string[] = [];
                const initial: Statement[] = [];
                const build = (view: View, id: string, path: string): Expr => {
                    const scattered = sumParts(id);
                    if (scattered) {
                        // The focus is a union copy in the context; each field pointer addresses
                        // the matching member of that copy (valid whichever constructor it holds).
                        const r = `focus${path}`;
                        contextFields.push(cText`${type(scattered.union)} ${r};`);
                        initial.push(
                            cc`${ctx}->${r} = ${read(storage.get(view), scattered.union)};`,
                        );
                        return cc`(${type(id)}){.tag=${ctx}->${r}.tag, ${joinCode(
                            scattered.pointers.map(
                                (p) =>
                                    cc`.${member(p.name)}=&${ctx}->${r}.as.v${p.variant}${p.name.includes('_') ? cc`.item${p.index}` : ''}`,
                            ),
                            ', ',
                        )}}`;
                    }
                    const l = layout(id),
                        input = l.fields.find((f) => f.name === 'read');
                    if (input?.kind === 'pointer' && input.layout) {
                        const r = `focus${path}`,
                            output = l.fields.find((f) => f.name === 'replacement');
                        contextFields.push(cText`${type(input.layout)} ${r};`);
                        initial.push(cc`${ctx}->${r} = ${read(storage.get(view), input.layout)};`);
                        if (output?.kind === 'pointer' && output.layout)
                            contextFields.push(cText`${type(output.layout)} ${r}out;`);
                        return cc`(${type(id)}){.read=&${ctx}->${r}${output ? cc`, .replacement=&${ctx}->${r}out` : ''}}`;
                    }
                    return cc`(${type(id)}){${
                        joinCode(
                            l.fields
                                .filter((f) => f.name.startsWith('item'))
                                .map(
                                    (f, i) =>
                                        cc`.${member(f.name)}=${build(storage.project(view, [i]), (f as { layout: string }).layout, path + '_' + i)}`,
                                ),
                            ', ',
                        ) || '0'
                    }}`;
                };
                const resultExpression = build(lens.view, layoutId, '');
                const replacement = endpoint(layoutId, 'replacement');
                const saved = storage.snapshot();
                storage.put(lens.view, { expression: 'replacement', layout: replacement });
                const cleanup: Statement[] = [];
                lens.finish(cleanup);
                if (flush) flushParameters(cleanup);
                storage.reset(saved);
                // Only frame locals referenced by cleanup survive in the heap context.
                // Cleanup's own declarations were created after the candidate snapshot.
                const references = locals.reads(cleanup);
                visit(cleanup, (s) => {
                    if (isLocal(s) && s.kind === 'set') references.add(s.name);
                });
                const captured = candidates.filter((v) => references.has(v.name));
                contextFields.unshift(
                    ...captured.map((v) => {
                        if (v.layout !== undefined) type(v.layout);
                        return `${v.type} ${v.name};`;
                    }),
                );
                const replacements = new Map(
                    captured.map((v) => [
                        v.name,
                        locals.access('ctx', '->', locals.literal(v.name)),
                    ]),
                );
                const rewrite = (value: Expr) => locals.rewriteReferences(value, replacements);
                const rewriteBody = (body: Statement[]): Statement[] =>
                    body.map((s): Statement => {
                        if (Array.isArray(s)) return rewriteBody(s);
                        if (isExpr(s)) return rewrite(s);
                        if (isLocal(s)) {
                            if (s.kind === 'set' && replacements.has(s.name))
                                return cc`${replacements.get(s.name)} = ${rewrite(s.value)};`;
                            return {
                                ...s,
                                ...(s.value === undefined ? {} : { value: rewrite(s.value) }),
                            };
                        }
                        return mapScope(s, rewrite, rewriteBody);
                    });
                auxTypes.push(
                    new Declaration(
                        context,
                        cText`typedef struct { ${contextFields.join(' ') || 'unsigned char inhabitant;'} } ${context};`,
                    ),
                );
                declarations.push(
                    new Declaration(
                        restore,
                        cText`${type(unit.id)} ${restore}(void *opaque, ${type(replacement)} replacement);`,
                    ),
                );
                // What the cleanup mentions was recorded against this function, which is
                // the only function that can reach the restoration function.
                refs.within(restore, () => {
                    use(context);
                    helpers.push({
                        name: restore,
                        signature: cText`${type(unit.id)} ${restore}(void *opaque, ${type(replacement)} replacement)`,
                        body: [
                            cc`${context} *ctx = opaque;`,
                            '(void)replacement;',
                            ...mentionDeclared(rewriteBody(suppressUnused(locals, cleanup, []))),
                            cc`${use('release_context')}(ctx);`,
                            cc`return ${zero(unit.id)};`,
                        ],
                    });
                });
                body.push(`${context} *${ctx} = ${use('allocate_context')}(sizeof *${ctx});`);
                captured.forEach((v) =>
                    body.push(cc`${ctx}->${locals.literal(v.name)} = ${v.name};`),
                );
                body.push(...initial);
                const out = fresh();
                body.push(
                    cc`${type(layoutId)} ${out} = ${resultExpression};`,
                    cc`${out}.restore = ${restore};`,
                    cc`${out}.context = ${ctx};`,
                );
                return out;
            };
            /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
            const enclosingFinishes: ((body: Statement[]) => void)[] = [];
            /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
            const consumed = new Set<(body: Statement[]) => void>();
            const count = (s: Statement[]): number =>
                s.reduce<number>((n, x) => n + (Array.isArray(x) ? count(x) : 1), 0);
            /**
             * How a lens-valued case can return its arm's lens as a runtime lens struct, so the
             * function returns whichever arm ran with no selector and no copied contents:
             * `struct` when the arm already is one (a call result, or a pointer into storage
             * that outlives the frame) and nothing else has to run, or `closure` when the arm's
             * own restoration becomes its struct's callback. Either needs the rest of the
             * function (enclosing cleanup and the incoming lenses' write-back) to emit nothing.
             * `after` is the storage state once the arm's restoration has run, which is the
             * state the join then continues from.
             */
            type ForwardPlan = {
                kind: 'struct' | 'closure';
                expression?: Expr;
                after: Map<Cell, Data>;
            };
            const forwardable = (
                lens: Lens,
                arm: { restored?: unknown[] },
                id: string,
            ): ForwardPlan | undefined => {
                if (arm.restored?.length) return undefined;
                // An incoming lens that changes type has no live form to restore it to.
                if (
                    parameters.some((p) =>
                        layout(p.layout).fields.some((f) => f.name === 'replacement'),
                    )
                )
                    return undefined;
                const saved = storage.snapshot(),
                    mark = variables.length;
                const l = layout(id),
                    input = l.fields.find((f) => f.name === 'read');
                let quiet: boolean, afterEnclosing: Map<Cell, Data>, afterFlush: Map<Cell, Data>;
                try {
                    const trial: Statement[] = [];
                    (lens.forwarded ? lens.forwarded.rest : lens.finish)(trial);
                    const enclosing: Statement[] = [];
                    for (let k = enclosingFinishes.length - 1; k >= 0; k--)
                        enclosingFinishes[k]!(enclosing);
                    afterEnclosing = storage.snapshot();
                    const flushed: Statement[] = [];
                    flushParameters(flushed);
                    quiet = count(trial) === 0 && count(enclosing) === 0 && count(flushed) === 0;
                    // Writing the incoming lenses back is part of the arm's own restoration when
                    // it runs from a callback; the model then sees them as live again.
                    parameters.forEach((p) =>
                        storage.put(p.view, storage.get(incoming(p.expression, p.layout))),
                    );
                    afterFlush = storage.snapshot();
                } catch (error) {
                    // Storage this early in the function may not be restorable yet.
                    if (error instanceof BackendDiagnostic) return undefined;
                    throw error;
                } finally {
                    storage.reset(saved);
                    variables.length = mark;
                }
                const d = lens.forwarded ? undefined : storage.get(lens.view);
                if (quiet) {
                    if (lens.forwarded)
                        return {
                            kind: 'struct',
                            expression: lens.forwarded.expression,
                            after: afterEnclosing,
                        };
                    if (
                        !l.fields.some((f) => f.name === 'replacement') &&
                        input?.kind === 'pointer' &&
                        input.layout &&
                        d &&
                        !Array.isArray(d) &&
                        d.address &&
                        d.heap &&
                        d.layout === input.layout
                    )
                        return {
                            kind: 'struct',
                            expression: cc`(${type(id)}){.read=${d.address}}`,
                            after: afterEnclosing,
                        };
                }
                // Otherwise the arm's own restoration, the enclosing cleanup and the incoming
                // lenses' write-back all run from the callback of a struct built here.
                return { kind: 'closure', after: afterFlush };
            };
            // Adapt input/output backing at calls. Escaping calls use heap backing, so
            // a returned continuation never retains a pointer into the caller frame.
            const adapt = (
                lens: Lens,
                id: string,
                escapes: boolean,
                body: Statement[],
            ): { expression: string; finish: (body: Statement[]) => void } => {
                // A synchronous call over storage that needs no restoration can reuse
                // live endpoint addresses; the call's results stay in whatever it points at.
                const reusable = !escapes && lens.finish === noFinish && homogeneous(id);
                if (reusable) {
                    const data = storage.get(lens.view);
                    const existing = physicalLenses.find(
                        (p) => p.layout === id && sameStorage(data, p.data),
                    );
                    if (existing) return { expression: existing.expression, finish: noFinish };
                }
                // A same-layout lens over live storage (a field of an in-place box, or an
                // incoming lens) is passed by address: nothing is copied or restored.
                const l = layout(id),
                    input = l.fields.find((f) => f.name === 'read');
                if (
                    input?.kind === 'pointer' &&
                    input.layout &&
                    !l.fields.some((f) => f.name === 'replacement')
                ) {
                    const d = storage.get(lens.view);
                    // An escaping call may keep the pointer, so only storage a heap box owns qualifies.
                    if (
                        !Array.isArray(d) &&
                        d.address &&
                        d.layout === input.layout &&
                        (!escapes || d.heap)
                    ) {
                        const live = d;
                        return {
                            expression: declare(id, cc`(${type(id)}){.read=${live.address}}`, body),
                            finish: (body) => {
                                storage.put(lens.view, live);
                                lens.finish(body);
                            },
                        };
                    }
                }
                const index = helperCounter++,
                    name = locals.reference(`back${index}`),
                    fields: string[] = [],
                    fieldTypes: string[] = [],
                    fieldLayouts: string[] = [],
                    init: Statement[] = [];
                /** What each endpoint denotes after the call: its own live storage or the backing. */
                const live = new Map<string, Data>();
                const build = (id: string, path: string): Expr => {
                    const l = layout(id),
                        input = l.fields.find((f) => f.name === 'read');
                    if (input?.kind === 'pointer' && input.layout) {
                        const output = l.fields.find((f) => f.name === 'replacement');
                        const d = storage.get(
                            storage.project(lens.view, path ? path.split('.').map(Number) : []),
                        );
                        // An endpoint already over live storage is pointed at, not copied.
                        if (
                            !escapes &&
                            lens.finish === noFinish &&
                            !output &&
                            !Array.isArray(d) &&
                            d.layout === input.layout &&
                            d.address
                        ) {
                            live.set(path, d);
                            return cc`(${type(id)}){.read=${d.address}}`;
                        }
                        const n = fields.length,
                            r = `read${n}`,
                            w = output ? `write${n}` : r;
                        const access = cc`${name}${escapes ? '->' : '.'}${r}`;
                        live.set(path, {
                            expression: access,
                            address: cc`&${name}${escapes ? '->' : '.'}${w}`,
                            layout:
                                output?.kind === 'pointer' && output.layout
                                    ? output.layout
                                    : input.layout,
                        });
                        fields.push(cText`${type(input.layout)} ${r};`);
                        fieldTypes.push(type(input.layout));
                        fieldLayouts.push(input.layout);
                        // Heap backing is not zeroed; stack backing is, so only a nonzero
                        // value needs writing there.
                        const initial = read(d, input.layout);
                        if (escapes || !same(initial, zero(input.layout)))
                            init.push(cc`${access} = ${initial};`);
                        if (output?.kind === 'pointer' && output.layout) {
                            fields.push(cText`${type(output.layout)} ${w};`);
                            fieldTypes.push(type(output.layout));
                            fieldLayouts.push(output.layout);
                            if (escapes) init.push(cc`${name}->${w} = ${zero(output.layout)};`);
                        }
                        return cc`(${type(id)}){.read=&${name}${escapes ? '->' : '.'}${r}${output ? cc`, .replacement=&${name}${escapes ? '->' : '.'}${w}` : ''}}`;
                    }
                    return cc`(${type(id)}){${
                        joinCode(
                            l.fields
                                .filter((f) => f.name.startsWith('item'))
                                .map(
                                    (f, i) =>
                                        cc`.${member(f.name)}=${build((f as { layout: string }).layout, path ? path + '.' + i : String(i))}`,
                                ),
                            ', ',
                        ) || '0'
                    }}`;
                };
                const expression = build(id, '');
                // Every endpoint was already live storage: there is nothing to stage.
                if (!fields.length)
                    return {
                        expression: declare(id, expression, body, undefined, {
                            pure: true,
                            inline: true,
                        }),
                        finish: lens.finish,
                    };
                // Identical backings (same field types) share one definition.
                const backingKey = fields.join(' ');
                let backingType = backingTypes.get(backingKey);
                if (!backingType) {
                    backingType = packageNames.unique(
                        `Backing_${fieldTypes
                            .join('_')
                            .replace(/[^A-Za-z_0-9]/g, '_')
                            .slice(0, 60)}`,
                    );
                    backingTypes.set(backingKey, backingType);
                    // Other bodies share this definition, so its types are its own, not this one's.
                    const defined = backingType;
                    refs.within(defined, () => fieldLayouts.forEach(type));
                    auxTypes.push(
                        new Declaration(
                            defined,
                            cText`typedef struct { ${backingKey || 'unsigned char inhabitant;'} } ${defined};`,
                        ),
                    );
                }
                use(backingType);
                cell(
                    name,
                    backingType + (escapes ? ' *' : ''),
                    escapes ? cc`${use('allocate_context')}(sizeof *${name})` : undefined,
                    body,
                );
                body.push(...init);
                const arg = declare(id, expression, body);
                if (reusable) {
                    const result = (id: string, path = ''): Data =>
                        live.get(path) ??
                        layout(id)
                            .fields.filter((f) => f.name.startsWith('item'))
                            .map((f, n) =>
                                result(
                                    (f as { layout: string }).layout,
                                    path ? path + '.' + n : String(n),
                                ),
                            );
                    const data = result(id);
                    return { expression: arg, finish: () => storage.put(lens.view, data) };
                }
                const outputs = (expr: Expr, id: string): Data => {
                    const l = layout(id),
                        f =
                            l.fields.find((f) => f.name === 'replacement') ??
                            l.fields.find((f) => f.name === 'read');
                    if (f?.kind === 'pointer' && f.layout)
                        return { expression: star(dot(expr, f.name)), layout: f.layout };
                    return l.fields
                        .filter((f) => f.name.startsWith('item'))
                        .map((f) => outputs(dot(expr, f.name), (f as { layout: string }).layout));
                };
                return {
                    expression: arg,
                    finish: (body) => {
                        // Copy before freeing backing; subsequent versions never reference freed memory.
                        const result = declare(
                            endpoint(id, 'replacement'),
                            read(outputs(arg, id), endpoint(id, 'replacement')),
                            body,
                        );
                        storage.put(lens.view, {
                            expression: result,
                            layout: endpoint(id, 'replacement'),
                        });
                        lens.finish(body);
                        if (escapes) body.push(cc`${use('release_context')}(${name});`);
                    },
                };
            };
            const runtimeLens = (
                name: string,
                id: string,
                after: (body: Statement[]) => void,
            ): Lens => {
                const view = incoming(name, id);
                return {
                    view,
                    finish: (body) => {
                        const current = storage.get(view);
                        if (
                            sumParts(id) &&
                            !Array.isArray(current) &&
                            current.scattered &&
                            same(current.scattered.lens, name)
                        ) {
                            // Every write already went through the pointers; only the callback of
                            // a lens that carries one still has to run, with the final value.
                            body.push({
                                head: cc`if (${dot(name, 'restore')})`,
                                body: [
                                    cc`${dot(name, 'restore')}(${dot(name, 'context')}, ${sumValue(name, id)});`,
                                ],
                            });
                            after(body);
                            return;
                        }
                        const replacement = declare(
                            endpoint(id, 'replacement'),
                            read(storage.get(view), endpoint(id, 'replacement')),
                            body,
                        );
                        body.push(
                            {
                                head: cc`if (${dot(name, 'restore')})`,
                                body: [
                                    cc`${dot(name, 'restore')}(${dot(name, 'context')}, ${replacement});`,
                                ],
                            },
                            {
                                head: 'else',
                                body: (() => {
                                    const b: Statement[] = [];
                                    if (sumParts(id)) sumWriteBack(name, id, replacement, b);
                                    else flush(name, id, storage.get(view), b);
                                    return b;
                                })(),
                            },
                        );
                        after(body);
                    },
                };
            };
            const loans = new Map<string, Lens>();
            const literal = (v: unknown, id: string): Expr =>
                v === null
                    ? zero(id)
                    : typeof v === 'boolean'
                      ? String(v)
                      : isEncodedWord(v)
                        ? cWord(v.word, v.type)
                        : isEncodedInt(v)
                          ? cScalar(BigInt(v.int))
                          : isEncodedChar(v)
                            ? cChar(v.char)
                            : typeof v === 'number'
                              ? // Integral literals beyond the safe range exceed every C integer type.
                                Number.isSafeInteger(v) || /[.e]/.test(String(v))
                                  ? String(v)
                                  : cc`${v}.0`
                              : v && typeof v === 'object' && 'number' in v
                                ? {
                                      NaN: 'NAN',
                                      Infinity: 'INFINITY',
                                      '-Infinity': '(-INFINITY)',
                                      '-0': '(-0.0)',
                                  }[String(v.number)]!
                                : unsupported('Literal');
            const matches = (p: IRPattern, expr: Expr, id: string): Expr => {
                if (p.kind === 'literal') {
                    if (layout(id).kind !== 'string')
                        return cc`${expr} == ${literal(p.value, unit.id)}`;
                    if (typeof p.value !== 'string') return unsupported('String literal pattern');
                    const text = cBytes(p.value);
                    return cc`${use('string_equals')}(${expr}, ${text.literal}, ${text.length})`;
                }
                const fields = layout(id).fields as { layout: string }[];
                if (p.kind === 'tuple')
                    return (
                        joinCode(
                            p.items.map((p, i) => matches(p, field(expr, i), fields[i]!.layout)),
                            ' && ',
                        ) || '1'
                    );
                if (p.kind !== 'constructor') return '1';
                const n = tagOf(id, p.name),
                    v = variant(id, n),
                    contents = payload(expr, id, n);
                const items =
                    p.items.length === 1
                        ? [matches(p.items[0]!, contents, v.layout)]
                        : p.items.map((item, k) =>
                              matches(
                                  item,
                                  field(contents, k),
                                  (layout(v.layout).fields[k] as { layout: string }).layout,
                              ),
                          );
                return joinCode(
                    [
                        cc`${dot(expr, 'tag')} == ${tagValue(id, n)}`,
                        ...items.filter((m) => !same(m, '1')),
                    ],
                    ' && ',
                );
            };
            const irrefutable = (p: IRPattern): boolean =>
                p.kind === 'bind' ||
                p.kind === 'drop' ||
                (p.kind === 'tuple' && p.items.every(irrefutable));
            /**
             * Arms in order, as the simplest structure that keeps the semantics. A catch-all
             * ends ordered matching (later arms cannot run) and becomes the `else`; a match
             * on every constructor with irrefutable payloads is a `switch` with no trap; a
             * Bool match tests its condition once. Only a match that can fall through
             * keeps an unmatched-case trap.
             */
            const emitMatch = (
                patterns: IRPattern[],
                arms: Statement[][],
                subject: Expr,
                id: string,
                body: Statement[],
            ) => {
                const wildcard = patterns.findIndex(irrefutable);
                const count = wildcard < 0 ? patterns.length : wildcard + 1;
                const used = patterns.slice(0, count);
                if (wildcard === 0) {
                    body.push(arms[0]!);
                    return;
                }
                const tests = used.slice(0, wildcard < 0 ? count : count - 1);
                const bool = (p: IRPattern) => p.kind === 'literal' && typeof p.value === 'boolean';
                const test = (p: IRPattern): Expr =>
                    bool(p) && (p as { value: boolean }).value
                        ? subject
                        : bool(p)
                          ? cc`!(${subject})`
                          : matches(p, subject, id);
                if (
                    layout(id).kind === 'bool' &&
                    tests.length === 2 &&
                    tests.every(bool) &&
                    (tests[0] as { value: boolean }).value !==
                        (tests[1] as { value: boolean }).value
                ) {
                    body.push({
                        kind: 'if',
                        arms: [{ condition: test(tests[0]!), body: arms[0]! }, { body: arms[1]! }],
                    });
                    return;
                }
                const labels = tests.map((p) =>
                    p.kind === 'constructor' ? tagValue(id, tagOf(id, p.name)) : '',
                );
                if (
                    layout(id).kind === 'union' &&
                    tests.length &&
                    tests.every((p) => p.kind === 'constructor' && p.items.every(irrefutable)) &&
                    new Set(labels).size === labels.length
                ) {
                    const cases: { label?: Expr; body: Statement[] }[] = labels.map((label, n) => ({
                        label,
                        body: arms[n]!,
                    }));
                    if (wildcard >= 0) cases.push({ body: arms[count - 1]! });
                    else if (labels.length !== layout(id).fields.length)
                        cases.push({ body: ['abort();'] });
                    body.push({ kind: 'switch', subject: dot(subject, 'tag'), cases });
                    return;
                }
                body.push({
                    kind: 'if',
                    arms: [
                        ...used.map((p, n) =>
                            irrefutable(p)
                                ? { body: arms[n]! }
                                : { condition: test(p), body: arms[n]! },
                        ),
                        ...(wildcard < 0 ? [{ body: ['abort();'] }] : []),
                    ],
                });
            };
            /**
             * Leave for the handler with `error`, of the union `from`, after what `before` and
             * the unwind list do, which includes freeing what the scopes left behind hold. This
             * is a path of its own: nothing it does to storage or to the pending lenses is seen
             * by the code that follows.
             */
            const leave = (
                error: Expr,
                from: string,
                steps: readonly UnwindStep[],
                output: Statement[],
                before?: (body: Statement[]) => void,
                uncaught = false,
            ): void => {
                const saved = storage.snapshot(),
                    pendingLenses = [loans, held].map((map) => [map, [...map]] as const);
                const way: Statement[] = [],
                    exit: Statement[] = [];
                output.push(way, exit);
                before?.(way);
                for (const step of steps) {
                    if (step.kind === 'release') {
                        loans.get(step.loan)?.finish(way);
                        loans.delete(step.loan);
                    } else if (step.kind === 'end') {
                        (held.get(step.slot.place) ?? unsupported('Missing owned lens')).finish(
                            way,
                        );
                        held.delete(step.slot.place);
                    } else if (step.kind === 'drop-place') {
                        if (!places.has(step.slot.place)) continue;
                        drop(storage.get(ref(step.slot)), way);
                        storage.put(ref(step.slot), { expression: zero(unit.id), layout: unit.id });
                    } else if (step.kind === 'discard') {
                        const lens = lenses.get(step.value),
                            expression = spelled(values.get(step.value));
                        if (lens) lens.finish(way);
                        else if (expression !== undefined)
                            drop({ expression, layout: outputLayouts.get(step.value)! }, way);
                    }
                }
                if (uncaught) {
                    // Nothing in the program can catch this: report the value after the
                    // unwind above and stop the process. `exit` works from a dispatch
                    // wrapper too, where `return` has no status to give.
                    exit.push('fputs("laminar uncaught error: ", stdout);');
                    print(error, from, exit);
                    exit.push("putchar('\\n');", 'fflush(stdout);', 'exit(1);');
                    storage.reset(saved);
                    for (const [map, entries] of pendingLenses) {
                        map.clear();
                        entries.forEach(([key, lens]) => map.set(key, lens));
                    }
                    return;
                }
                const handler = handlers[handlers.length - 1];
                const forwarded =
                    handler &&
                    forwardedErrorCleanup(
                        handler.forwarding,
                        layout(from).fields.map((f) => f.name),
                    );
                if (handler && forwarded) {
                    // Compose source -> caught -> residual -> outer before allocating a
                    // caught value. The original payload and ownership move directly.
                    handlers.pop();
                    leave(error, from, forwarded, way);
                    handlers.push(handler);
                    storage.reset(saved);
                    for (const [map, entries] of pendingLenses) {
                        map.clear();
                        entries.forEach(([key, lens]) => map.set(key, lens));
                    }
                    return;
                }
                if (handler) {
                    way.push(locals.assign(handler.error, converted(error, from, handler.layout)));
                    handler.edges.push({
                        nested: way,
                        state: storage.snapshot(),
                        lenses: [loans, held].map((map) => new Map(map)),
                    });
                    exit.push(cText`goto ${handler.label};`);
                } else {
                    flushParameters(way);
                    const thrown =
                        own.error ??
                        unsupported('A function that cannot throw has an error to pass on');
                    exit.push(
                        cc`return (${returns(own)}){.failed = true, .as.error = ${converted(error, from, thrown)}};`,
                    );
                }
                storage.reset(saved);
                for (const [map, entries] of pendingLenses) {
                    map.clear();
                    entries.forEach(([key, lens]) => map.set(key, lens));
                }
            };
            /**
             * One storage state for the cells in `before` after either side of a `try`, or after
             * any of the throws into its handler. Each path gets the assignments that make it
             * agree, to variables declared in `declarations`. What the paths agree on may be
             * local to the `try` body, so only what was there before is kept as it is.
             */
            const joinPaths = (
                paths: { nested: Statement[]; state: Map<Cell, Data> }[],
                before: Map<Cell, Data>,
                declarations: Statement[],
            ): void => {
                const merge = (data: Data[], previous?: Data): Data => {
                    if (
                        data.every((d) => JSON.stringify(d) === JSON.stringify(data[0])) &&
                        JSON.stringify(data[0]) === JSON.stringify(previous)
                    )
                        return data[0]!;
                    const first = data[0]!;
                    if (
                        !Array.isArray(first) &&
                        data.every((d) => !Array.isArray(d) && d.layout === first.layout)
                    ) {
                        const phi = declare(first.layout, zero(first.layout), declarations);
                        paths.forEach((path, n) =>
                            path.nested.push(locals.assign(phi, read(data[n]!, first.layout))),
                        );
                        return { expression: phi, layout: first.layout };
                    }
                    const parts = data.map((d) => storage.parts(d));
                    if (!parts[0]?.length || parts.some((p) => p.length !== parts[0]!.length))
                        return unsupported('Storage version join requires an adapter');
                    return parts[0].map((_, n) =>
                        merge(
                            parts.map((p) => p[n]!),
                            previous && storage.parts(previous)[n],
                        ),
                    );
                };
                before.forEach(
                    (previous, cell) =>
                        (cell.data = merge(
                            paths.map((path) => path.state.get(cell)!),
                            previous,
                        )),
                );
            };
            /**
             * A lens that some way through a `try` moved or ended has nothing left to join, and
             * no path may be left reading its storage.
             */
            const forgetGone = (
                paths: {
                    state: Map<import('./storage.ts').Cell, Data>;
                    lenses: Map<string, Lens>[];
                }[],
                entering: Map<string, Lens>[],
            ): void => {
                entering.forEach((lensesThen, k) => {
                    for (const [key, lens] of lensesThen) {
                        if (paths.every((path) => path.lenses[k]!.has(key))) continue;
                        for (const path of paths) {
                            path.lenses[k]!.delete(key);
                            storage.reset(path.state);
                            storage.put(lens.view, { expression: zero(unit.id), layout: unit.id });
                            path.state = storage.snapshot();
                        }
                    }
                });
            };
            const block = (b: ConcreteBlock, body: Statement[]): Expr => {
                const finish = (body: Statement[]) =>
                    b.cleanup.forEach((c) => {
                        if (c.kind === 'release') {
                            const lens = loans.get(c.loan);
                            if (lens) lens.finish(body);
                        } else if (c.kind === 'end') {
                            (held.get(c.slot.place) ?? unsupported('Missing owned lens')).finish(
                                body,
                            );
                        } else if (c.kind === 'drop-place') {
                            drop(storage.get(ref(c.slot)), body);
                            storage.put(ref(c.slot), {
                                expression: zero(unit.id),
                                layout: unit.id,
                            });
                        }
                    });
                const tracked = returned.has(b.result);
                if (tracked) enclosingFinishes.push(finish);
                for (const i of b.instructions) {
                    if (i.op === 'bind') {
                        bind(
                            i.pattern,
                            {
                                expression: value(i.value),
                                layout: outputLayouts.get(i.value)!,
                            },
                            body,
                            sharedValues.has(i.value),
                        );
                        continue;
                    }
                    if (i.op === 'borrow') {
                        const loan = program.semantic.program.units
                            .find((u) => u.id === c.unit)
                            ?.loans.find((l) => l.id === i.loan);
                        if (!loan) unsupported('Missing loan');
                        const lens = lenses.get(i.lens)!;
                        // Direct subloans retain absolute paths into the original owner.
                        // Only computed lenses introduce a new backing place.
                        if (loan!.owners) places.set(loan!.place, lens.view);
                        loans.set(i.loan, lens);
                        continue;
                    }
                    if (i.op === 'trap') {
                        const d = i.diagnostic;
                        body.push(
                            cc`${use('laminar_trap')}(${JSON.stringify(d.code)}, ${JSON.stringify(d.message)}, ${d.source ? JSON.stringify(d.source.file) : 'NULL'}, ${d.source?.span.start ?? -1}, ${d.source?.span.end ?? -1});`,
                        );
                        continue;
                    }
                    if (i.op === 'give') {
                        // The lens leaves with its pending restoration; nothing runs here.
                        const [holder, key] =
                            'loan' in i.from ? [loans, i.from.loan] : [held, i.from.place];
                        lenses.set(i.out.id, holder.get(key) ?? unsupported('Missing owned lens'));
                        holder.delete(key);
                        continue;
                    }
                    const hinted = hint(i, (id) => lensSlots.get(id));
                    const id = i.out.layout,
                        name =
                            hinted && takesName(i)
                                ? locals.reference(versionName(hinted))
                                : fresh();
                    let expr!: Expr;
                    // Only side-effect-free values that read no memory may be inlined or pruned.
                    let pure = false;
                    /** Unused results of these are dropped: they only read or aggregate. */
                    let removable = false;
                    /** The value is a call: an unused result leaves the call as a statement. */
                    let effect = false;
                    switch (i.op) {
                        case 'aslens': {
                            const payload = outputLayouts.get(i.initial)!;
                            const view = storage.own({
                                expression: value(i.initial),
                                layout: payload,
                            });
                            places.set(i.backing, view);
                            lenses.set(i.out.id, {
                                view,
                                finish: (output) => {
                                    const result = block(i.cleanup, output);
                                    drop({ expression: result, layout: i.cleanup.layout }, output);
                                },
                            });
                            continue;
                        }
                        case 'make-callable': {
                            const callable = program.callables.find((c) => c.id === i.callable)!;
                            // A captured lens rides in the environment as a self-contained struct.
                            const packed = new Map(
                                i.captures.flatMap((capture, n) => {
                                    const lens = lenses.get(capture.value);
                                    if (!lens) return [];
                                    const slot = layout(callable.environment).fields[n] as {
                                        layout: string;
                                    };
                                    return [
                                        [
                                            capture.value,
                                            closureLens(lens, slot.layout, body, false),
                                        ],
                                    ];
                                }),
                            );
                            const entries = callable.entries
                                .map((e) => {
                                    const w = program.wrappers.find((w) => w.id === e.wrapper)!;
                                    // Runtime joins reify native entries; ordinary intrinsics keep their storage lowering.
                                    return w.kind === 'invoke'
                                        ? cc`, .${member(e.field)}=${use(codes.get(w.code)!)}`
                                        : w.kind === 'adapt-lens-result'
                                          ? cc`, .${member(e.field)}=${use(resultAdapters.get(w.id)!)}`
                                          : (w.kind === 'native' || w.kind === 'host') &&
                                              nativeCodes.has(w.id)
                                            ? cc`, .${member(e.field)}=${use(nativeCodes.get(w.id)!)}`
                                            : '';
                                })
                                .join('');
                            if (!i.captures.length && !entries) {
                                values.set(i.out.id, () => zero(id));
                                continue;
                            }
                            if (
                                !i.captures.length ||
                                (options.optimize &&
                                    layout(callable.environment).fields.every(
                                        (f) =>
                                            f.kind === 'value' && layout(f.layout).kind === 'unit',
                                    ))
                            ) {
                                expr = cc`(${type(id)}){.environment=NULL${entries}}`;
                                break;
                            }
                            const environment = fresh();
                            cell(
                                environment,
                                `${type(callable.environment)} *`,
                                cc`${use('allocate_context')}(sizeof *${environment})`,
                                body,
                            );
                            i.captures.forEach((capture, n) =>
                                body.push(
                                    cc`${environment}->capture${n} = ${packed.get(capture.value) ?? value(capture.value)};`,
                                ),
                            );
                            expr = cc`(${type(id)}){.environment=${environment}, .dispose=${use(disposers.get(callable.dispose)!)}${entries}}`;
                            break;
                        }
                        case 'constant':
                            expr = literal(i.value, id);
                            // The shared passes fold Ints, Floats and Bools; others are text.
                            if (
                                i.value !== null &&
                                !isEncodedChar(i.value) &&
                                !isEncodedWord(i.value)
                            )
                                expr = locals.scalar(
                                    String(expr),
                                    typeof i.value === 'boolean'
                                        ? i.value
                                        : (decodeLiteral(i.value) as number | bigint),
                                );
                            pure = true;
                            break;
                        case 'string': {
                            const head = cBytes(i.head);
                            if (!i.parts.length) {
                                expr = cc`${use('string_new')}(${head.literal}, ${head.length})`;
                                break;
                            }
                            // Parts were evaluated in source order; appending consumes each one.
                            const builder = fresh();
                            cell(builder, 'string_builder', undefined, body);
                            body.push(
                                cc`${use('builder_bytes')}(&${builder}, ${head.literal}, ${head.length});`,
                            );
                            const bytes = (text: string) => {
                                const { literal, length } = cBytes(text);
                                body.push(
                                    cc`${use('builder_bytes')}(&${builder}, ${literal}, ${length});`,
                                );
                            };
                            const append = (id: string, expr: Expr, nested: boolean) => {
                                const l = layout(id);
                                if (l.kind === 'unit') {
                                    body.push(cc`(void)${expr};`);
                                    bytes('()');
                                } else if (l.kind === 'record') {
                                    bytes('(');
                                    l.fields.forEach((f, i) => {
                                        if (f.kind !== 'value')
                                            return unsupported('Invalid tuple display layout');
                                        if (i) bytes(', ');
                                        append(f.layout, dot(expr, f.name), true);
                                    });
                                    bytes(')');
                                } else {
                                    const name =
                                        nested && l.kind === 'string'
                                            ? 'builder_quoted'
                                            : appendFunction(l.kind);
                                    body.push(cc`${use(name)}(&${builder}, ${expr});`);
                                }
                            };
                            for (const part of i.parts) {
                                append(outputLayouts.get(part.value)!, value(part.value), false);
                                bytes(part.tail);
                            }
                            expr = cc`${use('builder_finish')}(&${builder})`;
                            break;
                        }
                        case 'construct': {
                            const n = tagOf(id, i.name),
                                v = variant(id, n);
                            let contents =
                                i.items.length === 0
                                    ? zero(v.layout)
                                    : i.items.length === 1
                                      ? value(i.items[0]!)
                                      : cc`(${type(v.layout)}){${joinCode(i.items.map(value), ', ')}}`;
                            if (v.boxed) {
                                const box = fresh();
                                cell(
                                    box,
                                    `${type(v.layout)} *`,
                                    cc`${use('allocate_context')}(sizeof *${box})`,
                                    body,
                                );
                                body.push(cc`*${box} = ${contents};`);
                                contents = box;
                            }
                            expr = cc`(${type(id)}){.tag=${tagValue(id, n)}, .as.v${n}=${contents}}`;
                            // A by-value union nothing reads builds no side effect.
                            removable = !v.boxed;
                            break;
                        }
                        case 'tuple':
                            expr = cc`(${type(id)}){${joinCode(i.items.map(value), ', ') || '0'}}`;
                            removable = true;
                            break;
                        case 'copy-read':
                        case 'scalar-read': {
                            // Language scalars include immutable String. Its C backing
                            // still requires owned-copy or shared-retain semantics.
                            const source = read(storage.get(ref(i.slot)), id);
                            expr =
                                i.out.type.tag === 'plain' && i.out.type.mode === 'shared'
                                    ? shareValue(source, id)
                                    : duplicate(source, id);
                            break;
                        }
                        case 'move':
                            removable = true;
                            rememberHome(ref(i.slot));
                            expr = read(storage.get(ref(i.slot)), id);
                            storage.put(ref(i.slot), {
                                expression: zero(unit.id),
                                layout: unit.id,
                            });
                            break;
                        case 'acquire':
                            lensSlots.set(i.out.id, i.slot);
                            lenses.set(i.out.id, { view: ref(i.slot), finish: noFinish });
                            continue;
                        case 'lens-tuple':
                            // A tuple of lenses that need no restoration needs none itself.
                            lenses.set(i.out.id, {
                                view: i.items.map((v) => lenses.get(v)!.view),
                                finish: i.items.every((v) => lenses.get(v)!.finish === noFinish)
                                    ? noFinish
                                    : (body) => i.items.forEach((v) => lenses.get(v)!.finish(body)),
                            });
                            continue;
                        case 'lens-construct': {
                            // A constructor of lenses has no storage of its own. Its temporary
                            // holds the value built from the field lenses' current contents (a
                            // read, not a move: ownership stays explicit in the IR), and
                            // restoration checks the tag and writes each payload field back.
                            const union = endpoint(id, 'read');
                            const n = tagOf(union, i.name),
                                v = variant(union, n);
                            if (v.boxed)
                                return unsupported('Constructor lens over a boxed variant');
                            const fields = i.items.map((item) => lenses.get(item)!);
                            const contents = (): Expr => {
                                const items = fields.map((f) => storage.get(f.view));
                                if (items.length === 0) return zero(v.layout);
                                if (items.length === 1) return read(items[0]!, v.layout);
                                const types = layout(v.layout).fields;
                                return cc`(${type(v.layout)}){${joinCode(
                                    items.map((d, k) =>
                                        read(d, (types[k] as { layout: string }).layout),
                                    ),
                                    ', ',
                                )}}`;
                            };
                            const view = storage.own({
                                expression: cc`(${type(union)}){.tag=${tagValue(union, n)}, .as.v${n}=${contents()}}`,
                                layout: union,
                            });
                            // Over a scattered layout, field lenses that are addresses into storage
                            // that outlives the frame need no temporary: the lens is the tag and
                            // those addresses, and whoever restores it writes through them.
                            const scattered = sumParts(id);
                            let direct: string | undefined;
                            if (scattered) {
                                const pointers = scattered.pointers
                                    .filter((p) => p.variant === n)
                                    .sort((a, b) => a.index - b.index);
                                let leaves: Data[] = fields.map((f) => storage.get(f.view));
                                if (pointers.length > 1 && leaves.length === 1)
                                    leaves = storage.parts(leaves[0]!);
                                const live = leaves.map((d) =>
                                    !Array.isArray(d) && d.address && d.heap
                                        ? d.address
                                        : undefined,
                                );
                                if (
                                    leaves.length === pointers.length &&
                                    live.every((a) => a !== undefined)
                                )
                                    direct = declare(
                                        id,
                                        cc`(${type(id)}){.tag=${tagValue(union, n)}${joinCode(
                                            pointers.map(
                                                (p, k) => cc`, .${member(p.name)}=${live[k]!}`,
                                            ),
                                            '',
                                        )}}`,
                                        body,
                                        fresh(),
                                        // Unused when the arm needs a callback instead, so prunable.
                                        { pure: true },
                                    );
                            }
                            lenses.set(i.out.id, {
                                ...(direct
                                    ? { forwarded: { expression: direct, rest: noFinish } }
                                    : {}),
                                view,
                                finish: (output) => {
                                    const replacement = storage.get(view);
                                    if (Array.isArray(replacement))
                                        return unsupported('Constructor lens replacement shape');
                                    output.push({
                                        head: cc`if (${dot(replacement.expression, 'tag')} != ${tagValue(union, n)})`,
                                        body: ['abort();'],
                                    });
                                    const inner: Data = {
                                        expression: payload(replacement.expression, union, n),
                                        layout: v.layout,
                                    };
                                    const parts =
                                        fields.length === 1 ? [inner] : storage.parts(inner);
                                    fields.forEach((f, k) => storage.put(f.view, parts[k]!));
                                    fields.forEach((f) => f.finish(output));
                                },
                            });
                            continue;
                        }
                        case 'swap': {
                            const lens = lenses.get(i.lens)!;
                            const contents = storage.get(lens.view);
                            expr = read(contents, id);
                            // The old value is only read here; an unused one is just dropped.
                            declare(id, expr, body, name, { pure: true });
                            const live =
                                Array.isArray(lens.view) || !inPlaceCells.has(lens.view.cell)
                                    ? undefined
                                    : !Array.isArray(contents) && contents.address
                                      ? contents
                                      : home(lens.view);
                            if (
                                live &&
                                !Array.isArray(live) &&
                                live.address &&
                                live.layout === outputLayouts.get(i.value)
                            ) {
                                // The box is the storage and nothing else can observe it, so the
                                // store happens here and the field goes back to reading the box.
                                body.push(cc`${through(live)} = ${value(i.value)};`);
                                storage.put(lens.view, live);
                            } else
                                storage.put(lens.view, {
                                    expression: value(i.value),
                                    layout: outputLayouts.get(i.value)!,
                                });
                            lens.finish(body);
                            values.set(i.out.id, name);
                            continue;
                        }
                        case 'throw': {
                            const from = outputLayouts.get(i.value)!;
                            if (layout(from).kind === 'unit') {
                                // There are no values of an empty union, so this never runs.
                                body.push('abort();');
                            } else {
                                // Taken before anything on the way out can write its storage.
                                const thrown = fresh();
                                cell(thrown, type(from), value(i.value), body);
                                leave(thrown, from, i.unwind, body, undefined, !!i.uncaught);
                            }
                            values.set(i.out.id, () => zero(id));
                            continue;
                        }
                        case 'try': {
                            const caught = i.caught.layout;
                            const n = raisedCounter++;
                            const handler: Handler = {
                                label: cText`catch${n}`,
                                error: fresh(),
                                layout: caught,
                                forwarding: i.forwarding,
                                edges: [],
                            };
                            /** Declared here, so both sides of the join can assign them. */
                            const declarations: Statement[] = [];
                            body.push(declarations);
                            cell(handler.error, type(caught), zero(caught), declarations);
                            declare(id, zero(id), declarations, name);
                            const before = storage.snapshot(),
                                entering = [loans, held].map((map) => new Map(map));
                            const restoreLenses = (to: Map<string, Lens>[]) =>
                                [loans, held].forEach((map, k) => {
                                    map.clear();
                                    to[k]!.forEach((lens, key) => map.set(key, lens));
                                });
                            /** A side of the `try`: what it does, then how it leaves. */
                            const side = (lowered: ConcreteBlock) => {
                                const nested: Statement[] = [];
                                const result = block(lowered, nested);
                                if (!lowered.diverges) nested.push(locals.assign(name, result));
                                return {
                                    nested,
                                    state: storage.snapshot(),
                                    lenses: [loans, held].map((map) => new Map(map)),
                                    reaches: !lowered.diverges,
                                };
                            };
                            handlers.push(handler);
                            const succeeded = side(i.body);
                            handlers.pop();
                            // The handler starts from whatever its ways in leave. With none,
                            // nothing runs it.
                            storage.reset(before);
                            const arrivals = handler.edges;
                            let handled: ReturnType<typeof side> | undefined;
                            if (arrivals.length) {
                                forgetGone(arrivals, entering);
                                storage.reset(before);
                                joinPaths(arrivals, before, declarations);
                                restoreLenses(arrivals[0]!.lenses);
                                for (const map of [loans, held])
                                    for (const key of [...map.keys()])
                                        if (!entering.some((was) => was.has(key))) map.delete(key);
                                values.set(i.caught.id, handler.error);
                                handled = side(i.handler);
                            }
                            const reaching = [succeeded, handled].filter(
                                (v): v is ReturnType<typeof side> => !!v?.reaches,
                            );
                            forgetGone(reaching, entering);
                            storage.reset(before);
                            restoreLenses(entering);
                            if (reaching.length) {
                                joinPaths(reaching, before, declarations);
                                restoreLenses(reaching[0]!.lenses);
                            }
                            // The braces keep a jump from landing where a local of the other
                            // side is in scope.
                            const done = cText`caught${n}`;
                            body.push({
                                head: '',
                                body: [
                                    succeeded.nested,
                                    ...(handled && succeeded.reaches ? [cText`goto ${done};`] : []),
                                ],
                            });
                            if (handled) {
                                body.push(cText`${handler.label}: ;`, {
                                    head: '',
                                    body: handled.nested,
                                });
                                if (succeeded.reaches) body.push(cText`${done}: ;`);
                            }
                            values.set(i.out.id, name);
                            continue;
                        }
                        case 'scope': {
                            const result = block(i.body, body);
                            if (lenses.has(i.body.result)) {
                                lenses.set(i.out.id, lenses.get(i.body.result)!);
                                continue;
                            }
                            expr = result;
                            break;
                        }
                        case 'case':
                        case 'case-focus': {
                            /** What the arms are chosen by, and its layout. */
                            let subject: Expr, subjectLayout: string;
                            if (i.op === 'case') {
                                subject = value(i.value);
                                subjectLayout = outputLayouts.get(i.value)!;
                            } else {
                                const owner = storage.get(lenses.get(i.value)!.view);
                                subjectLayout = endpoint(outputLayouts.get(i.value)!, 'read');
                                // A lens's own tag decides only if no field has to be tested.
                                const tagged = i.cases.every(
                                    (c) =>
                                        c.pattern.kind === 'constructor' &&
                                        c.pattern.items.every(irrefutable),
                                );
                                subject =
                                    !Array.isArray(owner) && owner.scattered && tagged
                                        ? owner.scattered.lens
                                        : declare(
                                              subjectLayout,
                                              read(owner, subjectLayout),
                                              body,
                                              undefined,
                                              { pure: true },
                                          );
                            }
                            /** Bind what the arm's pattern names, as the arm starts. */
                            const select = (arm: (typeof i.cases)[number], nested: Statement[]) => {
                                if ('place' in arm) return enterFocus(i, arm, subject, nested);
                                bind(
                                    arm.pattern,
                                    {
                                        expression: value(i.value),
                                        layout: outputLayouts.get(i.value)!,
                                    },
                                    nested,
                                    sharedValues.has(i.value),
                                );
                            };
                            if (i.lensJoin) {
                                const before = storage.snapshot();
                                const selected = fresh();
                                variables.push({ name: selected, type: 'int' });
                                body.push(locals.declaration(selected, 'int', '0'));
                                const input = endpoint(id, 'read');
                                const focus = declare(input, zero(input), body);
                                const joined = storage.own({ expression: focus, layout: input });
                                const normalize = (
                                    actions: (typeof i.cases)[number]['setup'],
                                    output: Statement[],
                                ) =>
                                    actions?.forEach((a) => {
                                        if (a.kind !== 'drop-place')
                                            return unsupported('Invalid branch normalization');
                                        drop(storage.get(ref(a.slot)), output);
                                        storage.put(ref(a.slot), {
                                            expression: zero(unit.id),
                                            layout: unit.id,
                                        });
                                    });
                                const merge = (
                                    arms: {
                                        nested: Statement[];
                                        state: Map<import('./storage.ts').Cell, Data>;
                                    }[],
                                    into: Statement[],
                                ) => {
                                    // Even one selected arm is a C scope: changed versions must
                                    // be materialized outside it before later restoration uses them.
                                    const join = (data: Data[], previous?: Data): Data => {
                                        if (
                                            data.every(
                                                (d) =>
                                                    JSON.stringify(d) === JSON.stringify(data[0]),
                                            ) &&
                                            (arms.length > 1 ||
                                                JSON.stringify(data[0]) ===
                                                    JSON.stringify(previous) ||
                                                // Live storage that outlives the frame needs no copy out of the arm.
                                                (!Array.isArray(data[0]) && data[0]!.heap))
                                        )
                                            return data[0]!;
                                        const first = data[0]!;
                                        if (
                                            !Array.isArray(first) &&
                                            data.every(
                                                (d) =>
                                                    !Array.isArray(d) && d.layout === first.layout,
                                            )
                                        ) {
                                            const phi = declare(
                                                first.layout,
                                                zero(first.layout),
                                                into,
                                            );
                                            arms.forEach((arm, n) =>
                                                arm.nested.push(
                                                    locals.assign(
                                                        phi,
                                                        read(data[n]!, first.layout),
                                                    ),
                                                ),
                                            );
                                            return { expression: phi, layout: first.layout };
                                        }
                                        const parts = data.map((d) => storage.parts(d));
                                        if (
                                            !parts[0]?.length ||
                                            parts.some((p) => p.length !== parts[0]!.length)
                                        )
                                            return unsupported(
                                                'Branch owner storage requires an adapter',
                                            );
                                        return parts[0].map((_, n) =>
                                            join(
                                                parts.map((p) => p[n]!),
                                                previous && storage.parts(previous)[n],
                                            ),
                                        );
                                    };
                                    before.forEach(
                                        (previous, cell) =>
                                            (cell.data = join(
                                                arms.map((a) => a.state.get(cell)!),
                                                previous,
                                            )),
                                    );
                                };
                                const arms = i.cases.map((arm, n) => {
                                    storage.reset(before);
                                    const start = variables.length;
                                    const nested: Statement[] = [];
                                    select(arm, nested);
                                    block(arm.body, nested);
                                    normalize(arm.setup, nested);
                                    const lens = lenses.get(arm.body.result)!;
                                    const forward = returned.has(i.out.id)
                                        ? forwardable(
                                              lens,
                                              arm,
                                              outputLayouts.get(arm.body.result)!,
                                          )
                                        : undefined;
                                    // Setup storage used by deferred cleanup is declared in the arm;
                                    // declaration placement lifts it out of the conditional.
                                    return {
                                        nested,
                                        state: storage.snapshot(),
                                        lens,
                                        arm,
                                        index: n,
                                        forward,
                                    };
                                });
                                const forwarding = arms.every((a) => a.forward !== undefined);
                                let forwardedJoin: string | undefined;
                                if (forwarding) {
                                    // Every arm is a runtime lens that restores itself: the result
                                    // is whichever one ran, with no selector and no copied contents.
                                    forwardedJoin = fresh();
                                    variables.push({ name: forwardedJoin, type: type(id) });
                                    body.push(
                                        locals.declaration(forwardedJoin, type(id), zero(id)),
                                    );
                                    const enclosing = [...enclosingFinishes];
                                    arms.forEach((a) => {
                                        const plan = a.forward!;
                                        // The arm's lens, as a struct that restores itself.
                                        let struct: Expr;
                                        if (plan.kind === 'struct') struct = plan.expression!;
                                        else {
                                            storage.reset(a.state);
                                            const whole: Lens = {
                                                view: a.lens.view,
                                                finish: (output) => {
                                                    a.lens.finish(output);
                                                    for (let k = enclosing.length - 1; k >= 0; k--)
                                                        enclosing[k]!(output);
                                                },
                                            };
                                            struct = closureLens(whole, id, a.nested, true);
                                        }
                                        a.state = plan.after;
                                        a.nested.push(locals.assign(forwardedJoin!, struct));
                                    });
                                    enclosing.forEach((f) => consumed.add(f));
                                } else
                                    arms.forEach((a) => {
                                        storage.reset(a.state);
                                        a.nested.push(
                                            locals.assign(selected, String(a.index)),
                                            locals.assign(
                                                focus,
                                                read(storage.get(a.lens.view), input),
                                            ),
                                        );
                                    });
                                storage.reset(before);
                                merge(arms, body);
                                emitMatch(
                                    i.cases.map((arm) => arm.pattern),
                                    arms.map((arm) => arm.nested),
                                    subject,
                                    subjectLayout,
                                    body,
                                );
                                if (forwardedJoin) {
                                    lenses.set(i.out.id, {
                                        ...runtimeLens(forwardedJoin, id, noFinish),
                                        forwarded: { expression: forwardedJoin, rest: noFinish },
                                    });
                                    continue;
                                }
                                lenses.set(i.out.id, {
                                    view: joined,
                                    finish: (output) => {
                                        const current = storage.snapshot();
                                        const replacement = storage.get(joined);
                                        const restored = arms.map((arm) => {
                                            storage.reset(arm.state);
                                            before.forEach(
                                                (_, cell) => (cell.data = current.get(cell)!),
                                            );
                                            storage.put(arm.lens.view, replacement);
                                            const nested: Statement[] = [];
                                            arm.lens.finish(nested);
                                            normalize(arm.arm.restored, nested);
                                            return { nested, state: storage.snapshot() };
                                        });
                                        storage.reset(current);
                                        merge(restored, output);
                                        output.push({
                                            kind: 'if',
                                            arms: [
                                                ...restored.map((arm, n) => ({
                                                    condition: cc`${selected} == ${n}`,
                                                    body: arm.nested,
                                                })),
                                                { body: ['abort();'] },
                                            ],
                                        });
                                    },
                                });
                                continue;
                            }
                            declare(id, zero(id), body, name);
                            const before = storage.snapshot(),
                                outerVariables = variables.length;
                            // Each arm starts with the same lenses, and ends or moves on its own.
                            const pending = [loans, held].map((map) => ({
                                map,
                                entries: [...map],
                                gone: new Set<string>(),
                            }));
                            const arms = i.cases.map((arm, armIndex) => {
                                storage.reset(before);
                                for (const p of pending) {
                                    p.map.clear();
                                    p.entries.forEach(([key, lens]) => p.map.set(key, lens));
                                }
                                const nested: Statement[] = [];
                                select(arm, nested);
                                const result = block(arm.body, nested);
                                // An arm that always throws says nothing about what follows.
                                if (!arm.body.diverges) nested.push(locals.assign(name, result));
                                const state = storage.snapshot();
                                variables.length = outerVariables;
                                if (!arm.body.diverges)
                                    for (const p of pending)
                                        for (const [key] of p.entries)
                                            if (!p.map.has(key)) p.gone.add(key);
                                return { nested, state, diverges: !!arm.body.diverges };
                            });
                            const joining = arms.filter((arm) => !arm.diverges);
                            // A lens that ended or moved leaves nothing to join. Its storage
                            // may be freed, so no arm may be left reading it.
                            for (const p of pending)
                                for (const [key, lens] of p.entries) {
                                    if (!p.gone.has(key)) continue;
                                    p.map.delete(key);
                                    for (const arm of joining) {
                                        storage.reset(arm.state);
                                        storage.put(lens.view, {
                                            expression: zero(unit.id),
                                            layout: unit.id,
                                        });
                                        arm.state = storage.snapshot();
                                    }
                                }
                            storage.reset(before);
                            // A single arm can also produce branch-local storage versions.
                            const merge = (data: Data[], previous?: Data): Data => {
                                if (
                                    data.every(
                                        (d) => JSON.stringify(d) === JSON.stringify(data[0]),
                                    ) &&
                                    (joining.length > 1 ||
                                        JSON.stringify(data[0]) === JSON.stringify(previous))
                                )
                                    return data[0]!;
                                const first = data[0]!;
                                if (
                                    !Array.isArray(first) &&
                                    data.every(
                                        (d) => !Array.isArray(d) && d.layout === first.layout,
                                    )
                                ) {
                                    const phi = declare(first.layout, zero(first.layout), body);
                                    joining.forEach((arm, n) =>
                                        arm.nested.push(
                                            locals.assign(phi, read(data[n]!, first.layout)),
                                        ),
                                    );
                                    return { expression: phi, layout: first.layout };
                                }
                                const parts = data.map((d) => storage.parts(d));
                                if (
                                    !parts[0]?.length ||
                                    parts.some((p) => p.length !== parts[0]!.length)
                                )
                                    return unsupported('Storage version join requires an adapter');
                                return parts[0].map((_, n) =>
                                    merge(
                                        parts.map((p) => p[n]!),
                                        previous && storage.parts(previous)[n],
                                    ),
                                );
                            };
                            if (joining.length)
                                before.forEach(
                                    (previous, cell) =>
                                        (cell.data = merge(
                                            joining.map((a) => a.state.get(cell)!),
                                            previous,
                                        )),
                                );
                            emitMatch(
                                i.cases.map((arm) => arm.pattern),
                                arms.map((arm) => arm.nested),
                                subject,
                                subjectLayout,
                                body,
                            );
                            values.set(i.out.id, name);
                            continue;
                        }
                        case 'native':
                        case 'invoke': {
                            const calleeId = () =>
                                i.op === 'invoke'
                                    ? i.callee
                                    : unsupported('Native has no callable value');
                            if (i.detached) return unsupported('spawn has no C implementation');
                            // An indirect call goes through the callee record's entry; a
                            // direct call invokes its known member's wrapper itself.
                            if (
                                i.field !== undefined &&
                                !program.callables.some(
                                    (x) =>
                                        x.layout === outputLayouts.get(calleeId()) &&
                                        x.entries.some(
                                            (e) => e.field === i.field && e.abi === i.abi,
                                        ),
                                )
                            )
                                unsupported('Missing callable storage contract');
                            const w = program.wrappers.find((w) => w.id === i.wrapper)!;
                            const native = nativeCallOperation(i, w);
                            const abi = program.abis.find((a) => a.id === i.abi)!;
                            const isLens = layout(id).fields.some((f) => f.name === 'restore');
                            const adapters: { finish: (body: Statement[]) => void }[] = [];
                            // Lenses end like nested scopes, the last argument first.
                            const finishAdapters = (body: Statement[]) =>
                                borrowedCompletionOrder(adapters).forEach((a) => a.finish(body));
                            let args: Expr[] = [];
                            if (native?.name === 'dup') {
                                const lens = lenses.get(i.args[0]!)!;
                                const source = read(storage.get(lens.view), id);
                                expr = i.share ? shareValue(source, id) : duplicate(source, id);
                                adapters.push({ finish: lens.finish });
                            } else if (native?.name === 'size') {
                                const lens = lenses.get(i.args[0]!)!,
                                    vector = endpoint(outputLayouts.get(i.args[0]!)!, 'read');
                                expr = cc`(int64_t)${dot(read(storage.get(lens.view), vector), 'length')}`;
                                adapters.push({ finish: lens.finish });
                            } else if (native?.name === 'fst') {
                                const parent = lenses.get(i.args[0]!)!;
                                lenses.set(i.out.id, {
                                    view: storage.project(parent.view, [0]),
                                    finish: parent.finish,
                                });
                                continue;
                            } else {
                                args = i.args.map((v, n) => {
                                    if (!lenses.has(v)) return value(v);
                                    if (
                                        i.op === 'native'
                                            ? i.instance.type.tag === 'fn' &&
                                              i.instance.type.args[n]?.tag === 'flow' &&
                                              !!i.instance.type.args[n]?.owned
                                            : movesArgument(calleeId(), n)
                                    )
                                        // The callee ends it: hand over its whole restoration
                                        // and run nothing here after the call.
                                        return closureLens(
                                            lenses.get(v)!,
                                            abi.arguments[n]!,
                                            body,
                                            false,
                                        );
                                    const a = adapt(
                                        lenses.get(v)!,
                                        abi.arguments[n]!,
                                        isLens,
                                        body,
                                    );
                                    adapters.push(a);
                                    return a.expression;
                                });
                                if (
                                    i.field !== undefined ||
                                    w?.kind === 'invoke' ||
                                    w?.kind === 'adapt-lens-result'
                                )
                                    expr =
                                        i.field === undefined
                                            ? cc`${wrapperFunction(i.wrapper!)}(${
                                                  takesEnvironment(i.wrapper!)
                                                      ? dot(value(calleeId()), 'environment')
                                                      : 'NULL'
                                              }${joinCode(
                                                  args.map((a) => cc`, ${a}`),
                                                  '',
                                              )})`
                                            : cc`${dot(value(calleeId()), i.field)}(${dot(value(calleeId()), 'environment')}${joinCode(
                                                  args.map((a) => cc`, ${a}`),
                                                  '',
                                              )})`;
                                else if (w?.kind === 'host') {
                                    // A hosted operation has a generated trampoline that reads
                                    // the current instance and calls the host table. It always
                                    // returns its ABI's `returns` shape.
                                    expr = cc`${wrapperFunction(w.id)}(NULL${joinCode(
                                        args.map((a) => cc`, ${a}`),
                                        '',
                                    )})`;
                                } else if (w?.kind === 'native') {
                                    if (abi.error) {
                                        expr = cc`${wrapperFunction(w.id)}(NULL${joinCode(
                                            args.map((a) => cc`, ${a}`),
                                            '',
                                        )})`;
                                    } else {
                                        const op = requireImport(
                                            runtimeDefinition(
                                                program.semantic.program,
                                                w.definition,
                                            ),
                                            'c',
                                        ).name;
                                        const kind = abi.arguments.length
                                            ? layout(abi.arguments[0]!).kind
                                            : undefined;
                                        pure =
                                            // Dividing an Int can trap, so it is neither moved
                                            // nor dropped.
                                            (((infixImports.includes(op) &&
                                                (!['==', '!='].includes(op) || isDirect(kind!))) ||
                                                op === '%') &&
                                                !(
                                                    isIntegerStorage(kind) &&
                                                    (op === '/' || op === '%')
                                                )) ||
                                            op === '~-' ||
                                            op === 'toFloat' ||
                                            op === 'charCode' ||
                                            op === 'not';
                                        effect = !pure && op !== 'heapsize' && op !== '[::]';
                                        expr =
                                            simpleNative(op, args, id, abi.arguments) ??
                                            unsupported(cText`Native import ${w.definition}`);
                                    }
                                } else return unsupported('Disposer invocation');
                            }
                            if (abi.error) {
                                // A name of its own: the local passes see only what it calls.
                                const raised = cText`raised${raisedCounter++}`;
                                body.push(cc`${returns(abi)} ${raised} = ${expr};`);
                                const failure: Statement[] = [];
                                body.push({
                                    head: cText`if (__builtin_expect(${raised}.failed, 0))`,
                                    body: failure,
                                });
                                // The callee left its lenses as a return would, so what follows
                                // a return follows here too.
                                leave(
                                    cText`${raised}.as.error`,
                                    abi.error,
                                    i.unwind ?? [],
                                    failure,
                                    finishAdapters,
                                    !!i.uncaught,
                                );
                                declare(id, cc`${raised}.as.ok`, body, name, { pure: true });
                            } else
                                declare(id, expr, body, name, {
                                    pure: pure || removable,
                                    inline: pure,
                                    effect:
                                        effect || !!(i.field !== undefined || w?.kind !== 'native'),
                                });
                            values.set(i.out.id, name);
                            if (isLens) {
                                const rest = (body: Statement[]) => finishAdapters(body);
                                lenses.set(i.out.id, {
                                    ...runtimeLens(name, id, rest),
                                    forwarded: { expression: name, rest },
                                });
                            } else finishAdapters(body);
                            continue;
                        }
                        default:
                            return unsupported(
                                cText`Unknown operation ${(i as { op: string }).op}`,
                            );
                    }
                    declare(id, expr, body, name, { pure: pure || removable });
                    values.set(i.out.id, name);
                }
                if (tracked) enclosingFinishes.pop();
                // Everything it held went out with the throw.
                if (b.diverges) return zero(b.layout);
                if (lenses.has(b.result)) {
                    const lens = lenses.get(b.result)!;
                    // A forwarding join inside already ran this block's cleanup in its arms.
                    const cleanup = (body: Statement[]) => {
                        if (!consumed.has(finish)) finish(body);
                    };
                    lenses.set(b.result, {
                        view: lens.view,
                        finish: (body) => {
                            lens.finish(body);
                            cleanup(body);
                        },
                        ...(lens.forwarded
                            ? {
                                  forwarded: {
                                      expression: lens.forwarded.expression,
                                      rest: (body: Statement[]) => {
                                          lens.forwarded!.rest(body);
                                          cleanup(body);
                                      },
                                  },
                              }
                            : {}),
                    });
                    return '';
                }
                finish(body);
                return value(b.result);
            };
            const outputLayouts = new Map<string, string>();
            const outputTypes = new Map<string, SemanticFlow>();
            /** Whether the callee in `value` takes argument `n` as an owned lens. */
            const movesArgument = (value: string, n: number): boolean => {
                const t = outputTypes.get(value);
                if (t?.tag !== 'plain' || t.value.tag !== 'fn') return false;
                const argument = t.value.args[n];
                return argument?.tag === 'flow' && !!argument.owned;
            };
            /** Values whose type is shared: other holders may reference their allocations. */
            const sharedValues = new Set<string>();
            const index = (b: ConcreteBlock) =>
                b.instructions.forEach((i) => {
                    if ('out' in i && i.op !== 'trap') {
                        outputLayouts.set(i.out.id, i.out.layout);
                        outputTypes.set(i.out.id, i.out.type);
                    }
                    if ('out' in i && i.out.type.tag === 'plain' && i.out.type.mode === 'shared')
                        sharedValues.add(i.out.id);
                    if (i.op === 'scope') index(i.body);
                    if (i.op === 'aslens') index(i.cleanup);
                    if (i.op === 'case' || i.op === 'case-focus')
                        i.cases.forEach((a) => index(a.body));
                    if (i.op === 'try') {
                        outputLayouts.set(i.caught.id, i.caught.layout);
                        index(i.body);
                        index(i.handler);
                    }
                });
            index(c.body);
            /** Lens-valued instructions whose result is the function's returned lens. */
            const returned = new Set<string>();
            const markReturned = (b: ConcreteBlock, id: string): void => {
                returned.add(id);
                const found = b.instructions.find((s) => 'out' in s && s.out.id === id);
                if (found?.op === 'scope') markReturned(found.body, found.body.result);
                else if (found?.op === 'case' || found?.op === 'case-focus')
                    found.cases.forEach((a) => markReturned(a.body, a.body.result));
            };
            markReturned(c.body, c.body.result);
            const body: Statement[] = [...setup];
            const hold = (place: string, name: string, layoutId: string) => {
                const lens = runtimeLens(name, layoutId, noFinish);
                held.set(place, lens);
                places.set(place, lens.view);
            };
            c.parameters.forEach((p, i) => {
                if (p.lensPlace && ownsParameter(i)) hold(p.lensPlace, sources[i]!, p.layout);
            });
            c.captures.forEach((capture, i) => {
                const base = bindingName({ place: capture.place, path: [] });
                // The sole holder moves its captures out; a holder of a shared environment copies
                // them, so each call owns what it uses and the others still see theirs.
                const captured = cc`((${type(c.environment)} *)${'environment'})->capture${i}`;
                if (source?.captures[i]?.lens) {
                    // A closure holding a lens cannot be shared, so it is always moved out.
                    hold(capture.place, declare(capture.layout, captured, body), capture.layout);
                    return;
                }
                const name = declare(
                    capture.layout,
                    erasedEnvironment(c.captures)
                        ? zero(capture.layout)
                        : reaches(capture.layout)
                          ? cc`(${use('unique_context')}(${'environment'}) ? ${captured} : ${duplicate(captured, capture.layout)})`
                          : captured,
                    body,
                    base ? locals.reference(versionName(base)) : fresh(),
                );
                places.set(
                    capture.place,
                    storage.own({ expression: name, layout: capture.layout }),
                );
            });
            if (c.captures.length && !erasedEnvironment(c.captures))
                body.push(cc`${use('release_context')}(environment);`);
            const result = block(c.body, body);
            const forwardedResult = lenses.get(c.body.result)?.forwarded;
            const returnsForwarded =
                forwardedResult &&
                (() => {
                    // Nothing is left to restore: the struct already restores itself.
                    const saved = storage.snapshot(),
                        mark = variables.length;
                    const trial: Statement[] = [];
                    try {
                        forwardedResult.rest(trial);
                        flushParameters(trial);
                    } catch (error) {
                        if (error instanceof BackendDiagnostic) return false;
                        throw error;
                    } finally {
                        storage.reset(saved);
                        variables.length = mark;
                    }
                    return count(trial) === 0;
                })();
            if (c.body.diverges) {
                // Every path has returned already, which the compiler cannot always see.
                body.push('abort();');
            } else if (returnsForwarded) {
                body.push(locals.returnValue(returning(own, forwardedResult!.expression)));
            } else if (lenses.has(c.body.result)) {
                const out = closureLens(lenses.get(c.body.result)!, c.body.layout, body, true);
                body.push(cc`return ${returning(own, out)};`);
            } else {
                flushParameters(body);
                body.push(locals.returnValue(returning(own, result)));
            }
            const placed = locals.place(body);
            activeLocals = undefined;
            return {
                name: codes.get(c.id)!,
                signature: signature(c),
                body: loopSelfTailCalls(
                    {
                        name: codes.get(c.id)!,
                        parameters: c.parameters.map((p, i) => ({
                            name: naming.get(c.id)!.parameterNames[i]!,
                            type: type(p.layout),
                        })),
                        // Spelled here, since asking `zero` for it would keep the type.
                        unit: `(${names.get(unit.id)}){0}`,
                    },
                    mentionDeclared(suppressUnused(locals, placed, parameterNames)),
                ),
            };
        }),
    );
    // Helpers generated while emitting the entry adapter (result printing and drops) follow.
    const emittedHelpers = helpers.length;
    // Runtime functions declare what they call; the allocator mentions the counter.
    runtime?.functions.forEach((f) => refs.within(f.name, () => f.uses.forEach(use)));
    refs.within('allocate_context', () => {
        if (!options.boundary) use('live_contexts');
        use('laminar_out_of_memory');
    });
    if (!options.boundary) refs.within('release_context', () => use('live_contexts'));
    refs.within('reuse_context', () => {
        use('allocate_context');
        use('release_context');
    });
    functions.push(
        ...helpers,
        ...(runtime?.functions ?? []),
        {
            name: 'laminar_trap',
            signature:
                '_Noreturn void laminar_trap(const char *code, const char *message, const char *file, int64_t start, int64_t end)',
            body: [
                ...(options.boundary
                    ? [
                          'lm_instance *trapInstance = lm_current();',
                          {
                              head: 'if (trapInstance)',
                              body: ['lm_boundary_fail("deferred-type-error", message);'],
                          },
                      ]
                    : []),
                'fflush(stdout);',
                'fprintf(stderr, "laminar trap [%s]: %s\\n", code, message);',
                {
                    head: 'if (file)',
                    body: [
                        'fprintf(stderr, "%s:%lld-%lld\\n", file, (long long)start, (long long)end);',
                    ],
                },
                'exit(1);',
            ],
        },
        {
            // Host memory exhaustion is not a language error: say what failed and stop.
            name: 'laminar_out_of_memory',
            signature: 'void laminar_out_of_memory(const char *operation)',
            body: [
                ...(options.boundary ? ['lm_boundary_fail("allocation", operation);'] : []),
                'fflush(stdout);',
                `fprintf(stderr, "${outOfMemoryPrefix}%s\\n", operation);`,
                `exit(${outOfMemoryExitStatus});`,
            ],
        },
        {
            // Every allocation carries a reference count ahead of its payload. Owned data has
            // exactly one reference; a shared read adds one and each holder's drop removes one.
            name: 'allocate_context',
            signature: 'void *allocate_context(size_t size)',
            body: [
                // The header must not wrap the request around to a small allocation.
                {
                    head: 'if (size > SIZE_MAX - 2 * sizeof(size_t))',
                    body: ['laminar_out_of_memory("a heap allocation");'],
                },
                options.boundary
                    ? 'size_t *context = lm_runtime_alloc(size + 2 * sizeof *context);'
                    : 'size_t *context = malloc(size + 2 * sizeof *context);',
                { head: 'if (!context)', body: ['laminar_out_of_memory("a heap allocation");'] },
                ...(options.boundary ? [] : ['++live_contexts;']),
                '*context = 1;',
                'return context + 2;',
            ],
        },
        {
            name: 'retain_context',
            signature: 'void retain_context(void *context)',
            body: ['++((size_t *)context)[-2];'],
        },
        {
            name: 'unique_context',
            signature: '_Bool unique_context(void *context)',
            body: ['return ((size_t *)context)[-2] == 1;'],
        },
        {
            // An allocation with one owner, to hold a new value of `size` bytes.
            name: 'reuse_context',
            signature: 'void *reuse_context(void *context, size_t held, size_t size)',
            body: [
                { head: 'if (size <= held)', body: ['return context;'] },
                'release_context(context);',
                'return allocate_context(size);',
            ],
        },
        {
            name: 'release_context',
            signature: 'void release_context(void *context)',
            body: [
                {
                    head: options.boundary
                        ? 'if (!context)'
                        : 'if (!context || live_contexts == 0)',
                    body: ['abort();'],
                },
                'size_t *refs = (size_t *)context - 2;',
                { head: 'if (--*refs)', body: ['return;'] },
                ...(options.boundary ? [] : ['--live_contexts;']),
                options.boundary ? 'lm_runtime_free(refs);' : 'free(refs);',
            ],
        },
    );
    /**
     * Host ABI. Float and Bool pass by value; unit is omitted. A String argument is
     * a borrowed (bytes, length) pair that is copied; a String result is an owned
     * length-delimited `laminar_string *`, read with `laminar_string_data/length`
     * and freed with `laminar_string_free`. Any other value is an opaque owned
     * handle: passing it to an export transfers ownership, and `laminar_drop_<T>`
     * disposes of one the host keeps.
     */
    function libraryExports(exports: readonly CExport[]) {
        const header = [
            '#include <stddef.h>',
            '#include <stdbool.h>',
            '#include <errno.h>',
            '#include <stdint.h>',
            '/* Live Laminar heap cells; zero once every result has been released. */',
            'size_t laminar_live_allocations(void);',
        ];
        const out: TranslationUnit['functions'] = [
            {
                signature: 'size_t laminar_live_allocations(void)',
                body: [cc`return ${use('live_contexts')};`],
            },
        ];
        if (strings) {
            header.push(
                'typedef struct laminar_string laminar_string;',
                '/* The empty string is NULL; both accessors accept it. */',
                'const char *laminar_string_data(const laminar_string *s);',
                'size_t laminar_string_length(const laminar_string *s);',
                'void laminar_string_free(laminar_string *s);',
            );
            out.push(
                {
                    signature: `const char *laminar_string_data(const ${stringType} *s)`,
                    body: ['return s ? (const char *)s->bytes : "";'],
                },
                {
                    signature: `size_t laminar_string_length(const ${stringType} *s)`,
                    body: ['return s ? s->length : 0;'],
                },
                {
                    signature: `void laminar_string_free(${stringType} *s)`,
                    body: [cc`${use('string_drop')}(s);`],
                },
            );
        }
        const symbols = new Set<string>(),
            handles = new Map<string, string>();
        const claim = (symbol: string) => {
            identifier(symbol);
            if (symbols.has(symbol)) unsupported(`Duplicate host symbol ${symbol}`);
            symbols.add(symbol);
            return symbol;
        };
        // Handle names come from the semantic type, so they are stable and readable.
        const handle = (id: string): string => {
            const existing = handles.get(id);
            if (existing) return existing;
            // A data layout key is ['physical-layout', target, 'data', typeKey, ...].
            const key = JSON.parse(layout(id).key) as unknown[];
            const describe = (k: string): string => {
                const [tag, ...rest] = JSON.parse(k) as [string, ...unknown[]];
                if (tag === 'con') {
                    const args = (rest[1] as string[]).map(describe);
                    const nominal = rest[0] as string;
                    const declaration = decodeDeclarationIdentity(nominal);
                    let name = nominal;
                    if (declaration?.sourceId === defaultSourceId)
                        // A source checked on its own has no other module to tell apart.
                        name = declaration.path.join('_');
                    else if (declaration) {
                        // Keep readable declaration paths while distinct modules retain distinct handles.
                        // A fixed-width identity digest avoids exposing canonical host paths in the ABI.
                        let hash = 14695981039346656037n;
                        for (const char of declaration.sourceId)
                            hash = BigInt.asUintN(
                                64,
                                (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n,
                            );
                        name = `${declaration.path.join('_')}_${hash.toString(16).padStart(16, '0')}`;
                    }
                    return spellNominal(name, args).join('_');
                }
                if (tag === 'tuple')
                    return ['Tuple', ...(rest[0] as string[]).map(describe)].join('_');
                return type(id);
            };
            const readable =
                key[2] === 'data' && typeof key[3] === 'string' ? describe(key[3]) : type(id);
            // A nested type has dots in its name, as in `G.R`.
            const spelled = readable.replace(/[^A-Za-z0-9_]/g, '_');
            const name = claim(`laminar_${spelled}`);
            handles.set(id, name);
            const drop_ = claim(`laminar_drop_${spelled}`);
            header.push(`typedef struct ${name} ${name};`, `void ${drop_}(${name} *handle);`);
            const body: Statement[] = [`${type(id)} *cell = (${type(id)} *)(void *)handle;`];
            drop({ expression: '*cell', layout: id }, body);
            body.push(cc`${use('release_context')}(cell);`);
            declarations.push(`struct ${name};`);
            out.push({ signature: `void ${drop_}(struct ${name} *handle)`, body });
            return name;
        };
        const hostKind = (id: string) => {
            const l = layout(id);
            if (l.fields.some((f) => f.name === 'restore'))
                return unsupported('Lens values need a host borrow contract');
            return l.kind;
        };
        for (const e of exports) {
            const code = program.code.find((c) => c.id === program.entries[e.entry])!;
            const params: string[] = [],
                hostParams: string[] = [],
                body: Statement[] = [],
                args: string[] = [];
            code.parameters.forEach((p, n) => {
                if (p.lensPlace) unsupported('Lens parameters need a host borrow contract');
                const kind = hostKind(p.layout);
                if (kind === 'unit') return args.push(String(zero(p.layout)));
                if (isDirect(kind)) {
                    params.push(`${byValue[kind as keyof typeof byValue]} arg${n}`);
                    hostParams.push(
                        `${kind === 'bool' ? 'bool' : byValue[kind as keyof typeof byValue]} arg${n}`,
                    );
                    return args.push(`(${type(p.layout)})arg${n}`);
                }
                if (kind === 'string') {
                    params.push(`const char *arg${n}`, `size_t arg${n}_length`);
                    hostParams.push(`const char *arg${n}`, `size_t arg${n}_length`);
                    return args.push(`${use('string_new')}(arg${n}, arg${n}_length)`);
                }
                const name = handle(p.layout);
                params.push(`struct ${name} *arg${n}`);
                hostParams.push(`${name} *arg${n}`);
                body.push(
                    `${type(p.layout)} *cell${n} = (${type(p.layout)} *)(void *)arg${n};`,
                    `${type(p.layout)} value${n} = *cell${n};`,
                    `${use('release_context')}(cell${n});`,
                );
                args.push(`value${n}`);
            });
            const result = code.body.layout,
                kind = hostKind(result);
            const call = `${use(codes.get(code.id)!)}(NULL${args.map((a) => `, ${a}`).join('')})`;
            let returns: string, hostReturns: string;
            if (kind === 'unit') {
                returns = hostReturns = 'void';
                body.push(`(void)${call};`);
            } else if (isDirect(kind)) {
                returns = byValue[kind as keyof typeof byValue];
                hostReturns = kind === 'bool' ? 'bool' : returns;
                body.push(`return ${call};`);
            } else if (kind === 'string') {
                returns = `${stringType} *`;
                hostReturns = 'laminar_string *';
                body.push(`return ${call};`);
            } else {
                const name = handle(result);
                returns = `struct ${name} *`;
                hostReturns = `${name} *`;
                body.push(
                    `${type(result)} *cell = ${use('allocate_context')}(sizeof *cell);`,
                    `*cell = ${call};`,
                    `return (struct ${name} *)(void *)cell;`,
                );
            }
            const symbol = claim(e.symbol);
            const list = (p: string[]) => p.join(', ') || 'void';
            const declare = (r: string, p: string[]) =>
                `${r}${r.endsWith('*') ? '' : ' '}${symbol}(${list(p)})`;
            header.push(`${declare(hostReturns, hostParams)};`);
            out.push({ signature: declare(returns, params), body });
        }
        return { header, functions: out };
    }
    declarations.push(new Declaration('print_number', 'void print_number(double x);'));
    declarations.push(
        new Declaration(
            'laminar_trap',
            '_Noreturn void laminar_trap(const char *code, const char *message, const char *file, int64_t start, int64_t end);',
        ),
    );
    for (const f of intRuntime) {
        declarations.push(new Declaration(f.name, f.signature + ';'));
        refs.within(f.name, () => f.uses.forEach(use));
        functions.push(f);
    }
    functions.push({
        name: 'print_number',
        signature: 'void print_number(double x)',
        body: [
            { head: 'if (isnan(x))', body: ['fputs("{\\"number\\":\\"NaN\\"}", stdout);'] },
            {
                head: 'else if (isinf(x))',
                body: [
                    'fputs(x < 0 ? "{\\"number\\":\\"-Infinity\\"}" : "{\\"number\\":\\"Infinity\\"}", stdout);',
                ],
            },
            {
                head: 'else if (x == 0 && signbit(x))',
                body: ['fputs("{\\"number\\":\\"-0\\"}", stdout);'],
            },
            { head: 'else', body: ['printf("%.17g", x);'] },
        ],
    });
    if (options.boundary) {
        for (const entry of options.boundary.exports) emitBoundaryExport(entry);
        functions.push(...helpers.slice(emittedHelpers), ...boundaryHelpers);
        return {
            declarations: retainedDeclarations(),
            functions: retainedFunctions(functions),
        };
    }
    if (options.exports) {
        // Everything a host export mentions is a root: this code has no owner.
        const unit = libraryExports(options.exports);
        functions.push(...helpers.slice(emittedHelpers), ...unit.functions);
        return {
            declarations: retainedDeclarations(),
            functions: retainedFunctions(functions),
            header: unit.header,
        };
    }
    const main: Statement[] = [];
    const host = usesHost(imports);
    /** Run one entry, print what it returns and drop it. */
    const runEntry = (entry: string, v: string, body: Statement[]) => {
        const c = program.code.find((c) => c.id === entry)!;
        if (c.parameters.length) unsupported('Function entry requires an explicit host adapter');
        body.push(`${type(c.body.layout)} ${v} = ${use(codes.get(entry)!)}(NULL);`, `(void)${v};`);
        // With host output on stdout, a record separator (U+001E) introduces each result.
        if (host) body.push("putchar('\\x1e');");
        print(v, c.body.layout, body);
        body.push("putchar('\\n');");
        drop({ expression: v, layout: c.body.layout }, body);
    };
    if (options.dispatch) {
        // Each entry is a function of its own, and the argument picks the one to run.
        const cases: string[] = [];
        program.entries.forEach((entry, i) => {
            const name = packageNames.unique(`test_${i}`);
            const body: Statement[] = [];
            refs.within(name, () => runEntry(entry, 'result0', body));
            functions.push({ name, signature: `static void ${name}(void)`, body });
            cases.push(`case ${i}: ${use(name)}(); break;`);
        });
        main.push('if (argc != 2) return 2;', {
            head: 'switch (strtol(argv[1], NULL, 10))',
            body: [...cases, 'default: return 2;'],
        });
    } else for (const entry of program.entries) runEntry(entry, `result${main.length}`, main);
    main.push({ head: cText`if (${use('live_contexts')} != 0)`, body: ['abort();'] }, 'return 0;');
    use('main'); // the program's only root; every other function is reached from it
    const parameters = options.dispatch ? 'int argc, char **argv' : 'void';
    functions.push({ name: 'main', signature: `int main(${parameters})`, body: main });
    functions.push(...helpers.slice(emittedHelpers));
    return { declarations: retainedDeclarations(), functions: retainedFunctions(functions) };
}
