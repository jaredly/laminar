import { runtimeDefinition } from '@/src/runtime-services.ts';
import { verifyIR } from '@/src/verification.ts';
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
import { type Cell, type Data, type View } from './storage.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import { type SlotRef, positions } from '@/src/typed-ir/typed-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import type { LowerContext } from './lower/context.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { equalityFamily } from './lower/equality.ts';
import { storageFamily } from './lower/storage.ts';
import {
    endpoint as sharedEndpoint,
    sumParts as sharedSumParts,
} from '@/src/backend/lens-storage.ts';
import {
    suppressUnused,
    type FunctionContext,
    type Handler,
    type Lens,
    type Lowered,
    type Variable,
} from './lower/function.ts';
import { projectionFamily } from './lower/projections.ts';
import { closureFamily } from './lower/closures.ts';
import { callFamily } from './lower/calls.ts';
import {
    blockCleanup,
    borrowLoan,
    finishedLens,
    giveLens,
    indexOutputs,
    markReturned,
    readingOf,
} from '@/src/backend/lowering-frame.ts';
import { matchFamily } from './lower/matches.ts';
import { constructFamily } from './lower/constructs.ts';
import { ownershipFamily } from './lower/ownership.ts';
import { nativeFamily } from './lower/natives.ts';
import { wrapperFamily } from './lower/wrappers.ts';
import { printFamily } from './lower/print.ts';
import { unionFamily } from './lower/unions.ts';
import { vectorFamily } from './lower/vectors.ts';
import { cSyntax, identifier, type Statement, type TranslationUnit } from './syntax.ts';
import { Locals } from '@/src/backend/imperative/locals.ts';
import { derefText, memberText, same, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, visit } from '@/src/backend/imperative/statements.ts';
import { stringRuntime, stringType } from './strings.ts';
import { intRuntime } from './numbers.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { importName, requireImport, usesHost } from '@/src/runtime-imports.ts';
import { functionNames } from '@/src/backend/names.ts';
import { localNames, takesName } from '@/src/backend/local-names.ts';
import { layoutNames, unionTagNames } from '@/src/backend/type-names.ts';
import { CNames, importReserved, cScalars } from './names.ts';
import type { CBoundaryOptions } from '@/src/backend/boundary-plan.ts';

