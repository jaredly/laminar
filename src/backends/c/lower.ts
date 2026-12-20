import { runtimeDefinition } from '@/src/runtime-services.ts';
import { verifyIR } from '@/src/verification.ts';
import { errorRowMapping, forwardedErrorCleanup } from '@/src/optimized-ir/errors.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptors, layoutReportingDescriptor, reportingName } from '@/src/reporting.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import { decodeDeclarationIdentity, defaultSourceId } from '@/src/frontend/identity.ts';
import {
    maxCollectionLength,
    maxCollectionBytes,
    arrayResourceMessage,
    outOfMemoryExitStatus,
    outOfMemoryPrefix,
} from '@/src/resource-limits.ts';
import { constructorArity, spellNominal } from '@/src/concrete-ir/layout-definitions.ts';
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
import { Storage, type Cell, type Data, type Leaf, type View } from './storage.ts';
import { boxLayout, boxedUnion, boxPart } from '@/src/backend/storage.ts';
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
import { cSyntax, identifier, type Statement, type TranslationUnit } from './syntax.ts';
import { Locals } from '@/src/backend/imperative/locals.ts';
import { derefText, isExpr, memberText, same, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, isScope, mapScope, visit } from '@/src/backend/imperative/statements.ts';
import { appendFunction, cBytes, stringRuntime, stringType } from './strings.ts';
import { intOperators, intRuntime } from './numbers.ts';
import { wordConversions, wordOperations } from '@/src/backend/words.ts';
import { isIntegerStorage, isWordStorage } from '@/src/scalars.ts';
import { cChar, cScalar, cWord } from './syntax.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { importName, infixImports, requireImport, usesHost } from '@/src/runtime-imports.ts';
import { functionNames } from '@/src/backend/names.ts';
import { localNames, takesName } from '@/src/backend/local-names.ts';
import { layoutNames, unionTagNames } from '@/src/backend/type-names.ts';
import { CNames, importReserved, cScalars } from './names.ts';
import type {
    CBoundaryExportPlan,
    CBoundaryOptions,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    cUnionNames,
    cUnionTypeName,
    LM_WIRE_MAX_DEPTH,
    mapConcreteCase,
    wireDeep,
} from '@/src/backend/boundary-wire.ts';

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
    const storage = new Storage((s) => {
        const wrapped = onlyCase(s.layout);
        if (wrapped) return splitWrapper(s, wrapped);
        return layout(s.layout).fields.map((f, i) => {
            if (f.kind !== 'value' || !f.name.startsWith('item'))
                return unsupported('Non-data projection');
            return {
                expression: field(s.expression, i),
                layout: f.layout,
                ...(s.address
                    ? {
                          address: cc`&(*${s.address}).item${i}`,
                          lvalue: field(star(s.address), i),
                          ...(s.heap ? { heap: true } : {}),
                      }
                    : {}),
            };
        });
    });
    /** What a wrapper holds, as storage, then the box it is in if it is boxed. */
    const splitWrapper = (s: Leaf, held: ReturnType<typeof variant>): Data[] => {
        if (s.scattered) {
            // Its parts are what the lens points at, read and written where they are.
            const { lens, layout: lensLayout } = s.scattered;
            const pointers = sumParts(lensLayout)!.pointers.sort((a, b) => a.index - b.index);
            const leaf = (q: (typeof pointers)[number]): Data => ({
                expression: star(dot(lens, q.name)),
                layout: q.layout,
                address: dot(lens, q.name),
                heap: true,
            });
            if (pointers.length)
                return [pointers[0]!.name.includes('_') ? pointers.map(leaf) : leaf(pointers[0]!)];
        }
        const slot = variantField(s.expression, 0);
        if (held.boxed)
            return [
                {
                    expression: star(slot),
                    layout: held.layout,
                    address: slot,
                    heap: true,
                },
                { expression: slot, layout: boxLayout(s.layout) },
            ];
        const place = s.address ? variantField(star(s.address), 0) : undefined;
        return [
            {
                expression: slot,
                layout: held.layout,
                ...(place
                    ? {
                          address: cc`&${place}`,
                          lvalue: place,
                          ...(s.heap ? { heap: true } : {}),
                      }
                    : {}),
            },
        ];
    };
    /** A split wrapper as a value again, in the box it came in if it has one. */
    const rewrap = (data: Data[], id: string): Expr => {
        const held = onlyCase(id)!;
        const contents = read(data[0]!, held.layout);
        const box = boxPart(data);
        if (!box) return cc`(${type(id)}){.tag=${tagValue(id, 0)}, .as.v0=${contents}}`;
        // A helper, so that what is held is all read before any of it is overwritten.
        const key = cText`rewrap:${id}`;
        let name = unionHelpers.get(key);
        if (!name) {
            const helper = (name = cText`rewrap_${spelling(id)}`);
            unionHelpers.set(key, helper);
            use(helper);
            refs.within(helper, () => {
                const signature = cText`${type(id)} ${helper}(${type(boxLayout(id))}box, ${type(held.layout)} value)`;
                declarations.push(new Declaration(helper, signature + ';'));
                helpers.push({
                    name: helper,
                    signature,
                    body: [
                        '*box = value;',
                        cText`return (${type(id)}){.tag=${tagValue(id, 0)}, .as.v0=box};`,
                    ],
                });
            });
        } else use(name);
        return cc`${name}(${box.expression}, ${contents})`;
    };
    const read = (data: Data, id: string): Expr => {
        if (layout(id).kind === 'unit') return zero(id);
        if (!Array.isArray(data) && data.layout === id) return data.expression;
        if (Array.isArray(data) && onlyCase(id)) return rewrap(data, id);
        const parts = storage.parts(data),
            fields = layout(id).fields;
        if (!fields.length || parts.length !== fields.length)
            return unsupported('Mismatched storage read');
        return cc`(${type(id)}){${
            joinCode(
                parts.map((d, i) => read(d, (fields[i] as { layout: string }).layout)),
                ', ',
            ) || '0'
        }}`;
    };
    /** A scattered constructor lens: a tag plus a pointer to each payload field. */
    const sumParts = (
        id: string,
    ):
        | {
              union: string;
              pointers: { name: string; variant: number; index: number; layout: string }[];
          }
        | undefined => {
        const l = layout(id);
        const tag = l.fields.find((f) => f.kind === 'tag');
        if (tag?.kind !== 'tag') return undefined;
        return {
            union: tag.layout,
            pointers: l.fields.flatMap((f) => {
                const m = /^v(\d+)(?:_(\d+))?$/.exec(f.name);
                return f.kind === 'pointer' && f.layout && m
                    ? [
                          {
                              name: f.name,
                              variant: Number(m[1]),
                              index: m[2] === undefined ? 0 : Number(m[2]),
                              layout: f.layout,
                          },
                      ]
                    : [];
            }),
        };
    };
    const endpoint = (id: string, which: 'read' | 'replacement'): string => {
        const scattered = sumParts(id);
        if (scattered) return scattered.union;
        const l = layout(id),
            f = l.fields.find((f) => f.name === which) ?? l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout) return f.layout;
        const abi = l.fields.find((f) => f.name === 'restore');
        if (abi?.kind !== 'code') return unsupported('Missing restoration ABI');
        if (which === 'replacement')
            return program.abis.find((a) => a.id === abi.abi)!.arguments[0]!;
        const children = l.fields
            .filter((f) => f.name.startsWith('item'))
            .map((f) => endpoint((f as { layout: string }).layout, which));
        return (
            program.layouts.find(
                (l) =>
                    l.kind === 'record' &&
                    l.fields.length === children.length &&
                    l.fields.every((f, i) => f.kind === 'value' && f.layout === children[i]),
            )?.id ?? unsupported('Missing lens read aggregate')
        );
    };
    const noFinish = (_body: Statement[]) => {};
    /** The union value a scattered lens currently denotes, read through its field pointers. */
    const sumValue = (expression: Expr, id: string): Expr => {
        const parts = sumParts(id)!;
        const arms = layout(parts.union).fields.map((_, k) => {
            const v = variant(parts.union, k);
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
            const contents: Expr =
                pointers.length === 0
                    ? zero(v.layout)
                    : pointers[0]!.name.includes('_')
                      ? cc`(${type(v.layout)}){${joinCode(
                            pointers.map((p) => star(dot(expression, p.name))),
                            ', ',
                        )}}`
                      : star(dot(expression, pointers[0]!.name));
            return cc`(${type(parts.union)}){.tag=${tagValue(parts.union, k)}, .as.v${k}=${contents}}`;
        });
        return arms.reduceRight((rest, arm, k) =>
            k === arms.length - 1
                ? arm
                : cc`(${dot(expression, 'tag')} == ${tagValue(parts.union, k)} ? ${arm} : ${rest})`,
        );
    };
    /** Write a replacement union back through a scattered lens's field pointers. */
    const sumWriteBack = (expression: Expr, id: string, replacement: Expr, body: Statement[]) => {
        const parts = sumParts(id)!;
        body.push({
            head: cc`if (${dot(replacement, 'tag')} != ${dot(expression, 'tag')})`,
            body: ['abort();'],
        });
        layout(parts.union).fields.forEach((_, k) => {
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
            if (!pointers.length) return;
            const payloadOf = payload(replacement, parts.union, k);
            body.push({
                head: cc`if (${dot(replacement, 'tag')} == ${tagValue(parts.union, k)})`,
                body: pointers.map((p) =>
                    pointers[0]!.name.includes('_')
                        ? cc`*${dot(expression, p.name)} = ${dot(payloadOf, `item${p.index}`)};`
                        : cc`*${dot(expression, p.name)} = ${payloadOf};`,
                ),
            });
        });
    };
    const incoming = (expression: Expr, id: string): View => {
        if (sumParts(id))
            return storage.own({
                expression: sumValue(expression, id),
                layout: sumParts(id)!.union,
                scattered: { lens: expression, layout: id },
            });
        const l = layout(id),
            f = l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout)
            return storage.own({
                expression: star(dot(expression, 'read')),
                layout: f.layout,
                address: dot(expression, 'read'),
                heap: true,
            });
        return l.fields
            .filter((f) => f.name.startsWith('item'))
            .map((f) => incoming(dot(expression, f.name), (f as { layout: string }).layout));
    };
    const flush = (expression: Expr, id: string, data: Data, body: Statement[]) => {
        const l = layout(id),
            f =
                l.fields.find((f) => f.name === 'replacement') ??
                l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout) {
            // An address denotes a live read of that exact storage, not a
            // snapshot. Restoring it to itself cannot change the owner.
            if (
                !Array.isArray(data) &&
                data.layout === f.layout &&
                same(data.address, dot(expression, f.name))
            )
                return;
            body.push(cc`${star(dot(expression, f.name))} = ${read(data, f.layout)};`);
            return;
        }
        const parts = storage.parts(data);
        l.fields
            .filter((f) => f.name.startsWith('item'))
            .forEach((f, i) =>
                flush(dot(expression, f.name), (f as { layout: string }).layout, parts[i]!, body),
            );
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
    // Union operations are recursive C functions, generated once per layout on first use.
    const unionHelpers = new Map<string, string>();
    const unionHelper = (
        kind:
            | 'drop'
            | 'dup'
            | 'share'
            | 'print'
            | 'char_list'
            | 'panic'
            | 'assert'
            | 'round'
            | 'host_print'
            | 'host_write'
            | 'host_key'
            | 'host_random'
            | 'host_input',
        id: string,
        result: () => string,
        generate: (body: Statement[]) => void,
        parameter: () => string = () => type(id),
    ): string => {
        const key = cText`${kind}:${id}`;
        const existing = unionHelpers.get(key);
        if (existing) return use(existing);
        const name = cText`${kind}_${spelling(id)}`;
        unionHelpers.set(key, name);
        use(name);
        // The signature's types are the helper's, not its first caller's.
        refs.within(name, () => {
            const returned = result();
            const signature = cText`${returned}${returned.endsWith('*') ? '' : ' '}${name}(${parameter()} value)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = ['(void)value;'];
            generate(body);
            helpers.push({ name, signature, body });
        });
        return name;
    };
    const conversions = new Map<string, string>();
    /**
     * An error as one of a larger union, whose cases are numbered differently. What a case
     * holds is moved, boxes and all.
     */
    const converted = (error: Expr, from: string, to: string): Expr => {
        if (from === to) return error;
        // Singleton injections carry no tag choice. Transfer the original payload
        // without copying or releasing it; the expression is evaluated once.
        if (layout(from).fields.length === 1) {
            const mapping = errorRowMapping(
                layout(from).fields.map((f) => f.name),
                layout(to).fields.map((f) => f.name),
            );
            const at = mapping.cases[0]!.to;
            if (at < 0) return unsupported('An error its handler does not expect');
            return cc`(${type(to)}){.tag = ${tagValue(to, at)}, .as.v${at} = ${dot(dot(error, 'as'), 'v0')}}`;
        }
        const key = cText`${from}>${to}`;
        let name = conversions.get(key);
        if (!name) {
            const helper = packageNames.unique(cText`convert_error${conversions.size}`);
            conversions.set(key, (name = helper));
            refs.within(helper, () => {
                const signature = cText`${type(to)} ${helper}(${type(from)} from)`;
                declarations.push(new Declaration(helper, signature + ';'));
                const target = layout(to).fields;
                const mapping = errorRowMapping(
                    layout(from).fields.map((f) => f.name),
                    target.map((f) => f.name),
                );
                helpers.push({
                    name: helper,
                    signature,
                    body: [
                        ...layout(from).fields.map((f, n): Statement => {
                            const at = mapping.cases[n]!.to;
                            if (at < 0) return unsupported('An error its handler does not expect');
                            return {
                                head: cText`if (from.tag == ${tagValue(from, n)})`,
                                body: [
                                    cText`return (${type(to)}){.tag = ${tagValue(to, at)}, .as.v${at} = from.as.v${n}};`,
                                ],
                            };
                        }),
                        'abort();',
                    ],
                });
            });
        }
        return cc`${use(name)}(${error})`;
    };
    let raisedCounter = 0;
    /** Vector operations are C functions generated once per vector layout on first use. */
    const vectorHelpers = new Map<string, string>();
    const vectorHelper = (
        kind: string,
        id: string,
        result: () => string,
        parameters: () => string,
        generate: (body: Statement[]) => void,
    ): string => {
        const key = cText`${kind}:${id}`;
        const existing = vectorHelpers.get(key);
        if (existing) return use(existing);
        const name = cText`vector_${kind}_${spelling(id)}`;
        vectorHelpers.set(key, name);
        use(name);
        // The signature's types are the helper's, not its first caller's.
        refs.within(name, () => {
            const returned = result();
            const signature = cText`${returned}${returned.endsWith('*') ? '' : ' '}${name}(${parameters()})`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [];
            generate(body);
            helpers.push({ name, signature, body });
        });
        return name;
    };
    /**
     * A `slice` focus is a vector whose capacity says its elements belong to another, so
     * freeing one traps: that happens only when the view is replaced. The checker refuses
     * every way to move a view out. Programs without `slice` have no such vector.
     */
    const slices = usesImport('slice');
    /** `slice(start, end)`: a view of part of a vector's buffer. */
    const vectorSlice = (id: string): string =>
        vectorHelper(
            'slice',
            id,
            () => type(id),
            () => cText`${type(id)} value, int64_t start, int64_t end`,
            (body) =>
                body.push(
                    {
                        head: 'if (start < 0 || end < start || (uint64_t)end > value.length)',
                        body: ['abort();'],
                    },
                    cc`${type(id)} view = {0};`,
                    {
                        head: 'if (value.elements)',
                        body: ['view.elements = value.elements + start;'],
                    },
                    'view.length = (size_t)(end - start);',
                    'view.capacity = SIZE_MAX;',
                    'return view;',
                ),
        );
    /** `swapElements(i, j, ~v)`: moves two elements, writing through the shared buffer. */
    const swapElements = (id: string, result: string): string =>
        vectorHelper(
            'swap',
            id,
            () => type(result),
            () => cText`${type(id)} value, int64_t i, int64_t j`,
            (body) =>
                body.push(
                    {
                        head: 'if (i < 0 || (uint64_t)i >= value.length || j < 0 || (uint64_t)j >= value.length)',
                        body: ['abort();'],
                    },
                    cc`${type(element(id))} held = value.elements[(size_t)i];`,
                    'value.elements[(size_t)i] = value.elements[(size_t)j];',
                    'value.elements[(size_t)j] = held;',
                    cc`return ${zero(result)};`,
                ),
        );
    /** `[:push:]` consumes the vector and appends, doubling the buffer when it is full. */
    const vectorPush = (id: string): string =>
        vectorHelper(
            'push',
            id,
            () => type(id),
            () => cText`${type(id)} value, ${type(element(id))} item`,
            (body) =>
                body.push(
                    {
                        head: 'if (value.length == value.capacity)',
                        body: [
                            // Doubling the byte count must not wrap around.
                            {
                                head: 'if (value.capacity > SIZE_MAX / 2 / sizeof item)',
                                body: [cc`${use('laminar_out_of_memory')}("vector growth");`],
                            },
                            'size_t capacity = value.capacity ? value.capacity * 2 : 4;',
                            cc`${type(element(id))} *elements = ${use('allocate_context')}(capacity * sizeof *elements);`,
                            {
                                head: 'for (size_t i = 0; i < value.length; i++)',
                                body: ['elements[i] = value.elements[i];'],
                            },
                            {
                                head: 'if (value.elements)',
                                body: [cc`${use('release_context')}(value.elements);`],
                            },
                            'value.elements = elements;',
                            'value.capacity = capacity;',
                        ],
                    },
                    'value.elements[value.length++] = item;',
                    'return value;',
                ),
        );
    /** `array(n, init)`: n deep copies of init; the last element takes init itself. */
    const vectorArray = (id: string): string =>
        vectorHelper(
            'array',
            id,
            () => type(id),
            () => cText`int64_t length, ${type(element(id))} init`,
            (body) => {
                const none: Statement[] = [];
                drop({ expression: 'init', layout: element(id) }, none);
                body.push(
                    {
                        head: 'if (length < 0 || (uint64_t)length > SIZE_MAX / sizeof init)',
                        body: ['abort();'],
                    },
                    cc`${type(id)} value = {0};`,
                    { head: 'if (length == 0)', body: [...none, 'return value;'] },
                    'value.length = value.capacity = (size_t)length;',
                    cc`value.elements = ${use('allocate_context')}(value.length * sizeof *value.elements);`,
                    {
                        head: 'for (size_t i = 0; i + 1 < value.length; i++)',
                        body: [cc`value.elements[i] = ${duplicate('init', element(id))};`],
                    },
                    'value.elements[value.length - 1] = init;',
                    'return value;',
                );
            },
        );
    /** Address of element `index`, trapping unless it is an integer in range. */
    const vectorAt = (id: string): string =>
        vectorHelper(
            'at',
            id,
            () => cText`${type(element(id))} *`,
            () => cText`${type(id)} value, int64_t index`,
            (body) =>
                body.push(
                    {
                        head: 'if (index < 0 || (uint64_t)index >= value.length)',
                        body: ['abort();'],
                    },
                    'return &value.elements[(size_t)index];',
                ),
        );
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
    /** A closure record: an environment and a `dispose` entry, plus one entry per invocation shape. */
    const isCallable = (id: string): boolean => {
        const l = layout(id);
        return (
            l.kind === 'record' &&
            l.fields.some((f) => f.name === 'environment') &&
            l.fields.some((f) => f.name === 'dispose')
        );
    };
    /**
     * A copy or shared read of a closure is one more holder of its environment, which is
     * reference counted. Each holder ends by calling the closure or disposing it, and either one
     * gives up exactly one reference. A closure with no captures has no environment to count.
     */
    const shareCallable = (expr: Expr, id: string): Expr =>
        cc`${unionHelper(
            'share',
            id,
            () => type(id),
            (body) => {
                body.pop();
                body.push(
                    {
                        head: 'if (value.environment)',
                        body: [cc`${use('retain_context')}(value.environment);`],
                    },
                    'return value;',
                );
            },
        )}(${expr})`;
    /** Deep copy for affine `dup`: each boxed payload gets its own allocation. */
    const duplicate = (expr: Expr, id: string): Expr => {
        const l = layout(id);
        if (isCallable(id)) return shareCallable(expr, id);
        if (l.kind === 'union')
            return cc`${unionHelper(
                'dup',
                id,
                () => type(id),
                (body) => {
                    body.push(cc`${type(id)} copy = value;`);
                    l.fields.forEach((_, n) => {
                        const v = variant(id, n);
                        const copied = duplicate(payload('value', id, n), v.layout);
                        body.push({
                            head: cc`${n ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                            body: v.boxed
                                ? [
                                      cc`copy.as.v${n} = ${use('allocate_context')}(sizeof *copy.as.v${n});`,
                                      cc`*copy.as.v${n} = ${copied};`,
                                  ]
                                : [cc`copy.as.v${n} = ${copied};`],
                        });
                    });
                    body.push('return copy;');
                },
            )}(${expr})`;
        if (l.kind === 'string') return cc`${use('string_dup')}(${expr})`;
        if (l.kind === 'vector')
            return cc`${vectorHelper(
                'dup',
                id,
                () => type(id),
                () => cText`${type(id)} value`,
                (body) =>
                    body.push(
                        cc`${type(id)} copy = {0};`,
                        { head: 'if (!value.length)', body: ['return copy;'] },
                        'copy.length = copy.capacity = value.length;',
                        cc`copy.elements = ${use('allocate_context')}(copy.length * sizeof *copy.elements);`,
                        {
                            head: 'for (size_t i = 0; i < value.length; i++)',
                            body: [
                                cc`copy.elements[i] = ${duplicate('value.elements[i]', element(id))};`,
                            ],
                        },
                        'return copy;',
                    ),
            )}(${expr})`;
        if (l.kind === 'record' && l.fields.every((f) => f.kind === 'value'))
            return cc`(${type(id)}){${joinCode(
                l.fields.map((f, n) => duplicate(field(expr, n), (f as { layout: string }).layout)),
                ', ',
            )}}`;
        return expr;
    };
    /**
     * A shared read: one more reference to the same allocations, which nothing writes. A boxed
     * payload, vector buffer or string is retained, not copied; the holders' drops balance it.
     */
    const reaches = (id: string): boolean => {
        const l = layout(id);
        if (l.kind === 'union' || l.kind === 'string' || l.kind === 'vector') return true;
        if (isCallable(id)) return true;
        return l.kind === 'record' && l.fields.some((f) => f.kind === 'value' && reaches(f.layout));
    };
    const shareValue = (expr: Expr, id: string): Expr => {
        const l = layout(id);
        if (!reaches(id)) return expr;
        if (isCallable(id)) return shareCallable(expr, id);
        if (l.kind === 'union')
            return cc`${unionHelper(
                'share',
                id,
                () => type(id),
                (body) => {
                    l.fields.forEach((_, n) => {
                        const v = variant(id, n);
                        const arm: Statement[] = v.boxed
                            ? [cc`${use('retain_context')}(value.as.v${n});`]
                            : reaches(v.layout)
                              ? [
                                    cc`value.as.v${n} = ${shareValue(payload('value', id, n), v.layout)};`,
                                ]
                              : [];
                        if (arm.length)
                            body.push({
                                head: cc`${body.length > 1 ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                                body: arm,
                            });
                    });
                    body.push('return value;');
                },
            )}(${expr})`;
        if (l.kind === 'string') return cc`${use('string_share')}(${expr})`;
        if (l.kind === 'vector')
            return cc`${vectorHelper(
                'share',
                id,
                () => type(id),
                () => cText`${type(id)} value`,
                (body) =>
                    body.push(
                        {
                            head: 'if (value.elements)',
                            body: [cc`${use('retain_context')}(value.elements);`],
                        },
                        'return value;',
                    ),
            )}(${expr})`;
        return cc`(${type(id)}){${joinCode(
            l.fields.map((f, n) => shareValue(field(expr, n), (f as { layout: string }).layout)),
            ', ',
        )}}`;
    };
    /** Two-argument helpers (structural equality), generated once per layout on first use. */
    const pairHelpers = new Map<string, string>();
    const pairHelper = (
        kind: string,
        id: string,
        generate: (body: Statement[]) => void,
    ): string => {
        const key = cText`${kind}:${id}`;
        const existing = pairHelpers.get(key);
        if (existing) return use(existing);
        const name = cText`${kind}_${spelling(id)}`;
        pairHelpers.set(key, name);
        use(name);
        refs.within(name, () => {
            const signature = cText`_Bool ${name}(${type(id)} left, ${type(id)} right)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = ['(void)left;', '(void)right;'];
            generate(body);
            helpers.push({ name, signature, body });
        });
        return name;
    };
    /** The layouts C compares with `==` and passes to a host by value. */
    const isDirect = (kind: string) =>
        kind === 'i64' ||
        kind === 'f64' ||
        kind === 'bool' ||
        kind === 'char' ||
        isWordStorage(kind);
    /** Structural equality of two values of one layout, as a C boolean. */
    const equalValues = (left: Expr, right: Expr, id: string): Expr => {
        const l = layout(id);
        if (isDirect(l.kind)) return cc`(${left} == ${right})`;
        if (l.kind === 'unit') return '1';
        if (l.kind === 'string') return cc`${use('string_same')}(${left}, ${right})`;
        if (l.kind === 'union')
            return cc`${pairHelper('equal', id, (body) => {
                body.push({
                    head: 'if (left.tag != right.tag)',
                    body: ['return 0;'],
                });
                l.fields.forEach((_, n) => {
                    const v = variant(id, n);
                    body.push({
                        head: cc`if (left.tag == ${tagValue(id, n)})`,
                        body: [
                            cc`return ${equalValues(payload('left', id, n), payload('right', id, n), v.layout)};`,
                        ],
                    });
                });
                body.push('return 1;');
            })}(${left}, ${right})`;
        if (l.kind === 'vector')
            return cc`${pairHelper('equal', id, (body) => {
                body.push(
                    { head: 'if (left.length != right.length)', body: ['return 0;'] },
                    {
                        head: 'for (size_t i = 0; i < left.length; i++)',
                        body: [
                            {
                                head: cc`if (!${equalValues('left.elements[i]', 'right.elements[i]', element(id))})`,
                                body: ['return 0;'],
                            },
                        ],
                    },
                    'return 1;',
                );
            })}(${left}, ${right})`;
        if (l.fields.some((f) => f.kind !== 'value'))
            return unsupported('Equality of a value holding code');
        return cc`${pairHelper('equal', id, (body) =>
            body.push(
                cc`return ${joinCode(
                    l.fields.length
                        ? l.fields.map((f, n) =>
                              equalValues(
                                  field('left', n),
                                  field('right', n),
                                  (f as { layout: string }).layout,
                              ),
                          )
                        : ['1'],
                    ' && ',
                )};`,
            ),
        )}(${left}, ${right})`;
    };
    const drop = (data: Data, body: Statement[]): void => {
        if (Array.isArray(data)) {
            const box = boxPart(data);
            if (!box) return data.forEach((d) => drop(d, body));
            // As for a whole union: a box that others still hold is only released.
            const inner: Statement[] = [];
            data.slice(0, -1).forEach((d) => drop(d, inner));
            if (inner.length)
                body.push({
                    head: cc`if (${use('unique_context')}(${box.expression}))`,
                    body: inner,
                });
            body.push(cc`${use('release_context')}(${box.expression});`);
            return;
        }
        const l = layout(data.layout);
        if (l.kind === 'union') {
            const id = data.layout;
            const name = unionHelper(
                'drop',
                id,
                () => type(unit.id),
                (body) => {
                    l.fields.forEach((_, n) => {
                        const v = variant(id, n);
                        const arm: Statement[] = [];
                        const inner: Statement[] = [];
                        drop({ expression: payload('value', id, n), layout: v.layout }, inner);
                        // A box that other holders still reference is only released, not emptied.
                        if (v.boxed && inner.length)
                            arm.push({
                                head: cc`if (${use('unique_context')}(value.as.v${n}))`,
                                body: inner,
                            });
                        else arm.push(...inner);
                        if (v.boxed) arm.push(cc`${use('release_context')}(value.as.v${n});`);
                        if (arm.length)
                            body.push({
                                head: cc`${body.length > 1 ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                                body: arm,
                            });
                    });
                    body.push(cc`return ${zero(unit.id)};`);
                },
            );
            body.push(cc`${name}(${data.expression});`);
        } else if (l.kind === 'string') {
            body.push(cc`${use('string_drop')}(${data.expression});`);
        } else if (l.kind === 'vector') {
            const id = data.layout;
            const name = vectorHelper(
                'drop',
                id,
                () => 'void',
                () => cText`${type(id)} value`,
                (body) => {
                    if (slices)
                        body.push({ head: 'if (value.capacity == SIZE_MAX)', body: ['abort();'] });
                    const each: Statement[] = [];
                    drop({ expression: 'value.elements[i]', layout: element(id) }, each);
                    if (each.length)
                        body.push({
                            head: cc`if (value.elements && ${use('unique_context')}(value.elements))`,
                            body: [
                                { head: 'for (size_t i = 0; i < value.length; i++)', body: each },
                            ],
                        });
                    body.push({
                        head: 'if (value.elements)',
                        body: [cc`${use('release_context')}(value.elements);`],
                    });
                },
            );
            body.push(cc`${name}(${data.expression});`);
        } else if (l.fields.some((f) => f.name === 'dispose')) {
            body.push({
                head: cc`if (${dot(data.expression, 'dispose')})`,
                body: [
                    cc`${dot(data.expression, 'dispose')}(${dot(data.expression, 'environment')});`,
                ],
            });
        } else if (l.kind === 'record') {
            l.fields.forEach((f, i) => {
                if (f.kind === 'value')
                    drop({ expression: field(data.expression, i), layout: f.layout }, body);
            });
        }
    };
    /** `charList` consumes a string and builds its code points as a list, last first. */
    const charList = (result: string): string => {
        const nil = tagOf(result, 'nil'),
            cons = tagOf(result, 'cons'),
            cell = variant(result, cons);
        if (!cell.boxed) return unsupported('List cells must be boxed');
        return unionHelper(
            'char_list',
            result,
            () => type(result),
            (body) => {
                body.pop();
                body.push(
                    cc`${type(result)} out = (${type(result)}){.tag=${tagValue(result, nil)}, .as.v${nil}=${zero(variant(result, nil).layout)}};`,
                    // Decoded forward, then consed from the end.
                    'size_t length = value ? value->length : 0;',
                    'uint32_t *points = length <= SIZE_MAX / sizeof *points ? malloc(length ? length * sizeof *points : 1) : NULL;',
                    {
                        head: 'if (!points)',
                        body: [cc`${use('laminar_out_of_memory')}("string to list conversion");`],
                    },
                    'size_t count = 0;',
                    {
                        head: 'for (size_t i = 0; i < length;)',
                        body: [
                            cc`i += ${use('utf8_decode')}(value->bytes + i, length - i, &points[count++]);`,
                        ],
                    },
                    {
                        head: 'while (count > 0)',
                        body: [
                            cc`${type(cell.layout)} *cell = ${use('allocate_context')}(sizeof *cell);`,
                            cc`*cell = (${type(cell.layout)}){points[--count], out};`,
                            cc`out = (${type(result)}){.tag=${tagValue(result, cons)}, .as.v${cons}=cell};`,
                        ],
                    },
                    'free(points);',
                    cc`${use('string_drop')}(value);`,
                    'return out;',
                );
            },
            () => type(program.layouts.find((l) => l.kind === 'string')!.id),
        );
    };
    /** Natives that take and return plain data, by registered name. Lens natives are separate. */
    const simpleNative = (
        op: string,
        args: Expr[],
        result: string,
        parameters: readonly string[],
    ): Expr | undefined => {
        if ((op === '==' || op === '!=') && !isDirect(layout(parameters[0]!).kind)) {
            // The native consumes both operands, so the wrapper drops them after comparing.
            const id = parameters[0]!;
            const consuming = pairHelper('equals', id, (body) => {
                body.push(cc`_Bool same = ${equalValues('left', 'right', id)};`);
                drop({ expression: 'left', layout: id }, body);
                drop({ expression: 'right', layout: id }, body);
                body.push('return same;');
            });
            const same = cc`${consuming}(${args[0]}, ${args[1]})`;
            return op === '==' ? same : cc`(!${same})`;
        }
        const operands = parameters.length ? layout(parameters[0]!).kind : undefined;
        const binary = (spelled: string, left: Expr, right: Expr): Expr =>
            activeLocals
                ? activeLocals.binary(spelled, left, right)
                : intOperators[spelled]
                  ? cc`${intOperators[spelled]}(${left}, ${right})`
                  : cc`(${left} ${spelled} ${right})`;
        /** A constant the shared passes can fold into the operator it is given to. */
        const constant = (value: number | bigint): Expr =>
            activeLocals ? activeLocals.scalar(cScalar(value), value) : cScalar(value);
        const wrapping = (spelled: string, left: Expr, right: Expr): Expr => {
            use(intOperators[spelled]!);
            return binary(spelled, left, right);
        };
        const converted = wordConversions[op];
        if (converted) return cc`(${cScalars[converted]})(${args[0]})`;
        if (isWordStorage(operands)) {
            const comparison = { '<': 'lt', '>': 'gt', '<=': 'le', '>=': 'ge' }[op];
            const suffix = comparison ?? wordOperations[op];
            if (suffix) return cc`${use(`${operands}_${suffix}`)}(${joinCode(args, ', ')})`;
        }
        if (operands === 'i64') {
            if (op === '+' || op === '-' || op === '*')
                return wrapping(`int${op}`, args[0]!, args[1]!);
            if (op === '/') return cc`${use('int_div')}(${args[0]}, ${args[1]})`;
            if (op === '%') return cc`${use('int_rem')}(${args[0]}, ${args[1]})`;
            if (op === '~-') return wrapping('int-', constant(0n), args[0]!);
        }
        if (infixImports.includes(op)) return binary(op, args[0]!, args[1]!);
        // Times -1, which also swaps the two zeros.
        if (op === '~-') return binary('*', constant(-1), args[0]!);
        if (op === 'toFloat') return cc`(double)(${args[0]})`;
        if (op === 'charCode') return cc`(int64_t)(${args[0]})`;
        if (op === 'charFromCode') return cc`${use('char_of_int')}(${args[0]})`;
        if (op === 'round' || op === 'floor' || op === 'ceil' || op === 'trunc')
            return cc`${use(`float_${op}`)}(${args[0]})`;
        if (op === 'not') return cc`(!${args[0]})`;
        if (op === '%') return cc`fmod(${args[0]}, ${args[1]})`;
        if (op === 'charList') return cc`${charList(result)}(${args[0]})`;
        if (op === 'heapsize') return constant(0n);
        if (op === '[::]') return zero(result);
        if (op === '[:push:]') return cc`${vectorPush(result)}(${args[0]}, ${args[1]})`;
        if (op === 'array') return cc`${vectorArray(result)}(${args[0]}, ${args[1]})`;
        if (op === 'random')
            return cc`${unionHelper(
                'host_random',
                result,
                () => type(result),
                (body) =>
                    body.push(
                        'static uint32_t state = 0;',
                        {
                            head: 'if (value < 1 || value >= INT64_C(4294967296))',
                            body: ['abort();'],
                        },
                        {
                            head: 'if (state == 0)',
                            body: [
                                'const char *seed = getenv("LAMINAR_SEED");',
                                'state = seed ? (uint32_t)strtoul(seed, NULL, 10) : (uint32_t)time(NULL);',
                                { head: 'if (state == 0)', body: ['state = 2463534242u;'] },
                            ],
                        },
                        'state ^= state << 13;',
                        'state ^= state >> 17;',
                        'state ^= state << 5;',
                        'return (int64_t)(state % (uint32_t)value);',
                    ),
                () => type(parameters[0]!),
            )}(${args[0]})`;
        return undefined;
    };
    for (const w of program.wrappers) {
        if (w.kind !== 'dispose' || !w.captures.length) continue;
        const name = disposers.get(w.id)!;
        refs.within(name, () => {
            const signature = cText`${type(unit.id)} ${name}(void *environment)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [cc`${type(w.environment)} *captured = environment;`];
            // The environment may be shared: only its last holder drops what it captured.
            const drops: Statement[] = [];
            w.captures.forEach((id, i) =>
                drop({ expression: cc`captured->capture${i}`, layout: id }, drops),
            );
            if (drops.length)
                body.push({ head: cc`if (${use('unique_context')}(captured))`, body: drops });
            body.push(cc`${use('release_context')}(captured);`, cc`return ${zero(unit.id)};`);
            helpers.push({ name, signature, body });
        });
    }
    // Native values fill their type's ABI entries; direct intrinsics retain the
    // explicit storage lowering below.
    const nativeEntries = new Set([
        ...program.wrappers
            .filter((w) => w.kind === 'native' && program.abis.find((a) => a.id === w.abi)?.error)
            .map((w) => w.id),
        ...program.callables
            .filter((c) => c.descriptor.kind === 'native')
            .flatMap((c) => c.entries.map((e) => e.wrapper)),
        // Result normalization calls its native source directly.
        ...program.wrappers.flatMap((w) =>
            'source' in w && program.wrappers.some((x) => x.id === w.source && x.kind === 'native')
                ? [w.source]
                : [],
        ),
    ]);
    // Stage-2 host-boundary support. Wire conversions, host calls and guarded entry functions
    // are generated from the plain marshalling plans; the public header declares the wire types.
    const boundary = options.boundary;
    const boundaryHelpers: TranslationUnit['functions'] = [];
    const boundaryHelperNames = new Map<string, string>();
    const boundaryHelperTaken = new Set<string>();
    const cWireType = (plan: WireValuePlan): string => {
        switch (plan.kind) {
            case 'unit':
            case 'bool':
            case 'u8':
                return 'uint8_t';
            case 'u32':
                return 'uint32_t';
            case 'int':
                return 'int64_t';
            case 'u64':
                return 'uint64_t';
            case 'float':
                return 'double';
            case 'string':
            case 'bytes':
                return 'lm_view';
            case 'resource':
                return 'uint64_t';
            case 'record':
                return `lm_t_${plan.fingerprint}`;
            case 'union':
                return cUnionTypeName(plan.fingerprint);
            case 'ref':
                return plan.target === 'union'
                    ? cUnionTypeName(plan.fingerprint)
                    : `lm_t_${plan.fingerprint}`;
            case 'list':
                return `lm_l_${plan.fingerprint}`;
        }
    };
    const cWireField = (field: { hex: string }): string => `f_${field.hex}`;
    let wireVariables = 0;
    const wireVar = (base: string) => `${base}${wireVariables++}`;
    /** Emit shared UTF-8 and arena helpers on first use. */
    let arenaHelpers = false;
    const ensureArenaHelpers = () => {
        if (arenaHelpers) return;
        arenaHelpers = true;
        const names = [
            'lm_arena',
            'lm_arena_alloc',
            'lm_arena_reset',
            'lm_release_arena',
            'lm_utf8_valid',
        ];
        for (const name of names) boundaryHelperTaken.add(name);
        declarations.push(
            'int lm_utf8_valid(const uint8_t *data, uint64_t length);',
            'void *lm_arena_alloc(lm_arena *arena, size_t length);',
            'void lm_arena_reset(lm_arena *arena);',
            'void lm_release_arena(void *context);',
            'int lm_boundary_code_ok(const char *code);',
        );
        boundaryHelpers.push(
            {
                signature: 'int lm_utf8_valid(const uint8_t *data, uint64_t length)',
                body: [
                    'uint64_t i = 0;',
                    {
                        head: 'while (i < length)',
                        body: [
                            'uint8_t c = data[i];',
                            {
                                head: 'if (c < 0x80)',
                                body: ['i += 1;', 'continue;'],
                            },
                            'uint32_t code;',
                            'uint64_t need;',
                            {
                                head: 'if ((c & 0xE0) == 0xC0)',
                                body: ['code = c & 0x1Fu;', 'need = 1;'],
                            },
                            {
                                head: 'else if ((c & 0xF0) == 0xE0)',
                                body: ['code = c & 0x0Fu;', 'need = 2;'],
                            },
                            {
                                head: 'else if ((c & 0xF8) == 0xF0)',
                                body: ['code = c & 0x07u;', 'need = 3;'],
                            },
                            { head: 'else', body: ['return 0;'] },
                            {
                                head: 'if (i + need > length - 1)',
                                body: ['return 0;'],
                            },
                            {
                                head: 'for (uint64_t k = 1; k <= need; k++)',
                                body: [
                                    'uint8_t next = data[i + k];',
                                    { head: 'if ((next & 0xC0) != 0x80)', body: ['return 0;'] },
                                    'code = (code << 6) | (next & 0x3Fu);',
                                ],
                            },
                            {
                                head: 'if ((need == 1 && code < 0x80) || (need == 2 && code < 0x800) || (need == 3 && code < 0x10000))',
                                body: ['return 0;'],
                            },
                            {
                                head: 'if (code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF))',
                                body: ['return 0;'],
                            },
                            'i += need + 1;',
                        ],
                    },
                    'return 1;',
                ],
            },
            {
                signature: 'void *lm_arena_alloc(lm_arena *arena, size_t length)',
                body: [
                    { head: 'if (!length)', body: ['return NULL;'] },
                    {
                        head: 'if (length > SIZE_MAX - sizeof(lm_arena_block) || length > SIZE_MAX - arena->length)',
                        body: ['return NULL;'],
                    },
                    'lm_arena_block *block = malloc(sizeof *block + length);',
                    { head: 'if (!block)', body: ['return NULL;'] },
                    'block->previous = arena->last;',
                    'arena->last = block;',
                    'arena->length += length;',
                    'return block->bytes;',
                ],
            },
            {
                signature: 'void lm_arena_reset(lm_arena *arena)',
                body: [
                    'while (arena->last) {',
                    '    lm_arena_block *previous = arena->last->previous;',
                    '    free(arena->last);',
                    '    arena->last = previous;',
                    '}',
                    'arena->length = 0;',
                ],
            },
            {
                signature: 'void lm_release_arena(void *context)',
                body: [
                    'lm_arena *arena = context;',
                    'if (arena) {',
                    '    lm_arena_reset(arena);',
                    '    free(arena);',
                    '}',
                ],
            },
            {
                signature: 'int lm_boundary_code_ok(const char *code)',
                body: [
                    { head: 'if (!code)', body: ['return 0;'] },
                    'return strcmp(code, "invalid-value") == 0 || strcmp(code, "host-fault") == 0 ||',
                    '    strcmp(code, "allocation") == 0 || strcmp(code, "panic") == 0 ||',
                    '    strcmp(code, "deferred-type-error") == 0 || strcmp(code, "lifecycle") == 0;',
                ],
            },
        );
    };
    // Arena and UTF-8 support are needed even when no signature mentions a string or bytes:
    // exported outcomes always use an arena, and host failure messages are validated.
    if (boundary) ensureArenaHelpers();
    let stringHelpers: { input: string; output: string } | undefined;
    const ensureStringHelpers = () => {
        if (stringHelpers) return stringHelpers;
        ensureArenaHelpers();
        const input = wireVar('lm_in_string_');
        const output = wireVar('lm_out_string_');
        boundaryHelperTaken.add(input);
        boundaryHelperTaken.add(output);
        declarations.push(
            `int ${input}(lm_view value, String *out);`,
            `int ${output}(String value, lm_view *out, lm_arena *arena);`,
        );
        refs.within(input, () =>
            boundaryHelpers.push({
                signature: `int ${input}(lm_view value, String *out)`,
                body: [
                    { head: 'if (!value.data && value.length)', body: ['return LM_CONV_INVALID;'] },
                    {
                        head: 'if (value.length > (uint64_t)SIZE_MAX)',
                        body: ['return LM_CONV_INVALID;'],
                    },
                    {
                        head: `if (!${use('lm_utf8_valid')}(value.data, value.length))`,
                        body: ['return LM_CONV_INVALID;'],
                    },
                    `*out = ${use('string_new')}((const char *)value.data, (size_t)value.length);`,
                    'return LM_CONV_OK;',
                ],
            }),
        );
        refs.within(output, () =>
            boundaryHelpers.push({
                signature: `int ${output}(String value, lm_view *out, lm_arena *arena)`,
                body: [
                    'size_t length = value ? value->length : 0;',
                    'const uint8_t *data = value ? value->bytes : NULL;',
                    {
                        head: `if (!${use('lm_utf8_valid')}(data, (uint64_t)length))`,
                        body: ['return LM_CONV_INVALID;'],
                    },
                    `unsigned char *copy = ${use('lm_arena_alloc')}(arena, length);`,
                    { head: 'if (length && !copy)', body: ['return LM_CONV_ALLOC;'] },
                    { head: 'if (length)', body: ['memcpy(copy, data, length);'] },
                    '*out = (lm_view){copy, (uint64_t)length};',
                    'return LM_CONV_OK;',
                ],
            }),
        );
        stringHelpers = { input, output };
        return stringHelpers;
    };
    let bytesHelpers: { input: string; output: string } | undefined;
    const ensureBytesHelpers = () => {
        if (bytesHelpers) return bytesHelpers;
        const layoutId = boundary?.bytesLayout;
        if (layoutId === undefined)
            return unsupported('Bytes conversion requires a Vector(U8) concrete layout');
        ensureArenaHelpers();
        const ctype = type(layoutId);
        const input = wireVar('lm_in_bytes_');
        const output = wireVar('lm_out_bytes_');
        boundaryHelperTaken.add(input);
        boundaryHelperTaken.add(output);
        declarations.push(
            `int ${input}(lm_view value, ${ctype} *out);`,
            `int ${output}(${ctype} value, lm_view *out, lm_arena *arena);`,
        );
        refs.within(input, () =>
            boundaryHelpers.push({
                signature: `int ${input}(lm_view value, ${ctype} *out)`,
                body: [
                    { head: 'if (!value.data && value.length)', body: ['return LM_CONV_INVALID;'] },
                    {
                        head: 'if (value.length > (uint64_t)SIZE_MAX)',
                        body: ['return LM_CONV_INVALID;'],
                    },
                    cc`*out = (${ctype}){0};`,
                    {
                        head: 'if (value.length)',
                        body: [
                            `uint8_t *elements = ${use('allocate_context')}((size_t)value.length);`,
                            'memcpy(elements, value.data, (size_t)value.length);',
                            'out->elements = elements;',
                            'out->length = (size_t)value.length;',
                            'out->capacity = (size_t)value.length;',
                        ],
                    },
                    'return LM_CONV_OK;',
                ],
            }),
        );
        refs.within(output, () =>
            boundaryHelpers.push({
                signature: `int ${output}(${ctype} value, lm_view *out, lm_arena *arena)`,
                body: [
                    'size_t length = value.length;',
                    `unsigned char *copy = ${use('lm_arena_alloc')}(arena, length);`,
                    { head: 'if (length && !copy)', body: ['return LM_CONV_ALLOC;'] },
                    { head: 'if (length)', body: ['memcpy(copy, value.elements, length);'] },
                    '*out = (lm_view){copy, (uint64_t)length};',
                    'return LM_CONV_OK;',
                ],
            }),
        );
        bytesHelpers = { input, output };
        return bytesHelpers;
    };
    /** The depth argument of a helper call (nothing when the plan does not involve recursion). */
    const da = (plan: WireValuePlan, depth = 'depth'): string =>
        wireDeep(plan) ? `, ${depth}` : '';
    /** The aggregate a `ref` names; its body is declared in the aggregate table. */
    const refTarget = (plan: Extract<WireValuePlan, { kind: 'ref' }>) =>
        boundary?.aggregates.find(
            (entry) => entry.kind === plan.target && entry.fingerprint === plan.fingerprint,
        ) ?? unsupported(`A reference to ${plan.fingerprint} has no declaration`);
    /**
     * A recursive reference held in a record field, union payload item or constructor slot is a
     * `const T *`: never NULL for a present value, and read only for the call. The helper checks
     * it, then converts the pointee with the target's own helper one level deeper. Output
     * allocates the pointee from the arena (aligned for any wire struct, zeroed), so releasing
     * the arena frees the whole tree.
     */
    const refHelper = (
        plan: Extract<WireValuePlan, { kind: 'ref' }>,
        layoutId: string,
        direction: 'in' | 'out',
    ): string => {
        const key = `ref:${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return cached;
        const ctype = type(layoutId);
        const wtype = cWireType(plan);
        let name = `lm_${direction === 'in' ? 'from' : 'to'}_wire_ref_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += '_x';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        const signature =
            direction === 'in'
                ? `int ${name}(const ${wtype} *value, ${ctype} *out, uint32_t depth)`
                : `int ${name}(${ctype} value, const ${wtype} **out, lm_arena *arena, uint32_t depth)`;
        declarations.push(signature + ';');
        const body: Statement[] = [];
        refs.within(name, () => {
            const child = wireHelper(refTarget(plan), layoutId, direction);
            if (direction === 'in') {
                body.push(
                    {
                        head: 'if (!value)',
                        body: [cc`*out = (${ctype}){0};`, 'return LM_CONV_INVALID;'],
                    },
                    cc`return ${use(child)}(*value, out, depth + 1);`,
                );
            } else {
                body.push(
                    '*out = NULL;',
                    cc`${wtype} *node = ${use('lm_arena_alloc')}(arena, sizeof *node);`,
                    { head: 'if (!node)', body: ['return LM_CONV_ALLOC;'] },
                    'memset(node, 0, sizeof *node);',
                    cc`int status = ${use(child)}(value, node, arena, depth + 1);`,
                    { head: 'if (status)', body: ['return status;'] },
                    '*out = node;',
                    'return LM_CONV_OK;',
                );
            }
        });
        boundaryHelpers.push({ signature, body });
        return name;
    };
    /** Generate (once) the wire<->concrete conversion for one plan at one concrete layout. */
    const wireHelper = (plan: WireValuePlan, layoutId: string, direction: 'in' | 'out'): string => {
        // Platform unions 04, stage 7: a recursive reference is a pointer slot onto its target.
        if (plan.kind === 'ref') return refHelper(plan, layoutId, direction);
        const key = `${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return cached;
        const ctype = type(layoutId);
        const wtype = cWireType(plan);
        let name = `lm_${direction === 'in' ? 'from' : 'to'}_wire_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += '_x';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        // A plan that involves recursion also takes the depth reached so far (a `ref` hop is one
        // level deeper); every other helper keeps its signature.
        const deepPlan = wireDeep(plan);
        const dp = deepPlan ? ', uint32_t depth' : '';
        const signature =
            direction === 'in'
                ? `int ${name}(${wtype} value, ${ctype} *out${dp})`
                : `int ${name}(${ctype} value, ${wtype} *out, lm_arena *arena${dp})`;
        declarations.push(signature + ';');
        // Keep -Wall -Werror happy for scalar cases that use neither parameter.
        const body: Statement[] =
            direction === 'in' ? ['(void)value;'] : ['(void)value;', '(void)arena;'];
        if (deepPlan) body.push('(void)depth;');
        // Every node of a type cycle is a level check: a value nested deeper than the cap (or a
        // host's cyclic pointer graph) is invalid instead of overflowing the stack.
        if ((plan.kind === 'record' || plan.kind === 'union') && plan.recursive)
            body.push({
                head: 'if (depth >= LM_WIRE_MAX_DEPTH)',
                body: [
                    direction === 'in' ? cc`*out = (${ctype}){0};` : cc`*out = (${wtype}){0};`,
                    'return LM_CONV_INVALID;',
                ],
            });
        refs.within(name, () => {
            const concreteLayout = layout(layoutId);
            // A resource is a one-case wrapper around its handle scalar, and a borrowed
            // `~Resource` is the ordinary lens struct. Both project to the wire handle here;
            // the concrete representation never escapes to the host.
            if (plan.kind === 'resource') {
                if (concreteLayout.kind === 'record') {
                    const read = concreteLayout.fields.find((field) => field.name === 'read');
                    const readLayout =
                        read && read.kind !== 'code' && read.kind !== 'tag'
                            ? read.layout
                            : undefined;
                    if (!readLayout) return unsupported('A resource borrow has no wire conversion');
                    if (direction === 'in') {
                        // Host-owned lending: the host passes a handle, the program sees the
                        // ordinary lens over a one-case resource cell that only this call can
                        // reach. The entry releases the cell as soon as the call returns.
                        const child = wireHelper(plan, readLayout, 'in');
                        const readType = type(readLayout);
                        body.push(
                            cc`${readType} *cell = ${use('allocate_context')}(sizeof *cell);`,
                            cc`int status = ${use(child)}(value, cell);`,
                            {
                                head: 'if (status)',
                                body: [`${use('release_context')}(cell);`, 'return status;'],
                            },
                            cc`*out = (${ctype}){0};`,
                            'out->read = cell;',
                            'return LM_CONV_OK;',
                        );
                        return;
                    }
                    const child = wireHelper(plan, readLayout, 'out');
                    body.push(
                        { head: 'if (!value.read)', body: ['return LM_CONV_INVALID;'] },
                        cc`return ${use(child)}(*value.read, out, arena);`,
                    );
                    return;
                }
                if (concreteLayout.kind === 'union' && concreteLayout.fields.length === 1) {
                    const tag = tagValue(layoutId, 0);
                    if (direction === 'in')
                        body.push(
                            cc`*out = (${ctype}){.tag = ${tag}, .as.v0 = value};`,
                            'return LM_CONV_OK;',
                        );
                    else
                        body.push(
                            {
                                head: `if (value.tag != ${tag})`,
                                body: ['return LM_CONV_INVALID;'],
                            },
                            '*out = value.as.v0;',
                            'return LM_CONV_OK;',
                        );
                    return;
                }
                return unsupported('A resource needs a one-case concrete layout');
            }
            // A list or vector. The wire form is an element array view (`data`, `length`); the
            // concrete form is a vector buffer or a boxed cons chain. Chains are built from the
            // back and walked forward in loops, never by recursion, so any length converts.
            if (plan.kind === 'list') {
                const wireElement = cWireType(plan.element);
                const invalid: Statement = 'return LM_CONV_INVALID;';
                // A `ref` element is stored in place in the array, not behind a pointer slot, so
                // the list converts it with the target's helper itself, one level deeper.
                const elementPlan =
                    plan.element.kind === 'ref' ? refTarget(plan.element) : plan.element;
                const elementDepth = plan.element.kind === 'ref' ? 'depth + 1' : 'depth';
                if (concreteLayout.kind === 'vector') {
                    const elementLayout = element(layoutId);
                    const elementType = type(elementLayout);
                    const helper = wireHelper(elementPlan, elementLayout, direction);
                    const s = wireVar('status');
                    if (direction === 'in') {
                        const elements = wireVar('elements');
                        const partial: Statement[] = [];
                        drop({ expression: cc`${elements}[j]`, layout: elementLayout }, partial);
                        body.push(
                            { head: 'if (!value.data && value.length)', body: [invalid] },
                            // Neither the host's array nor the copy can be that large.
                            {
                                head: `if (value.length > (uint64_t)(SIZE_MAX / sizeof(${wireElement})) || value.length > (uint64_t)(SIZE_MAX / sizeof(${elementType})))`,
                                body: [invalid],
                            },
                            cc`*out = (${ctype}){0};`,
                            { head: 'if (!value.length)', body: ['return LM_CONV_OK;'] },
                            cc`${elementType} *${elements} = ${use('allocate_context')}((size_t)value.length * sizeof *${elements});`,
                            {
                                head: 'for (size_t i = 0; i < (size_t)value.length; i++)',
                                body: [
                                    cc`int ${s} = ${use(helper)}(value.data[i], &${elements}[i]${da(elementPlan, elementDepth)});`,
                                    {
                                        head: `if (${s})`,
                                        body: [
                                            // The failing element released itself; free the
                                            // converted ones, then the buffer, exactly once.
                                            ...(partial.length
                                                ? [
                                                      {
                                                          head: 'for (size_t j = 0; j < i; j++)',
                                                          body: partial,
                                                      } satisfies Statement,
                                                  ]
                                                : []),
                                            cc`${use('release_context')}(${elements});`,
                                            cc`return ${s};`,
                                        ],
                                    },
                                ],
                            },
                            cc`out->elements = ${elements};`,
                            'out->length = (size_t)value.length;',
                            'out->capacity = (size_t)value.length;',
                            'return LM_CONV_OK;',
                        );
                    } else {
                        body.push(
                            cc`*out = (${wtype}){0};`,
                            { head: 'if (!value.length)', body: ['return LM_CONV_OK;'] },
                            {
                                head: `if (value.length > SIZE_MAX / sizeof(${wireElement}))`,
                                body: ['return LM_CONV_ALLOC;'],
                            },
                            cc`${wireElement} *data = ${use('lm_arena_alloc')}(arena, value.length * sizeof *data);`,
                            { head: 'if (!data)', body: ['return LM_CONV_ALLOC;'] },
                            {
                                head: 'for (size_t i = 0; i < value.length; i++)',
                                body: [
                                    cc`int ${s} = ${use(helper)}(value.elements[i], &data[i], arena${da(elementPlan, elementDepth)});`,
                                    { head: `if (${s})`, body: [cc`return ${s};`] },
                                ],
                            },
                            'out->data = data;',
                            'out->length = (uint64_t)value.length;',
                            'return LM_CONV_OK;',
                        );
                    }
                    return;
                }
                const getLayout = (id: string) => layouts.get(id);
                const cons = mapConcreteCase(getLayout, layoutId, {
                    name: 'cons',
                    payload: [0, 1],
                });
                const nil = mapConcreteCase(getLayout, layoutId, { name: 'nil', payload: [] });
                if (
                    concreteLayout.kind !== 'union' ||
                    !cons ||
                    !nil ||
                    cons.storage !== 'boxed' ||
                    !cons.payloadLayout ||
                    !cons.items[0]
                )
                    return unsupported('A wire list needs a vector or a boxed cons list layout');
                const headLayout = cons.items[0];
                const headType = type(headLayout);
                const cellType = type(cons.payloadLayout);
                const consTag = tagValue(layoutId, cons.index);
                const nilTag = tagValue(layoutId, nil.index);
                const consMember = `v${cons.index}`;
                const helper = wireHelper(elementPlan, headLayout, direction);
                const s = wireVar('status');
                const cell = wireVar('cell');
                if (direction === 'in') {
                    const list = wireVar('list');
                    const item = wireVar('item');
                    const next = wireVar('next');
                    const releaseHead: Statement[] = [];
                    drop({ expression: cc`${cell}->item0`, layout: headLayout }, releaseHead);
                    body.push(
                        { head: 'if (!value.data && value.length)', body: [invalid] },
                        {
                            head: `if (value.length > (uint64_t)(SIZE_MAX / sizeof(${wireElement})))`,
                            body: [invalid],
                        },
                        cc`${ctype} ${list} = (${ctype}){.tag = ${nilTag}};`,
                        {
                            head: 'for (uint64_t i = value.length; i > 0; i--)',
                            body: [
                                cc`${headType} ${item} = (${headType}){0};`,
                                cc`int ${s} = ${use(helper)}(value.data[i - 1], &${item}${da(elementPlan, elementDepth)});`,
                                {
                                    head: `if (${s})`,
                                    body: [
                                        // Release the chain built so far, one cell at a time.
                                        // Every cell is fresh and unshared.
                                        {
                                            head: `while (${list}.tag == ${consTag})`,
                                            body: [
                                                cc`${cellType} *${cell} = ${list}.as.${consMember};`,
                                                cc`${ctype} ${next} = ${cell}->item1;`,
                                                ...releaseHead,
                                                cc`${use('release_context')}(${cell});`,
                                                cc`${list} = ${next};`,
                                            ],
                                        },
                                        cc`return ${s};`,
                                    ],
                                },
                                cc`${cellType} *${cell} = ${use('allocate_context')}(sizeof *${cell});`,
                                cc`*${cell} = (${cellType}){.item0 = ${item}, .item1 = ${list}};`,
                                cc`${list} = (${ctype}){.tag = ${consTag}, .as.${consMember} = ${cell}};`,
                            ],
                        },
                        cc`*out = ${list};`,
                        'return LM_CONV_OK;',
                    );
                } else {
                    const cursor = wireVar('cursor');
                    const count = wireVar('count');
                    const data = wireVar('data');
                    body.push(
                        cc`*out = (${wtype}){0};`,
                        `size_t ${count} = 0;`,
                        cc`${ctype} ${cursor} = value;`,
                        {
                            head: `while (${cursor}.tag == ${consTag})`,
                            body: [
                                cc`${cellType} *${cell} = ${cursor}.as.${consMember};`,
                                { head: `if (!${cell})`, body: [invalid] },
                                `${count}++;`,
                                cc`${cursor} = ${cell}->item1;`,
                            ],
                        },
                        { head: `if (${cursor}.tag != ${nilTag})`, body: [invalid] },
                        { head: `if (!${count})`, body: ['return LM_CONV_OK;'] },
                        {
                            head: `if (${count} > SIZE_MAX / sizeof(${wireElement}))`,
                            body: ['return LM_CONV_ALLOC;'],
                        },
                        cc`${wireElement} *${data} = ${use('lm_arena_alloc')}(arena, ${count} * sizeof *${data});`,
                        { head: `if (!${data})`, body: ['return LM_CONV_ALLOC;'] },
                        cc`${cursor} = value;`,
                        {
                            head: `for (size_t i = 0; i < ${count}; i++)`,
                            body: [
                                cc`${cellType} *${cell} = ${cursor}.as.${consMember};`,
                                cc`int ${s} = ${use(helper)}(${cell}->item0, &${data}[i], arena${da(elementPlan, elementDepth)});`,
                                { head: `if (${s})`, body: [cc`return ${s};`] },
                                cc`${cursor} = ${cell}->item1;`,
                            ],
                        },
                        cc`out->data = ${data};`,
                        `out->length = (uint64_t)${count};`,
                        'return LM_CONV_OK;',
                    );
                }
                return;
            }
            // A structural union. Public cases (one-based, canonical order) and the compiler's
            // concrete cases are matched by NAME only; the wire tag is checked before the
            // selected payload member is read, and only the active payload is validated/copied.
            if (plan.kind === 'union') {
                if (concreteLayout.kind !== 'union')
                    return unsupported('A wire union needs a concrete union layout');
                const names = cUnionNames(plan);
                const fail: Statement =
                    direction === 'in' ? cc`*out = (${ctype}){0};` : cc`*out = (${wtype}){0};`;
                if (direction === 'out') body.push(fail);
                plan.cases.forEach((entry, caseIndex) => {
                    const wire = names.cases[caseIndex]!;
                    const mapped =
                        mapConcreteCase((id) => layouts.get(id), layoutId, entry) ??
                        unsupported(`Union case ${entry.name} has no concrete storage`);
                    const concreteTag = tagValue(layoutId, mapped.index);
                    const concreteMember = `v${mapped.index}`;
                    const arm: Statement[] = [];
                    const wireItem = (item: number) => `${wire.member}.${wire.items[item]}`;
                    const itemLayout = (item: number) =>
                        mapped.items[item] ??
                        unsupported(`Union case ${entry.name} lost a payload layout`);
                    if (direction === 'in') {
                        if (mapped.storage === 'none') {
                            arm.push(
                                cc`*out = (${ctype}){.tag = ${concreteTag}};`,
                                'return LM_CONV_OK;',
                            );
                        } else if (entry.payload.length === 1) {
                            const itemType = type(itemLayout(0));
                            const item = wireVar('payload');
                            const s = wireVar('status');
                            const helper = wireHelper(entry.payload[0]!, itemLayout(0), 'in');
                            arm.push(
                                cc`${itemType} ${item} = (${itemType}){0};`,
                                cc`int ${s} = ${use(helper)}(value.as.${wireItem(0)}, &${item}${da(entry.payload[0]!)});`,
                                { head: `if (${s})`, body: [cc`return ${s};`] },
                            );
                            if (mapped.storage === 'boxed') {
                                const box = wireVar('box');
                                arm.push(
                                    cc`${itemType} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                                    cc`*${box} = ${item};`,
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${box}};`,
                                );
                            } else
                                arm.push(
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${item}};`,
                                );
                            arm.push('return LM_CONV_OK;');
                        } else {
                            const tupleLayout =
                                mapped.payloadLayout ??
                                unsupported(`Union case ${entry.name} lost its payload tuple`);
                            const tupleType = type(tupleLayout);
                            const tuple = wireVar('payload');
                            arm.push(cc`${tupleType} ${tuple} = (${tupleType}){0};`);
                            entry.payload.forEach((payload, item) => {
                                const s = wireVar('status');
                                const helper = wireHelper(payload, itemLayout(item), 'in');
                                const cleanup: Statement[] = [];
                                // Release what earlier items allocated; the failing item cleans
                                // up after itself and leaves its slot zero.
                                for (let done = 0; done < item; done++)
                                    drop(
                                        {
                                            expression: cc`${tuple}.item${done}`,
                                            layout: itemLayout(done),
                                        },
                                        cleanup,
                                    );
                                arm.push(
                                    cc`int ${s} = ${use(helper)}(value.as.${wireItem(item)}, &${tuple}.item${item}${da(payload)});`,
                                    { head: `if (${s})`, body: [...cleanup, cc`return ${s};`] },
                                );
                            });
                            if (mapped.storage === 'boxed') {
                                const box = wireVar('box');
                                arm.push(
                                    cc`${tupleType} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                                    cc`*${box} = ${tuple};`,
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${box}};`,
                                );
                            } else
                                arm.push(
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${tuple}};`,
                                );
                            arm.push('return LM_CONV_OK;');
                        }
                        body.push({ head: `if (value.tag == ${wire.tag})`, body: arm });
                    } else {
                        if (mapped.storage !== 'none') {
                            if (mapped.storage === 'boxed')
                                arm.push({
                                    head: `if (!value.as.${concreteMember})`,
                                    body: [fail, 'return LM_CONV_INVALID;'],
                                });
                            entry.payload.forEach((payload, item) => {
                                const s = wireVar('status');
                                const helper = wireHelper(payload, itemLayout(item), 'out');
                                const source =
                                    entry.payload.length === 1
                                        ? mapped.storage === 'boxed'
                                            ? `*value.as.${concreteMember}`
                                            : `value.as.${concreteMember}`
                                        : mapped.storage === 'boxed'
                                          ? `value.as.${concreteMember}->item${item}`
                                          : `value.as.${concreteMember}.item${item}`;
                                arm.push(
                                    cc`int ${s} = ${use(helper)}(${source}, &out->as.${wireItem(item)}, arena${da(payload)});`,
                                    { head: `if (${s})`, body: [fail, cc`return ${s};`] },
                                );
                            });
                        }
                        arm.push(`out->tag = ${wire.tag};`, 'return LM_CONV_OK;');
                        body.push({ head: `if (value.tag == ${concreteTag})`, body: arm });
                    }
                });
                // A zero, out-of-range or unknown tag: nothing was read from the payload.
                body.push(fail, 'return LM_CONV_INVALID;');
                return;
            }
            // A nominal record whose variant mentions another nominal type is boxed behind a
            // one-case union. Unwrap (and re-wrap on input) around the record conversion.
            if (
                plan.kind === 'record' &&
                concreteLayout.kind === 'union' &&
                concreteLayout.fields.length === 1 &&
                concreteLayout.fields[0]!.kind !== 'code' &&
                concreteLayout.fields[0]!.kind !== 'tag' &&
                concreteLayout.fields[0]!.layout
            ) {
                const variant = concreteLayout.fields[0]!;
                const boxed = variant.kind === 'pointer';
                const payload = variant.layout!;
                const payloadType = type(payload);
                const tag = tagValue(layoutId, 0);
                const child = wireHelper(plan, payload, direction);
                if (direction === 'in') {
                    const value0 = wireVar('payload');
                    const s = wireVar('status');
                    body.push(cc`${payloadType} ${value0} = (${payloadType}){0};`);
                    body.push(cc`int ${s} = ${use(child)}(value, &${value0}${da(plan)});`);
                    // The child releases its own partial value on failure.
                    body.push({ head: `if (${s})`, body: [cc`return ${s};`] });
                    if (boxed) {
                        const box = wireVar('box');
                        body.push(
                            cc`${payloadType} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                            cc`*${box} = ${value0};`,
                            cc`*out = (${ctype}){.tag = ${tag}, .as.v0 = ${box}};`,
                        );
                    } else {
                        body.push(cc`*out = (${ctype}){.tag = ${tag}, .as.v0 = ${value0}};`);
                    }
                    body.push('return LM_CONV_OK;');
                } else {
                    const value0 = wireVar('payload');
                    body.push({
                        head: `if (value.tag != ${tag})`,
                        body: ['return LM_CONV_INVALID;'],
                    });
                    if (boxed)
                        body.push(
                            { head: 'if (!value.as.v0)', body: ['return LM_CONV_INVALID;'] },
                            cc`${payloadType} ${value0} = *value.as.v0;`,
                        );
                    else body.push(cc`${payloadType} ${value0} = value.as.v0;`);
                    body.push(cc`return ${use(child)}(${value0}, out, arena${da(plan)});`);
                }
                return;
            }
            if (plan.kind === 'record') {
                const concrete = layout(layoutId);
                if (concrete.kind === 'unit' || plan.fields.length === 0) {
                    // An empty record erases to the unit layout; the wire struct's reserved
                    // byte must be zero and carries no language data.
                    if (direction === 'in')
                        body.push(
                            {
                                head: 'if (value.reserved != 0)',
                                body: ['return LM_CONV_INVALID;'],
                            },
                            cc`*out = (${ctype}){0};`,
                            'return LM_CONV_OK;',
                        );
                    else body.push(cc`*out = (${wtype}){0};`, 'return LM_CONV_OK;');
                    return;
                }
                if (concrete.kind !== 'record')
                    unsupported('Wire record conversion needs a concrete record layout');
                if (direction === 'in') {
                    body.push(cc`*out = (${ctype}){0};`);
                    // A failed conversion releases its own partial value and leaves its slot
                    // zero, which is not necessarily a droppable value (a zero union may name a
                    // boxed case). So cleanup releases exactly the fields already converted.
                    const completed: { index: number; layout: string }[] = [];
                    for (const field of plan.fields) {
                        const child = concrete.fields[field.concreteIndex];
                        if (!child || child.kind !== 'value')
                            return unsupported('Wire record field has no concrete value storage');
                        const helper = wireHelper(field.plan, child.layout, 'in');
                        const s = wireVar('status');
                        const failWith: Statement[] = [];
                        for (const done of completed)
                            drop(
                                { expression: cc`out->item${done.index}`, layout: done.layout },
                                failWith,
                            );
                        failWith.push(cc`*out = (${ctype}){0};`);
                        body.push(
                            cc`int ${s} = ${use(helper)}(value.${cWireField(field)}, &out->item${field.concreteIndex}${da(field.plan)});`,
                            { head: `if (${s})`, body: [...failWith, cc`return ${s};`] },
                        );
                        completed.push({ index: field.concreteIndex, layout: child.layout });
                    }
                    body.push('return LM_CONV_OK;');
                } else {
                    body.push(cc`*out = (${wtype}){0};`);
                    for (const field of plan.fields) {
                        const child = concrete.fields[field.concreteIndex];
                        if (!child || child.kind !== 'value')
                            return unsupported('Wire record field has no concrete value storage');
                        const helper = wireHelper(field.plan, child.layout, 'out');
                        const s = wireVar('status');
                        body.push(
                            cc`int ${s} = ${use(helper)}(value.item${field.concreteIndex}, &out->${cWireField(field)}, arena${da(field.plan)});`,
                            { head: `if (${s})`, body: [cc`return ${s};`] },
                        );
                    }
                    body.push('return LM_CONV_OK;');
                }
            } else if (plan.kind === 'unit') {
                if (direction === 'in')
                    body.push(
                        { head: 'if (value != 0)', body: ['return LM_CONV_INVALID;'] },
                        cc`*out = (${ctype}){0};`,
                        'return LM_CONV_OK;',
                    );
                else body.push('*out = 0;', 'return LM_CONV_OK;');
            } else if (plan.kind === 'bool') {
                if (direction === 'in')
                    body.push(
                        { head: 'if (value > 1)', body: ['return LM_CONV_INVALID;'] },
                        '*out = value != 0;',
                        'return LM_CONV_OK;',
                    );
                else body.push('*out = value ? 1 : 0;', 'return LM_CONV_OK;');
            } else if (plan.kind === 'string') {
                const helpers = ensureStringHelpers();
                body.push(
                    direction === 'in'
                        ? cc`return ${use(helpers.input)}(value, out);`
                        : cc`return ${use(helpers.output)}(value, out, arena);`,
                );
            } else if (plan.kind === 'bytes') {
                const helpers = ensureBytesHelpers();
                body.push(
                    direction === 'in'
                        ? cc`return ${use(helpers.input)}(value, out);`
                        : cc`return ${use(helpers.output)}(value, out, arena);`,
                );
            } else if (direction === 'in') {
                body.push('*out = value;', 'return LM_CONV_OK;');
            } else {
                body.push('*out = value;', 'return LM_CONV_OK;');
            }
        });
        boundaryHelpers.push({ signature, body });
        return name;
    };
    /** The payload shape of one checked-error case in the concrete union layout. */
    const errorPayload = (errorLayout: string, caseName: string) => {
        const union = layout(errorLayout);
        const index = union.fields.findIndex((field) => field.name === caseName);
        if (index < 0) return undefined;
        const variant = union.fields[index]!;
        if (variant.kind !== 'value' && variant.kind !== 'pointer') return undefined;
        if (!variant.layout) return undefined;
        return {
            index,
            layout: variant.layout,
            tag: tagValue(errorLayout, index),
            boxed: variant.kind === 'pointer',
        };
    };
    const emitHostWrapper = (w: Extract<ConcreteProgram['wrappers'][number], { kind: 'host' }>) => {
        if (!boundary) return;
        const plan =
            boundary.hosts.find((entry) => entry.definition === w.definition) ??
            unsupported(`Missing host plan for ${w.definition}`);
        const abi = program.abis.find((entry) => entry.id === w.abi)!;
        const name = cText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        // Unnamed, so always printed: whatever it mentions is kept.
        refs.roots.add(name);
        refs.within(name, () => {
            const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, i) => cText`, ${type(id)} arg${i}`).join('')})`;
            declarations.push(signature + ';');
            const body: Statement[] = [
                '(void)environment;',
                ...abi.arguments.map((_, i) => cc`(void)arg${i};`),
                'lm_instance *instance = lm_current();',
                {
                    head: 'if (!instance)',
                    body: ['lm_boundary_fail("host-fault", "no current instance");'],
                },
                'lm_arena inputs = {0};',
            ];
            const args: Statement[] = [];
            plan.signature.parameters.forEach((parameter, index) => {
                const wire = cWireType(parameter);
                const value = wireVar('wire');
                const helper = wireHelper(parameter, abi.arguments[index]!, 'out');
                const s = wireVar('status');
                body.push(cc`${wire} ${value} = (${wire}){0};`);
                body.push(
                    cc`int ${s} = ${use(helper)}(arg${index}, &${value}, &inputs${da(parameter, '0')});`,
                    {
                        head: `if (${s})`,
                        body: [
                            'lm_arena_reset(&inputs);',
                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid operation argument");`,
                        ],
                    },
                );
                if (parameter.kind === 'unit') {
                    // A unit parameter carries no payload at all.
                } else if (parameter.kind === 'record' || parameter.kind === 'union')
                    args.push(cc`, &${value}`);
                else args.push(cc`, ${value}`);
            });
            const outcome = wireVar('outcome');
            const status = wireVar('status');
            body.push(
                cc`${plan.outcomeType} ${outcome} = {0};`,
                cc`lm_status ${status} = instance->host.${plan.symbol}(instance->host.context${joinCode(args, '')}, &${outcome});`,
                'lm_arena_reset(&inputs);',
            );
            const resultType = type(abi.result);
            const result = wireVar('result');
            const releaseOutcome: Statement = cc`if (${outcome}.owner.release) ${outcome}.owner.release(${outcome}.owner.context);`;
            const failHost = (_code: string): Statement[] => [
                {
                    head: `if (${status} == LM_STATUS_FATAL)`,
                    body: [
                        `lm_boundary_host_fail(${outcome}.as.failure.code, ${outcome}.as.failure.message, ${outcome}.owner);`,
                    ],
                },
                releaseOutcome,
                cc`lm_boundary_fail("invalid-value", "invalid host outcome status");`,
            ];
            body.push({
                head: `if (${status} != ${outcome}.status)`,
                body: [
                    releaseOutcome,
                    'lm_boundary_fail("invalid-value", "inconsistent host outcome status");',
                ],
            });
            if (abi.error) {
                const errorType = type(abi.error);
                const err = wireVar('error');
                const arms: Statement[] = [];
                plan.signature.errors.cases.forEach((entry) => {
                    const concrete = errorPayload(abi.error!, entry.name);
                    if (!concrete) return;
                    const arm: Statement[] = [cc`${err}.tag = ${concrete.tag};`];
                    const box = concrete.boxed ? wireVar('errorBox') : undefined;
                    if (box)
                        arm.push(
                            cc`${type(concrete.layout)} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                            cc`*${box} = (${type(concrete.layout)}){0};`,
                            cc`${err}.as.v${concrete.index} = ${box};`,
                        );
                    entry.payload.forEach((payload, item) => {
                        const payloadLayout =
                            entry.payload.length === 1
                                ? concrete.layout
                                : (
                                      layout(concrete.layout).fields[item] as
                                          | { layout?: string }
                                          | undefined
                                  )?.layout;
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'in');
                        const s = wireVar('status');
                        const target = box
                            ? entry.payload.length === 1
                                ? cc`*${box}`
                                : cc`${box}->item${item}`
                            : entry.payload.length === 1
                              ? cc`${err}.as.v${concrete.index}`
                              : cc`${err}.as.v${concrete.index}.item${item}`;
                        arm.push(
                            cc`int ${s} = ${use(helper)}(${outcome}.as.declared.error.as.c${entry.discriminator}.v${item}, &${target}${da(payload, '0')});`,
                            {
                                head: `if (${s})`,
                                body: [
                                    releaseOutcome,
                                    cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid declared error");`,
                                ],
                            },
                        );
                    });
                    arm.push(
                        releaseOutcome,
                        cc`return (${returns(abi)}){.failed = true, .as.error = ${err}};`,
                    );
                    arms.push({
                        head: `if (${outcome}.as.declared.error.tag == ${entry.discriminator})`,
                        body: arm,
                    });
                });
                body.push(
                    cc`${errorType} ${err} = (${errorType}){0};`,
                    {
                        head: `if (${outcome}.status == LM_STATUS_OK)`,
                        body: [
                            cc`${resultType} ${result};`,
                            ...(() => {
                                const helper = wireHelper(plan.signature.result, abi.result, 'in');
                                const s = wireVar('status');
                                return [
                                    cc`int ${s} = ${use(helper)}(${outcome}.as.ok.value, &${result}${da(plan.signature.result, '0')});`,
                                    {
                                        head: `if (${s})`,
                                        body: [
                                            releaseOutcome,
                                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid host result");`,
                                        ],
                                    },
                                    releaseOutcome,
                                    cc`return (${returns(abi)}){.failed = false, .as.ok = ${result}};`,
                                ];
                            })(),
                        ],
                    },
                    {
                        head: `if (${outcome}.status == LM_STATUS_DECLARED_ERROR)`,
                        body: [
                            ...arms,
                            releaseOutcome,
                            cc`lm_boundary_fail("invalid-value", "invalid declared error tag");`,
                        ],
                    },
                    {
                        head: 'else',
                        body: failHost('host-fault'),
                    },
                    cc`return (${returns(abi)}){.failed = true, .as.error = ${err}};`,
                );
            } else {
                body.push(
                    {
                        head: `if (${status} != LM_STATUS_OK)`,
                        body: failHost('host-fault'),
                    },
                    cc`${resultType} ${result};`,
                    ...(() => {
                        const helper = wireHelper(plan.signature.result, abi.result, 'in');
                        const s = wireVar('status');
                        return [
                            cc`int ${s} = ${use(helper)}(${outcome}.as.ok.value, &${result}${da(plan.signature.result, '0')});`,
                            {
                                head: `if (${s})`,
                                body: [
                                    releaseOutcome,
                                    cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid host result");`,
                                ],
                            },
                            releaseOutcome,
                            cc`return ${result};`,
                        ];
                    })(),
                );
            }
            boundaryHelpers.push({ signature, body });
        });
    };
    const emitBoundaryExport = (entry: CBoundaryExportPlan) => {
        if (!boundary) return;
        const code =
            program.code.find((candidate) => candidate.id === program.entries[entry.entry]) ??
            unsupported('Missing exported entry code');
        const abi = program.abis.find((candidate) => candidate.id === code.abi)!;
        const symbol = entry.symbol;
        refs.use(symbol);
        refs.within(symbol, () => {
            const argsParameter = entry.argsType ? `const ${entry.argsType} *args, ` : '';
            const signature = `lm_status ${symbol}(lm_instance *instance, ${argsParameter}${entry.outcomeType} *out)`;
            declarations.push(signature + ';');
            const body: Statement[] = [
                { head: 'if (!out)', body: ['return LM_STATUS_FATAL;'] },
                cc`*out = (${entry.outcomeType}){0};`,
                {
                    head: 'if (!instance)',
                    body: [
                        cc`out->status = LM_STATUS_LIFECYCLE_ERROR;`,
                        `out->as.failure = (lm_failure){"lifecycle", "null instance"};`,
                        'return LM_STATUS_LIFECYCLE_ERROR;',
                    ],
                },
                {
                    head: 'if (!lm_enter(instance))',
                    body: [
                        cc`out->status = LM_STATUS_LIFECYCLE_ERROR;`,
                        `out->as.failure = (lm_failure){"lifecycle", "entry is not available"};`,
                        'return LM_STATUS_LIFECYCLE_ERROR;',
                    ],
                },
                'lm_instance *previous_instance = lm_current();',
                'lm_set_current(instance);',
                'jmp_buf jump;',
                'instance->jump = &jump;',
                {
                    head: 'if (setjmp(jump))',
                    body: [
                        'instance->jump = NULL;',
                        'lm_set_current(previous_instance);',
                        'lm_complete(instance, 1);',
                        cc`out->status = LM_STATUS_FATAL;`,
                        'out->as.failure = instance->pending;',
                        'out->owner = (lm_owner){instance->failure_message, free};',
                        'instance->failure_message = NULL;',
                        'return LM_STATUS_FATAL;',
                    ],
                },
            ];
            if (entry.argsType)
                body.push({
                    head: 'if (!args)',
                    body: ['lm_boundary_fail("invalid-value", "null entry arguments");'],
                });
            const concreteArgs: Statement[] = [];
            const callArgs: string[] = [];
            /** Lens cells made for borrowed resource parameters; released once the call returns. */
            const borrowedCells: string[] = [];
            entry.signature.parameters.forEach((parameter, index) => {
                const layoutId = abi.arguments[index]!;
                const value = wireVar('argument');
                const helper = wireHelper(parameter, layoutId, 'in');
                const s = wireVar('status');
                body.push(cc`${type(layoutId)} ${value} = (${type(layoutId)}){0};`);
                if (entry.argsType) {
                    body.push(
                        cc`int ${s} = ${use(helper)}(args->a${index}, &${value}${da(parameter, '0')});`,
                        {
                            head: `if (${s})`,
                            body: [
                                cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid entry argument");`,
                            ],
                        },
                    );
                } else unsupported('Parameter without an argument struct');
                callArgs.push(value);
                if (parameter.kind === 'resource') borrowedCells.push(value);
            });
            const raised = wireVar('raised');
            const call = cc`${use(codes.get(code.id)!)}(NULL${callArgs.map((a) => cc`, ${a}`).join('')})`;
            const finish = (statusExpr: string): Statement[] => [
                'instance->jump = NULL;',
                'lm_set_current(previous_instance);',
                cc`lm_complete(instance, ${statusExpr} == LM_STATUS_FATAL);`,
                cc`return ${statusExpr};`,
            ];
            const arena = wireVar('arena');
            const allocateArena: Statement[] = [
                `lm_arena *${arena} = malloc(sizeof *${arena});`,
                {
                    head: `if (!${arena})`,
                    body: ['lm_boundary_fail("allocation", "output arena allocation failed");'],
                },
                cc`*${arena} = (lm_arena){0};`,
            ];
            const releaseBorrows = borrowedCells.map(
                (cell) => cc`${use('release_context')}(${cell}.read);`,
            );
            if (abi.error) {
                const err = wireVar('error');
                body.push(cc`${returns(abi)} ${raised} = ${call};`, ...releaseBorrows);
                const arms: Statement[] = [];
                entry.signature.errors.cases.forEach((casePlan) => {
                    const concrete = errorPayload(abi.error!, casePlan.name);
                    if (!concrete) return;
                    const arm: Statement[] = [
                        ...allocateArena,
                        `out->as.declared.error.tag = ${casePlan.discriminator};`,
                    ];
                    if (concrete.boxed)
                        arm.push({
                            head: `if (!${raised}.as.error.as.v${concrete.index})`,
                            body: [
                                `lm_release_arena(${arena});`,
                                'lm_boundary_fail("invalid-value", "null declared error payload");',
                            ],
                        });
                    casePlan.payload.forEach((payload, item) => {
                        const payloadLayout =
                            casePlan.payload.length === 1
                                ? concrete.layout
                                : (
                                      layout(concrete.layout).fields[item] as
                                          | { layout?: string }
                                          | undefined
                                  )?.layout;
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'out');
                        const s = wireVar('status');
                        const source = concrete.boxed
                            ? casePlan.payload.length === 1
                                ? cc`*${raised}.as.error.as.v${concrete.index}`
                                : cc`${raised}.as.error.as.v${concrete.index}->item${item}`
                            : casePlan.payload.length === 1
                              ? cc`${raised}.as.error.as.v${concrete.index}`
                              : cc`${raised}.as.error.as.v${concrete.index}.item${item}`;
                        arm.push(
                            cc`int ${s} = ${use(helper)}(${source}, &out->as.declared.error.as.c${casePlan.discriminator}.v${item}, ${arena}${da(payload, '0')});`,
                            {
                                head: `if (${s})`,
                                body: [
                                    cc`${use('lm_release_arena')}(${arena});`,
                                    cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid declared error");`,
                                ],
                            },
                        );
                    });
                    arm.push(
                        `out->status = LM_STATUS_DECLARED_ERROR;`,
                        `out->owner.context = ${arena};`,
                        `out->owner.release = lm_release_arena;`,
                        ...finish('LM_STATUS_DECLARED_ERROR'),
                    );
                    arms.push({
                        head: `if (${raised}.as.error.tag == ${concrete.tag})`,
                        body: arm,
                    });
                });
                body.push(
                    {
                        head: `if (${raised}.failed)`,
                        body: [
                            ...arms,
                            'lm_boundary_fail("invalid-value", "unknown declared error tag");',
                        ],
                    },
                    ...allocateArena,
                    cc`${type(abi.result)} ${err} = ${raised}.as.ok;`,
                );
                const helper = wireHelper(entry.signature.result, abi.result, 'out');
                const s = wireVar('status');
                body.push(
                    cc`int ${s} = ${use(helper)}(${err}, &out->as.ok.value, ${arena}${da(entry.signature.result, '0')});`,
                    {
                        head: `if (${s})`,
                        body: [
                            cc`${use('lm_release_arena')}(${arena});`,
                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid entry result");`,
                        ],
                    },
                    `out->status = LM_STATUS_OK;`,
                    `out->owner.context = ${arena};`,
                    `out->owner.release = lm_release_arena;`,
                    ...finish('LM_STATUS_OK'),
                );
            } else {
                body.push(
                    cc`${type(abi.result)} ${raised} = ${call};`,
                    ...releaseBorrows,
                    ...allocateArena,
                );
                const helper = wireHelper(entry.signature.result, abi.result, 'out');
                const s = wireVar('status');
                body.push(
                    cc`int ${s} = ${use(helper)}(${raised}, &out->as.ok.value, ${arena}${da(entry.signature.result, '0')});`,
                    {
                        head: `if (${s})`,
                        body: [
                            cc`${use('lm_release_arena')}(${arena});`,
                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid entry result");`,
                        ],
                    },
                    `out->status = LM_STATUS_OK;`,
                    `out->owner.context = ${arena};`,
                    `out->owner.release = lm_release_arena;`,
                    ...finish('LM_STATUS_OK'),
                );
            }
            boundaryHelpers.push({ name: symbol, signature, body });
        });
    };
    const nativeCodes = new Map<string, string>();
    for (const w of program.wrappers) {
        if (w.kind === 'host') {
            emitHostWrapper(w);
            continue;
        }
        if (w.kind !== 'native' || !nativeEntries.has(w.id)) continue;
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const name = cText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        refs.within(name, () => {
            const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, i) => cText`, ${type(id)} arg${i}`).join('')})`;
            declarations.push(signature + ';');
            const body: Statement[] = [
                '(void)environment;',
                ...abi.arguments.map((_, i) => cc`(void)arg${i};`),
            ];
            let result: Expr;
            const op = requireImport(
                runtimeDefinition(program.semantic.program, w.definition),
                'c',
            ).name;
            const failure = (label: string, payload?: Expr): Statement[] => {
                if (!abi.error) return unsupported('A checked native requires an error ABI');
                const statements: Statement[] = [];
                const n = tagOf(abi.error, label);
                const v = variant(abi.error, n);
                let contents: Expr = payload ?? zero(v.layout);
                if (v.boxed) {
                    statements.push(
                        cc`${type(v.layout)} *failurePayload = ${use('allocate_context')}(sizeof *failurePayload);`,
                        cc`*failurePayload = ${contents};`,
                    );
                    contents = 'failurePayload';
                }
                statements.push(
                    cc`return (${returns(abi)}){.failed=true, .as.error=(${type(abi.error)}){.tag=${tagValue(abi.error, n)}, .as.v${n}=${contents}}};`,
                );
                return statements;
            };
            const string = (text: string): Expr => {
                const bytes = cBytes(text);
                return cc`${use('string_new')}(${bytes.literal}, ${bytes.length})`;
            };
            const recordPayload = (label: string, items: Expr[]): Expr => {
                const payload = variant(abi.error!, tagOf(abi.error!, label)).layout;
                return cc`(${type(payload)}){${joinCode(
                    layout(payload).fields.map((f, n) => cc`.${f.name}=${items[n]}`),
                    ', ',
                )}}`;
            };
            if (
                abi.error &&
                [
                    'print',
                    'write',
                    'getInput',
                    'waitKey',
                    'readBytes',
                    'writeFile',
                    'writeBytes',
                ].includes(op)
            ) {
                const io = (resource: Expr, message: Expr): Statement[] =>
                    failure('IoError', recordPayload('IoError', [message, string(op), resource]));
                const errnoMessage = cc`${use('string_new')}(strerror(savedError), strlen(strerror(savedError)))`;
                const ioErrno = (resource: Expr): Statement[] => io(resource, errnoMessage);
                const savedError = 'int savedError = errno ? errno : EIO;';
                if (op === 'print' || op === 'write' || op === 'getInput') {
                    body.push('int outputFailed = 0;', {
                        head: 'if (arg0 && fwrite(arg0->bytes, 1, arg0->length, stdout) != arg0->length)',
                        body: ['outputFailed = 1;'],
                    });
                    if (op === 'print')
                        body.push({
                            head: "if (fputc('\\n', stdout) == EOF)",
                            body: ['outputFailed = 1;'],
                        });
                    body.push(
                        'if (fflush(stdout) != 0) outputFailed = 1;',
                        cc`${use('string_drop')}(arg0);`,
                        {
                            head: 'if (outputFailed)',
                            body: [savedError, ...ioErrno(string('stdout'))],
                        },
                    );
                    if (op === 'getInput') {
                        body.push(
                            'string_builder line = {0};',
                            'int input;',
                            {
                                head: 'while ((input = getchar()) != EOF && input != 10)',
                                body: [
                                    'char byte = (char)input;',
                                    cc`${use('builder_bytes')}(&line, &byte, 1);`,
                                ],
                            },
                            {
                                head: 'if (ferror(stdin))',
                                body: [
                                    savedError,
                                    'free(line.bytes);',
                                    ...ioErrno(string('stdin')),
                                ],
                            },
                            cc`return ${returning(abi, cc`${use('builder_finish')}(&line)`)};`,
                        );
                    } else body.push(cc`return ${returning(abi, zero(abi.result))};`);
                } else if (op === 'waitKey') {
                    body.push(
                        {
                            head: 'if (fflush(stdout) != 0)',
                            body: [savedError, ...ioErrno(string('stdout'))],
                        },
                        'struct termios saved;',
                        'int raw = 0, savedError = 0;',
                        {
                            head: 'if (isatty(0))',
                            body: [
                                {
                                    head: 'if (tcgetattr(0, &saved) != 0)',
                                    body: ['savedError = errno ? errno : EIO;'],
                                },
                                {
                                    head: 'else',
                                    body: [
                                        'struct termios unbuffered = saved;',
                                        'unbuffered.c_lflag &= (tcflag_t)~(ICANON | ECHO);',
                                        'unbuffered.c_cc[VMIN] = 1;',
                                        'unbuffered.c_cc[VTIME] = 0;',
                                        {
                                            head: 'if (tcsetattr(0, TCSANOW, &unbuffered) != 0)',
                                            body: ['savedError = errno ? errno : EIO;'],
                                        },
                                        { head: 'else', body: ['raw = 1;'] },
                                    ],
                                },
                            ],
                        },
                        'char byte = 0;',
                        'ssize_t count = 0;',
                        {
                            head: 'if (!savedError)',
                            body: [
                                'int timeout = arg0 < 0 ? 0 : arg0 > 2147483647 ? 2147483647 : (int)arg0;',
                                'struct pollfd ready = {0, POLLIN, 0};',
                                'int readyCount = poll(&ready, 1, timeout);',
                                {
                                    head: 'if (readyCount < 0 || (ready.revents & (POLLERR | POLLNVAL)))',
                                    body: ['savedError = errno ? errno : EIO;'],
                                },
                                {
                                    head: 'else if (readyCount > 0)',
                                    body: [
                                        'count = read(0, &byte, 1);',
                                        {
                                            head: 'if (count < 0)',
                                            body: ['savedError = errno ? errno : EIO;'],
                                        },
                                    ],
                                },
                            ],
                        },
                        {
                            head: 'if (raw && tcsetattr(0, TCSANOW, &saved) != 0 && !savedError)',
                            body: ['savedError = errno ? errno : EIO;'],
                        },
                        { head: 'if (savedError)', body: ioErrno(string('stdin')) },
                        cc`return ${returning(abi, cc`${use('string_new')}(&byte, count == 1 ? 1 : 0)`)};`,
                    );
                } else {
                    const ownedVector: Statement[] = [];
                    if (op === 'writeFile')
                        drop({ expression: 'arg1', layout: abi.arguments[1]! }, ownedVector);
                    if (op === 'writeFile') {
                        const invalid = recordPayload('InvalidByte', ['(int64_t)index', 'invalid']);
                        body.push({
                            head: 'for (size_t index = 0; index < arg1.length; index++)',
                            body: [
                                'int64_t invalid = arg1.elements[index];',
                                {
                                    head: 'if (invalid < 0 || invalid >= 256)',
                                    body: [
                                        cc`${use('string_drop')}(arg0);`,
                                        ...ownedVector,
                                        ...failure('InvalidByte', invalid),
                                    ],
                                },
                            ],
                        });
                    }
                    body.push(
                        'char path[4096];',
                        {
                            head: 'if (arg0 && (arg0->length >= sizeof path || memchr(arg0->bytes, 0, arg0->length)))',
                            body: [
                                ...ownedVector,
                                ...io('arg0', string('Invalid or unsupported path')),
                            ],
                        },
                        'size_t pathLength = arg0 ? arg0->length : 0;',
                        'if (pathLength) memcpy(path, arg0->bytes, pathLength);',
                        'path[pathLength] = 0;',
                    );
                    if (op === 'readBytes') {
                        body.push(
                            'FILE *file = fopen(path, "rb");',
                            { head: 'if (!file)', body: [savedError, ...ioErrno('arg0')] },
                            'string_builder contents = {0};',
                            'char chunk[4096];',
                            'size_t count;',
                            {
                                head: 'while ((count = fread(chunk, 1, sizeof chunk, file)) != 0)',
                                body: [cc`${use('builder_bytes')}(&contents, chunk, count);`],
                            },
                            'int savedError = ferror(file) ? (errno ? errno : EIO) : 0;',
                            'if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;',
                            {
                                head: 'if (savedError)',
                                body: ['free(contents.bytes);', ...ioErrno('arg0')],
                            },
                            cc`${type(abi.result)} result = {0};`,
                            {
                                head: 'if (contents.length)',
                                body: [
                                    'result.length = result.capacity = contents.length;',
                                    cc`result.elements = ${use('allocate_context')}(contents.length);`,
                                    'memcpy(result.elements, contents.bytes, contents.length);',
                                ],
                            },
                            'free(contents.bytes);',
                            cc`${use('string_drop')}(arg0);`,
                            cc`return ${returning(abi, 'result')};`,
                        );
                    } else {
                        const vector =
                            op === 'writeFile'
                                ? abi.arguments[1]!
                                : endpoint(abi.arguments[1]!, 'read');
                        const source =
                            op === 'writeFile'
                                ? 'arg1'
                                : read(storage.get(incoming('arg1', abi.arguments[1]!)), vector);
                        body.push(cc`${type(vector)} bytes = ${source};`);
                        const packedCleanup: Statement[] =
                            op === 'writeFile'
                                ? [
                                      {
                                          head: 'if (packed)',
                                          body: [cc`${use('release_context')}(packed);`],
                                      },
                                  ]
                                : [];
                        if (op === 'writeFile')
                            body.push(
                                cc`unsigned char *packed = bytes.length ? ${use('allocate_context')}(bytes.length) : NULL;`,
                                {
                                    head: 'for (size_t index = 0; index < bytes.length; index++)',
                                    body: ['packed[index] = (unsigned char)bytes.elements[index];'],
                                },
                            );
                        body.push(
                            'FILE *file = fopen(path, "wb");',
                            {
                                head: 'if (!file)',
                                body: [
                                    savedError,
                                    ...packedCleanup,
                                    ...ownedVector,
                                    ...ioErrno('arg0'),
                                ],
                            },
                            cText`size_t written = bytes.length ? fwrite(${op === 'writeFile' ? 'packed' : 'bytes.elements'}, 1, bytes.length, file) : 0;`,
                            'int savedError = written != bytes.length ? (errno ? errno : EIO) : 0;',
                            'if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;',
                            ...packedCleanup,
                            ...ownedVector,
                            { head: 'if (savedError)', body: ioErrno('arg0') },
                            cc`${use('string_drop')}(arg0);`,
                            cc`return ${returning(abi, zero(abi.result))};`,
                        );
                    }
                }
                helpers.push({ name, signature, body });
                return;
            }
            if (abi.error && op === 'panic') {
                body.push(...failure('Panic', 'arg0'));
                helpers.push({ name, signature, body });
                return;
            }
            if (abi.error) {
                const check = (condition: string, label: string, payload?: Expr) =>
                    body.push({ head: cText`if (${condition})`, body: failure(label, payload) });
                if (op === 'array') {
                    const discard: Statement[] = [];
                    drop({ expression: 'arg1', layout: abi.arguments[1]! }, discard);
                    body.push({
                        head: 'if (arg0 < 0)',
                        body: [...discard, ...failure('InvalidArrayLength', 'arg0')],
                    });
                    body.push({
                        // Check division before multiplication, including the allocation
                        // header. This works on both native and wasm32 size_t.
                        head: cText`if ((uint64_t)arg0 > ${maxCollectionLength} || (uint64_t)arg0 > (${maxCollectionBytes} - 2 * sizeof(size_t)) / sizeof arg1)`,
                        body: [
                            ...discard,
                            ...failure('ResourceLimit', string(arrayResourceMessage)),
                        ],
                    });
                }
                if (op === '[]' || op === 'swapElements' || op === 'slice') {
                    const parameter = op === '[]' ? 1 : 2;
                    const v = endpoint(abi.arguments[parameter]!, 'read');
                    const source = read(
                        storage.get(incoming(cText`arg${parameter}`, abi.arguments[parameter]!)),
                        v,
                    );
                    const length = cc`(int64_t)${dot(source, 'length')}`;
                    if (op === 'slice')
                        check(
                            cText`arg0 < 0 || arg1 < arg0 || arg1 > ${length}`,
                            'InvalidSlice',
                            recordPayload('InvalidSlice', ['arg1', length, 'arg0']),
                        );
                    else
                        for (const index of op === '[]' ? ['arg0'] : ['arg0', 'arg1'])
                            check(
                                cText`${index} < 0 || ${index} >= ${length}`,
                                'IndexOutOfBounds',
                                recordPayload('IndexOutOfBounds', [index, length]),
                            );
                }
                if (['/', '%'].includes(op) && isIntegerStorage(layout(abi.arguments[0]!).kind))
                    check('arg1 == 0', 'DivisionByZero');
                if (['bitShiftLeft', 'bitShiftRight'].includes(op))
                    check('arg1 < 0', 'NegativeShift', 'arg1');
                if (op === 'charFromCode')
                    check(
                        'arg0 < 0 || arg0 > 0x10FFFF || (arg0 >= 0xD800 && arg0 <= 0xDFFF)',
                        'InvalidCharCode',
                        'arg0',
                    );
                if (['round', 'floor', 'ceil', 'trunc'].includes(op))
                    check(
                        '!(arg0 >= -9223372036854775808.0 && arg0 < 9223372036854775808.0)',
                        'IntConversion',
                        'arg0',
                    );
                if (op === 'random')
                    check('arg0 < 1 || arg0 >= INT64_C(4294967296)', 'InvalidRandomBound', 'arg0');
                if (op === 'assert') {
                    check('!arg0', 'AssertionFailed', string('The condition is false'));
                    body.push(cc`return ${returning(abi, zero(abi.result))};`);
                    helpers.push({ name, signature, body });
                    return;
                }
                if (op === 'assertEqual') {
                    const bad = failure('AssertionFailed', string('assertEqual failed'));
                    const dropped: Statement[] = [];
                    abi.arguments.forEach((id, n) =>
                        drop({ expression: cText`arg${n}`, layout: id }, dropped),
                    );
                    body.push(
                        {
                            head: cc`if (!${equalValues('arg0', 'arg1', abi.arguments[0]!)})`,
                            body: [...dropped, ...bad],
                        },
                        ...dropped,
                        cc`return ${returning(abi, zero(abi.result))};`,
                    );
                    helpers.push({ name, signature, body });
                    return;
                }
            }
            const simple = simpleNative(
                op,
                abi.arguments.map((_, i) => `arg${i}`),
                abi.result,
                abi.arguments,
            );
            if (simple !== undefined) result = simple;
            else if (op === '[]') {
                const vector = endpoint(abi.arguments[1]!, 'read');
                const source = read(storage.get(incoming('arg1', abi.arguments[1]!)), vector);
                body.push(cc`${type(element(vector))} *at = ${vectorAt(vector)}(${source}, arg0);`);
                result = cc`(${type(abi.result)}){.read=at${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', .replacement=at' : ''}}`;
            } else if (op === 'slice') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                const source = read(storage.get(incoming('arg2', abi.arguments[2]!)), vector);
                const restore = cText`restore_${name}`;
                const restoreSignature = refs.within(
                    restore,
                    () =>
                        cText`${type(unit.id)} ${restore}(void *opaque, ${type(vector)} replacement)`,
                );
                declarations.push(new Declaration(restore, restoreSignature + ';'));
                refs.within(restore, () =>
                    helpers.push({
                        name: restore,
                        signature: restoreSignature,
                        body: [
                            '(void)replacement;',
                            cc`${use('release_context')}(opaque);`,
                            cc`return ${zero(unit.id)};`,
                        ],
                    }),
                );
                use(restore);
                body.push(
                    cc`${type(vector)} *header = ${use('allocate_context')}(sizeof *header);`,
                    cc`*header = ${vectorSlice(vector)}(${source}, arg0, arg1);`,
                );
                result = cc`(${type(abi.result)}){.read=header, .restore=${restore}, .context=header${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', .replacement=header' : ''}}`;
            } else if (op === 'swapElements') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                result = cc`${swapElements(vector, abi.result)}(${read(storage.get(incoming('arg2', abi.arguments[2]!)), vector)}, arg0, arg1)`;
            } else if (op === 'size') {
                const vector = endpoint(abi.arguments[0]!, 'read');
                result = cc`(int64_t)${dot(read(storage.get(incoming('arg0', abi.arguments[0]!)), vector), 'length')}`;
            } else if (op === 'dup')
                result = duplicate(
                    read(storage.get(incoming('arg0', abi.arguments[0]!)), abi.result),
                    abi.result,
                );
            else if (op === 'fst') {
                const input = layout(abi.arguments[0]!),
                    output = layout(abi.result);
                const pointer = input.fields.find((f) => f.name === 'read');
                if (pointer?.kind === 'pointer' && pointer.layout) {
                    const replacement = input.fields.find((f) => f.name === 'replacement');
                    if (replacement?.kind === 'pointer' && replacement.layout) {
                        // Distinct replacement backing must preserve every untouched field.
                        const reads = layout(pointer.layout).fields,
                            writes = layout(replacement.layout).fields;
                        for (let n = 1; n < writes.length; n++) {
                            const from = reads[n]!,
                                to = writes[n]!;
                            if (
                                from.kind !== 'value' ||
                                to.kind !== 'value' ||
                                from.layout !== to.layout
                            )
                                return unsupported('Native fst changed an untouched field');
                            body.push(
                                cc`arg0.replacement->${member(to.name)} = arg0.read->${member(from.name)};`,
                            );
                        }
                    }
                    result = cc`(${type(abi.result)}){.read=&arg0.read->item0${output.fields.some((f) => f.name === 'replacement') ? cc`, .replacement=&arg0.${replacement ? 'replacement' : 'read'}->item0` : ''}}`;
                } else result = 'arg0.item0';
            } else return unsupported(cText`Native import ${w.definition}`);
            body.push(cc`return ${returning(abi, result)};`);
            helpers.push({ name, signature, body });
        });
    }
    const resultAdapters = new Map(
        program.wrappers
            .filter((w) => w.kind === 'adapt-lens-result')
            .map((w, n) => [w.id, `result_adapter${n}`]),
    );
    for (const w of program.wrappers) {
        if (w.kind !== 'adapt-lens-result') continue;
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const source = program.wrappers.find((source) => source.id === w.source)!;
        if (source.kind !== 'invoke' && source.kind !== 'native')
            return unsupported('Result adapter requires a concrete body or native import');
        const raw = program.abis.find((a) => a.id === source.abi)!;
        const adapter = resultAdapters.get(w.id)!;
        const signature = refs.within(
            adapter,
            () =>
                cText`${returns(abi)} ${adapter}(void *environment${abi.arguments.map((id, n) => cText`, ${type(id)} arg${n}`).join('')})`,
        );
        declarations.push(new Declaration(adapter, signature + ';'));
        if (w.kind === 'adapt-lens-result') {
            const context = `LensResult${adapter}`,
                restore = `restore_${adapter}`;
            const input = endpoint(abi.result, 'read'),
                replacement = endpoint(abi.result, 'replacement');
            const separate = layout(abi.result).fields.some((f) => f.name === 'replacement');
            auxTypes.push(
                new Declaration(
                    context,
                    refs.within(
                        context,
                        () =>
                            cText`typedef struct { ${type(raw.result)} source; ${type(input)} read; ${separate ? cc`${type(replacement)} write;` : ''} } ${context};`,
                    ),
                ),
            );
            // The restoration function runs when the lens ends; it and its context
            // exist only because the adapter hands them out.
            refs.within(restore, () => {
                use(context);
                const restoreSignature = cText`${type(unit.id)} ${restore}(void *environment, ${type(replacement)} replacement)`;
                declarations.push(new Declaration(restore, restoreSignature + ';'));
                const fallback: Statement[] = [];
                flush(
                    'ctx->source',
                    raw.result,
                    { expression: 'replacement', layout: replacement },
                    fallback,
                );
                helpers.push({
                    name: restore,
                    signature: restoreSignature,
                    body: [
                        cc`${context} *ctx = environment;`,
                        {
                            head: 'if (ctx->source.restore)',
                            body: ['ctx->source.restore(ctx->source.context, replacement);'],
                        },
                        { head: 'else', body: fallback },
                        cc`${use('release_context')}(ctx);`,
                        cc`return ${zero(unit.id)};`,
                    ],
                });
            });
            refs.within(adapter, () => {
                use(context);
                use(restore);
                const sourceCode = use(
                    source.kind === 'invoke'
                        ? codes.get(source.code)!
                        : nativeCodes.get(source.id)!,
                );
                helpers.push({
                    name: adapter,
                    signature,
                    body: [
                        ...(abi.error
                            ? [
                                  cc`${returns(raw)} outcome = ${sourceCode}(environment${abi.arguments.map((_, n) => cc`, arg${n}`).join('')});`,
                                  {
                                      head: 'if (outcome.failed)',
                                      body: [
                                          cc`return (${returns(abi)}){.failed = true, .as.error = outcome.as.error};`,
                                      ],
                                  },
                                  cc`${type(raw.result)} result = outcome.as.ok;`,
                              ]
                            : [
                                  cc`${type(raw.result)} result = ${sourceCode}(environment${abi.arguments.map((_, n) => cc`, arg${n}`).join('')});`,
                              ]),
                        cc`${context} *ctx = ${use('allocate_context')}(sizeof *ctx);`,
                        'ctx->source = result;',
                        cc`ctx->read = ${read(storage.get(incoming('ctx->source', raw.result)), input)};`,
                        cc`return ${returning(abi, cc`(${type(abi.result)}){.read=&ctx->read${separate ? ', .replacement=&ctx->write' : ''}, .restore=${restore}, .context=ctx}`)};`,
                    ],
                });
            });
            continue;
        }
    }
    /** Whether a directly called wrapper reads its environment: only captured code does. */
    const takesEnvironment = (id: string): boolean => {
        const w = program.wrappers.find((w) => w.id === id)!;
        return w.kind === 'invoke'
            ? program.code.find((c) => c.id === w.code)!.captures.length > 0
            : w.kind === 'adapt-lens-result'
              ? takesEnvironment(w.source)
              : false;
    };
    const wrapperFunction = (id: string): string => {
        const w = program.wrappers.find((w) => w.id === id)!;
        return use(
            (w.kind === 'invoke' ? codes.get(w.code) : undefined) ??
                resultAdapters.get(id) ??
                nativeCodes.get(id) ??
                unsupported('Wrapper has no callable function'),
        );
    };
    // Test-only structured result adapter; never exports borrowed storage. Declared here
    // because an uncaught throw is printed while the code below is lowered.
    let printLoops = 0;
    const descriptors = reportingDescriptors(program.semantic.generic.nominalTypes);
    const print = (expr: Expr, id: string, body: Statement[]) => {
        const l = layout(id);
        const descriptor = layoutReportingDescriptor(l.key, descriptors);
        if (descriptor) {
            body.push(`fputs(${JSON.stringify(JSON.stringify(descriptor.opaque))}, stdout);`);
            return;
        }
        if (l.kind === 'i64') body.push(`${use('print_int')}(${expr});`);
        else if (isWordStorage(l.kind)) body.push(`${use('print_uint')}(${expr});`);
        else if (l.kind === 'char') body.push(`${use('print_char')}(${expr});`);
        else if (l.kind === 'f64') body.push(`${use('print_number')}(${expr});`);
        else if (l.kind === 'bool') body.push(`fputs(${expr} ? "true" : "false", stdout);`);
        else if (l.kind === 'unit') body.push('fputs("null", stdout);');
        else if (l.kind === 'string') body.push(`${use('print_string')}(${expr});`);
        else if (l.kind === 'vector') {
            // Nested vectors nest loops; each needs its own index.
            const i = `i${printLoops++}`;
            const each: Statement[] = [{ head: `if (${i})`, body: ["putchar(',');"] }];
            print(`${dot(expr, 'elements')}[${i}]`, element(id), each);
            body.push(
                "putchar('[');",
                {
                    head: `for (size_t ${i} = 0; ${i} < ${dot(expr, 'length')}; ${i}++)`,
                    body: each,
                },
                "putchar(']');",
            );
        } else if (l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))) {
            body.push("putchar('[');");
            l.fields.forEach((f, i) => {
                if (i) body.push("putchar(',');");
                print(field(expr, i), (f as { layout: string }).layout, body);
            });
            body.push("putchar(']');");
        } else if (l.kind === 'union') {
            const names = l.fields.map((f) => f.name);
            const list = names.length === 2 && names[0] === 'nil' && names[1] === 'cons';
            const name = unionHelper(
                'print',
                id,
                () => 'void',
                (body) => {
                    if (list) {
                        // The reference protocol prints cons cells as one JSON array.
                        const cell = variant(id, 1);
                        const tail = layout(cell.layout).fields[1] as { layout: string };
                        if (tail.layout !== id) return unsupported('List tail changed its layout');
                        body.push('int first = 1;', "putchar('[');");
                        const loop: Statement[] = [
                            { head: 'if (!first)', body: ["putchar(',');"] },
                            'first = 0;',
                        ];
                        print(
                            field(payload('value', id, 1), 0),
                            (layout(cell.layout).fields[0] as { layout: string }).layout,
                            loop,
                        );
                        loop.push(`value = ${field(payload('value', id, 1), 1)};`);
                        body.push(
                            { head: cText`while (value.tag == ${tagValue(id, 1)})`, body: loop },
                            "putchar(']');",
                        );
                        return;
                    }
                    l.fields.forEach((f, n) => {
                        const v = variant(id, n);
                        const arm: Statement[] = [
                            `fputs("{\\"kind\\":\\"variant\\",\\"name\\":\\"${tagText(f.name)}\\",\\"items\\":[", stdout);`,
                        ];
                        const contents = payload('value', id, n);
                        const arity = constructorArity(
                            program.semantic.generic.imports,
                            l.key,
                            f.name,
                        );
                        if (arity === undefined)
                            return unsupported(`Unknown constructor ${f.name}`);
                        if (arity === 1) print(contents, v.layout, arm);
                        else
                            for (let k = 0; k < arity; k++) {
                                if (k) arm.push("putchar(',');");
                                print(
                                    field(contents, k),
                                    (layout(v.layout).fields[k] as { layout: string }).layout,
                                    arm,
                                );
                            }
                        arm.push('fputs("]}", stdout);');
                        body.push({
                            head: `${n ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                            body: arm,
                        });
                    });
                },
            );
            body.push(`${name}(${expr});`);
        } else unsupported('Entry result requires a host contract');
    };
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