const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-c', message);
};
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
    const sumParts = (id: string) => sharedSumParts(layout, id);
    const endpoint = (id: string, which: 'read' | 'replacement') =>
        sharedEndpoint(layout, program, unsupported, id, which);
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
        new Declaration('lm_permanent', 'static int lm_permanent = 0;'),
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
        reaches: (id) => reaches(id),
        print: (expr, id, body) => print(expr, id, body),
        shareValue: (expr, id) => shareValue(expr, id),
        sumParts: (id) => sumParts(id),
        sumValue: (expression, id) => sumValue(expression, id),
        sumWriteBack: (expression, id, replacement, body) =>
            sumWriteBack(expression, id, replacement, body),
        nextHelper: () => helperCounter++,
        nextRaised: () => raisedCounter++,
        backingTypes,
        noFinish: (body) => noFinish(body),
        takesEnvironment: (id) => takesEnvironment(id),
        wrapperFunction: (id) => wrapperFunction(id),
        get resultAdapters() {
            return resultAdapters;
        },
        get nativeCodes() {
            return nativeCodes;
        },
        converted: (error, from, to) => converted(error, from, to),
        optimize: options.optimize,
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
    const { storage, read, noFinish, sumValue, sumWriteBack, incoming, flush } = storageFamily(ctx);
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
    /**
     * The code of each constant (`IRUnit.constant`). Its function builds the value, which is
     * built once, when the program is loaded, into storage that is never released: a read gives
     * one more reference to it, as a shared read of any value does, and its holders' drops
     * balance that and leave the loader's own reference. Everything the builder allocates is
     * made apart from the heap's accounting (`lm_permanent`) and with a count no holder can
     * bring to zero, so nothing ever frees it, nor reuses it in place, nor counts it as a leak,
     * and no instance of a host owns it.
     */
    const constantUnits = new Set(
        program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    const permanentCodes = program.code.filter(
        (c) => c.function !== undefined && constantUnits.has(c.unit) && !c.parameters.length,
    );
    const permanent = new Map(
        permanentCodes.map((c) => {
            const name = codes.get(c.id)!;
            return [
                c.id,
                {
                    code: c,
                    reader: name,
                    build: packageNames.unique(`${name}_build`),
                    pool: packageNames.unique(`${name}_pool`),
                },
            ] as const;
        }),
    );
    // Each constant's storage is a variable of its own, set by the loader.
    for (const kept of permanent.values())
        refs.within(kept.pool, () => {
            declarations.push(
                new Declaration(kept.pool, `static ${type(kept.code.body.layout)} ${kept.pool};`),
            );
        });
    const functions: TranslationUnit['functions'] = program.code.flatMap((c) =>
        refs.within(codes.get(c.id)!, () => {
            // A value nothing reads is never spelled, so it mentions no types.
            const values = new Map<string, Expr | (() => Expr)>(),
                lenses = new Map<string, Lens>(),
                places = new Map<string, View>();
            const locals = new Locals(cSyntax);
            activeLocals = locals;
            let counter = 0;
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
            const handlers: Handler[] = [];
            /** Owned lenses this function was handed, by place, until it ends or moves them. */
            const held = new Map<string, Lens>();
            const sourceUnit = program.semantic.program.units.find((u) => u.id === c.unit)!;
            const source = sourceUnit.functions.find((f) => f.id === c.function);
            const reading = readingOf(sourceUnit, source);
            const ownsParameter = (n: number): boolean => {
                const argument = source?.type.args[n];
                return argument?.tag === 'flow' && argument.lensMode === 'own';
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
            const parameters: FunctionContext['parameters'] = [];
            // Incoming lenses as passed, so a call that needs the same lens can forward one.
            const physicalLenses: { expression: string; layout: string; data: Data }[] = [];
            // A lens that is only read is left as it was: what it is of may be shared.
            const flushParameters = (body: Statement[]) =>
                parameters.forEach(
                    (p) => p.readOnly || flush(p.expression, p.layout, storage.get(p.view), body),
                );
            const ref = (s: SlotRef) =>
                storage.project(
                    places.get(s.place) ?? unsupported('Unavailable C place'),
                    positions(s.path),
                );
            const spelled = (v: Expr | (() => Expr) | undefined): Expr | undefined =>
                typeof v === 'function' ? v() : v;
            const value = (id: string): Expr =>
                spelled(values.get(id)) ?? unsupported('Indirect/function value requires phase 6');
            /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
            const enclosingFinishes: ((body: Statement[]) => void)[] = [];
            /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
            const consumed = new Set<(body: Statement[]) => void>();
            const loans = new Map<string, Lens>();
            const outputLayouts = new Map<string, string>();
            const outputTypes = new Map<string, SemanticFlow>();
            /** Values whose type is shared: other holders may reference their allocations. */
            const sharedValues = new Set<string>();
            /** Lens-valued instructions whose result is the function's returned lens. */
            const returned = new Set<string>();
            const fn: FunctionContext = {
                c,
                values,
                lenses,
                places,
                locals,
                contexts: 0,
                fresh,
                sources,
                bindingName,
                versionName,
                hint,
                parameterNames,
                variables,
                lensSlots,
                own,
                handlers,
                held,
                source,
                ownsParameter,
                reading,
                declaredLayouts,
                mentionDeclared,
                declare,
                cell,
                setup,
                inPlaceCells,
                homes,
                parameters,
                physicalLenses,
                flushParameters,
                ref,
                spelled,
                value,
                enclosingFinishes,
                consumed,
                loans,
                outputLayouts,
                outputTypes,
                sharedValues,
                returned,
                rememberHome: (...args) => rememberHome(...args),
                home: (...args) => home(...args),
                through: (...args) => through(...args),
                writeBack: (...args) => writeBack(...args),
                bind: (...args) => bind(...args),
                copied: (...args) => copied(...args),
                nothing: (...args) => nothing(...args),
                fieldLayout: (...args) => fieldLayout(...args),
                settle: (...args) => settle(...args),
                open: (...args) => open(...args),
                openScattered: (...args) => openScattered(...args),
                enterFocus: (...args) => enterFocus(...args),
                homogeneous: (...args) => homogeneous(...args),
                sameStorage: (...args) => sameStorage(...args),
                closureLens: (...args) => closureLens(...args),
                runtimeLens: (...args) => runtimeLens(...args),
                forwardable: (...args) => forwardable(...args),
                adapt: (...args) => adapt(...args),
                literal: (...args) => literal(...args),
                matches: (...args) => matches(...args),
                emitMatch: (...args) => emitMatch(...args),
                leave: (...args) => leave(...args),
                joinPaths: (...args) => joinPaths(...args),
                block: (...args) => block(...args),
            };
            const {
                rememberHome,
                home,
                through,
                writeBack,
                bind,
                copied,
                nothing,
                fieldLayout,
                settle,
                open,
                openScattered,
                enterFocus,
            } = projectionFamily(ctx, fn);
            const { homogeneous, sameStorage, closureLens, runtimeLens, lowerClosure } =
                closureFamily(ctx, fn);
            const { forwardable, forwardsQuietly, adapt, lowerCall } = callFamily(ctx, fn);
            const { literal, matches, emitMatch, leave, joinPaths, lowerBranch } = matchFamily(
                ctx,
                fn,
            );
            const { lowerConstruct } = constructFamily(ctx, fn);
            c.parameters.forEach((p, i) => {
                // An owned lens is not written back for the caller: it ends here, or moves on.
                if (p.lensPlace && ownsParameter(i)) return;
                if (p.lensPlace) {
                    const view = incoming(sources[i]!, p.layout);
                    places.set(p.lensPlace, view);
                    parameters.push({
                        expression: sources[i]!,
                        layout: p.layout,
                        view,
                        readOnly: reading.places.has(p.lensPlace),
                    });
                    physicalLenses.push({
                        expression: sources[i]!,
                        layout: p.layout,
                        data: storage.get(view),
                    });
                } else
                    bind(p.pattern, { expression: sources[i]!, layout: p.layout }, undefined, true);
            });
            const block = (b: ConcreteBlock, body: Statement[]): Expr => {
                const finish = blockCleanup(
                    b,
                    { loans, held },
                    (slot, body) => {
                        drop(storage.get(ref(slot)), body);
                        storage.put(ref(slot), { expression: zero(unit.id), layout: unit.id });
                    },
                    unsupported,
                );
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
                        borrowLoan(
                            { loans, places },
                            program.semantic.program.units.find((u) => u.id === c.unit)?.loans ??
                                [],
                            i.loan,
                            lenses.get(i.lens)!,
                            unsupported,
                        );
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
                        giveLens({ lenses, loans, held }, i.out.id, i.from, unsupported);
                        continue;
                    }
                    const hinted = hint(i, (id) => lensSlots.get(id));
                    const id = i.out.layout,
                        name =
                            hinted && takesName(i)
                                ? locals.reference(versionName(hinted))
                                : fresh();
                    let lowered: Lowered | undefined;
                    switch (i.op) {
                        case 'aslens':
                        case 'constant':
                        case 'string':
                        case 'construct':
                        case 'tuple':
                        case 'copy-read':
                        case 'scalar-read':
                        case 'move':
                        case 'acquire':
                        case 'lens-tuple':
                        case 'lens-construct':
                        case 'swap':
                            lowered = lowerConstruct(i, body, id, name);
                            break;
                        case 'make-callable':
                            lowered = lowerClosure(i, body, id);
                            break;
                        case 'throw':
                        case 'try':
                        case 'scope':
                        case 'case':
                        case 'case-focus':
                            lowered = lowerBranch(i, body, id, name);
                            break;
                        case 'native':
                        case 'invoke':
                            lowered = lowerCall(i, body, id, name);
                            break;
                        default:
                            return unsupported(
                                cText`Unknown operation ${(i as { op: string }).op}`,
                            );
                    }
                    if (!lowered) continue;
                    declare(id, lowered.expr, body, name, {
                        pure: lowered.pure || lowered.removable,
                    });
                    values.set(i.out.id, name);
                }
                if (tracked) enclosingFinishes.pop();
                // Everything it held went out with the throw.
                if (b.diverges) return zero(b.layout);
                if (lenses.has(b.result)) {
                    lenses.set(b.result, finishedLens(lenses.get(b.result)!, finish, consumed));
                    return '';
                }
                finish(body);
                return value(b.result);
            };
            indexOutputs(c.body, outputLayouts, outputTypes, (out) => {
                if (out.type.tag === 'plain' && out.type.mode === 'shared')
                    sharedValues.add(out.id);
            });
            markReturned(returned, c.body, c.body.result);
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
            // Nothing is left to restore: the struct already restores itself.
            const returnsForwarded = forwardedResult && forwardsQuietly(forwardedResult.rest);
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
            const lowered = {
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
            const kept = permanent.get(c.id);
            if (!kept) return [lowered];
            // The function that was lowered is the builder. The name that readers call is a
            // function that gives the value the loader kept.
            const reader = cc`return ${shareValue(kept.pool, c.body.layout)};`;
            use(kept.pool);
            use(kept.build);
            return [
                {
                    name: kept.build,
                    signature: String(lowered.signature).replace(
                        `${kept.reader}(void *environment`,
                        `${kept.build}(void *environment`,
                    ),
                    body: lowered.body,
                },
                { ...lowered, body: ['(void)environment;', reader] },
            ];
        }),
    );
    // Helpers generated while emitting the entry adapter (result printing and drops) follow.
    const emittedHelpers = helpers.length;
    // Runtime functions declare what they call; the allocator mentions the counter.
    runtime?.functions.forEach((f) => refs.within(f.name, () => f.uses.forEach(use)));
    refs.within('allocate_context', () => {
        if (!options.boundary) use('live_contexts');
        if (permanent.size) use('lm_permanent');
        use('laminar_out_of_memory');
    });
    refs.within('release_context', () => {
        if (!options.boundary) use('live_contexts');
        if (permanent.size) use('lm_permanent');
    });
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
                // What a constant holds is no one's to count or free: no instance owns it, and
                // no holder's count can reach zero.
                ...(permanent.size
                    ? [
                          {
                              head: 'if (lm_permanent)',
                              body: [
                                  'size_t *kept = malloc(size + 2 * sizeof *kept);',
                                  {
                                      head: 'if (!kept)',
                                      body: ['laminar_out_of_memory("a heap allocation");'],
                                  },
                                  '*kept = SIZE_MAX / 2;',
                                  'return kept + 2;',
                              ],
                          },
                      ]
                    : []),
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
            // A constant's count is never written, so holders on any thread only read it.
            body: permanent.size
                ? [
                      'size_t *refs = (size_t *)context - 2;',
                      { head: 'if (*refs < SIZE_MAX / 4)', body: ['++*refs;'] },
                  ]
                : ['++((size_t *)context)[-2];'],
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
                // While the constants are built, a release is the builder giving up a buffer
                // that it outgrew, which nothing else holds.
                ...(permanent.size
                    ? [
                          {
                              head: 'if (lm_permanent)',
                              body: [
                                  'size_t *outgrown = (size_t *)context - 2;',
                                  {
                                      head: 'if (*outgrown == SIZE_MAX / 2)',
                                      body: ['free(outgrown);'],
                                  },
                                  'return;',
                              ],
                          },
                      ]
                    : []),
                {
                    head:
                        options.boundary || permanent.size
                            ? 'if (!context)'
                            : 'if (!context || live_contexts == 0)',
                    body: ['abort();'],
                },
                'size_t *refs = (size_t *)context - 2;',
                // A constant is never released: its count is far above any holder's.
                ...(permanent.size
                    ? [{ head: 'if (*refs >= SIZE_MAX / 4)', body: ['return;'] }]
                    : []),
                ...(permanent.size && !options.boundary
                    ? [{ head: 'if (live_contexts == 0)', body: ['abort();'] }]
                    : []),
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
            const read = `${use(codes.get(code.id)!)}(NULL${args.map((a) => `, ${a}`).join('')})`;
            // A host gets a value of its own. A constant's is the program's, shared by every
            // read and kept for good, so the host takes a copy and the read is given back.
            let call = read;
            if (permanent.has(code.id) && reaches(result)) {
                body.push(`${type(result)} shared = ${read};`);
                body.push(cc`${type(result)} owned = ${duplicate('shared', result)};`);
                drop({ expression: 'shared', layout: result }, body);
                call = 'owned';
            }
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
    /**
     * The loader builds the constants that something reachable reads, before anything runs: at
     * load, when no instance is current and no thread has started. It runs the builders once.
     */
    function loadConstants(): void {
        const live = retained();
        const loaded = [...permanent.values()].filter((p) => live.has(p.reader));
        if (!loaded.length) return;
        refs.within('lm_load_constants', () => {
            use('lm_permanent');
            for (const p of loaded) {
                use(p.build);
                use(p.pool);
            }
        });
        use('lm_load_constants');
        functions.push({
            name: 'lm_load_constants',
            signature: '__attribute__((constructor)) static void lm_load_constants(void)',
            body: [
                'lm_permanent = 1;',
                ...loaded.map((p) => `${p.pool} = ${p.build}(NULL);`),
                'lm_permanent = 0;',
            ],
        });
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
        loadConstants();
        return {
            declarations: retainedDeclarations(),
            functions: retainedFunctions(functions),
        };
    }
    if (options.exports) {
        // Everything a host export mentions is a root: this code has no owner.
        const unit = libraryExports(options.exports);
        functions.push(...helpers.slice(emittedHelpers), ...unit.functions);
        loadConstants();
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
    loadConstants();
    return { declarations: retainedDeclarations(), functions: retainedFunctions(functions) };
}
