import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { ConcreteLayout, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { builderMember, stringType, type StringRuntime } from '../strings.ts';
import { cText } from './code.ts';
import { counterDeclaration } from './counters.ts';
import { unsupported } from './layouts.ts';
import { isTable, tableFields } from './maps.ts';
import type { CLowering, COptions } from './module.ts';
import { publishedAliases } from './published.ts';

/** The headers, and what every platform boundary shares. */
export function declareHeaders(
    low: CLowering,
    { boundary, reference }: Pick<COptions, 'boundary' | 'reference'>,
): void {
    const { declarations } = low.registry;
    declarations.push(
        ...(boundary
            ? [
                  ...boundary.headers.map((header) => `#include "${header}"`),
                  '#include <string.h>',
                  // List arrays and recursive nodes hold structs and doubles, so `bytes` must be
                  // aligned for any wire element. Other boundaries keep the byte-aligned declaration.
                  ...(boundary.aggregates.some(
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
                  ...(boundary.aggregates.some(
                      (entry) =>
                          (entry.kind === 'record' || entry.kind === 'union') && entry.recursive,
                  )
                      ? [`#define LM_WIRE_MAX_DEPTH ${LM_WIRE_MAX_DEPTH}u`]
                      : []),
              ]
            : []),
        ...(reference
            ? [...reference.headers.map((header) => `#include "${header}"`), '#include <string.h>']
            : []),
        '#include <stdio.h>',
        '#include <stdlib.h>',
        '#include <math.h>',
        '#include <stdint.h>',
        '#include <stdbool.h>',
        '#include <errno.h>',
    );
}

/** Every type, each after what it holds by value, with the string runtime's own types first. */
export function declareTypes(low: CLowering, strings: StringRuntime | undefined): void {
    // The header has what is published, except for the program's own names for it.
    const inHeader = new Set(low.published?.layouts);
    const layouts = low.layouts.program.layouts.filter((l) => !inHeader.has(l));
    if (strings)
        low.registry.declarations.push(
            '#include <string.h>',
            // The runtime needs the type even if the program has only string builders.
            ...(layouts.some((l) => l.kind === 'string') ||
            !low.layouts.program.layouts.some((l) => l.kind === 'string')
                ? [strings.string]
                : []),
            ...strings.types,
        );
    if (low.published) low.registry.declarations.push(...publishedAliases(low.published));
    for (const l of layouts) declareTypeName(low, l);
    declareFunctionTypes(low);
    for (const l of layouts) declareLayout(low, l);
    for (const l of layouts) {
        if (!isTable(l.kind)) continue;
        const { type } = low.names;
        const [key, value] = tableFields(low, l.id);
        low.registry.declareType(
            type(l.id),
            cText`struct ${type(l.id)}_slot { bool occupied; uint64_t hash; ${type(key)} key;${value ? cText` ${type(value)} value;` : ''} };`,
        );
    }
    declareOutcomes(low);
}

function declareTypeName(low: CLowering, l: ConcreteLayout): void {
    const { type } = low.names;
    const { declareType } = low.registry;
    if (l.kind === 'string') declareType(type(l.id), cText`typedef ${stringType} *${type(l.id)};`);
    else if (!isScalarStorage(l.kind))
        declareType(type(l.id), cText`typedef struct ${type(l.id)} ${type(l.id)};`);
}

/** The outcome of each kind of call that may throw, by name only, and the type of each ABI. */
function declareFunctionTypes(low: CLowering): void {
    const { abis, outcomes, returns, type } = low.names;
    const { declareType } = low.registry;
    for (const { name } of outcomes.values())
        declareType(name, cText`typedef struct ${name} ${name};`);
    for (const a of low.layouts.program.abis)
        declareType(
            abis.get(a.id)!,
            cText`typedef ${returns(a)} (*${abis.get(a.id)})(void *${a.arguments.map((id) => `, ${type(id)}`).join('')});`,
        );
}

function declareLayout(low: CLowering, l: ConcreteLayout): void {
    const { element } = low.layouts;
    const { abis, tagValue, type } = low.names;
    const { cc, member } = low.code;
    const { declareType } = low.registry;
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
    } else if (l.kind === 'string_builder') {
        declareType(type(l.id), cText`struct ${type(l.id)} { ${builderMember} };`);
    } else if (isTable(l.kind)) {
        declareType(
            type(l.id),
            cText`struct ${type(l.id)} { struct ${type(l.id)}_slot *slots; size_t length; size_t capacity; };`,
        );
    } else if (!isScalarStorage(l.kind)) {
        declareType(
            type(l.id),
            cText`struct ${type(l.id)} { ${l.fields.map((f) => (f.kind === 'value' ? cc`${type(f.layout)} ${member(f.name)};` : f.kind === 'pointer' ? cc`${f.layout ? type(f.layout) : 'void'} *${member(f.name)};` : f.kind === 'tag' ? cc`uint32_t ${member(f.name)};` : cc`${abis.get(f.abi)} ${member(f.name)};`)).join(' ') || 'unsigned char inhabitant;'} };`,
        );
    }
}

/** Complete only now, after everything they hold by value. */
function declareOutcomes(low: CLowering): void {
    const { outcomes, type } = low.names;
    for (const { name, result, error } of outcomes.values())
        low.registry.declareType(
            name,
            cText`struct ${name} { bool failed; union { ${type(result)} ok; ${type(error)} error; } as; };`,
        );
}

/**
 * The prototypes of the runtime and of the program's code. From here on, everything is retained
 * executable code or its auxiliary declarations, so naming a type mentions it. Type uses are
 * conservative roots, including declarations later simplified away.
 */
export function declareFunctions(low: CLowering, strings: StringRuntime | undefined): void {
    const { codes, refs } = low.names;
    const { declarations } = low.registry;
    low.names.recordTypes = true;
    low.registry.executableStart = declarations.length;
    // The allocation counter is a package symbol: only code that mentions it keeps it.
    declarations.push(
        new Declaration('live_contexts', 'static size_t live_contexts = 0;'),
        ...(low.counters ? [counterDeclaration()] : []),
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
        ...(strings?.functions.map((f) => new Declaration(f.name, f.signature + ';')) ?? []),
    );
    // A prototype's types belong to its function: nothing keeps them if the function goes.
    for (const c of low.layouts.program.code)
        refs.within(codes.get(c.id)!, () =>
            declarations.push(new Declaration(codes.get(c.id)!, signature(low, c) + ';')),
        );
}

/** The signature of the function that a concrete code becomes. */
export function signature(low: CLowering, c: ConcreteProgram['code'][number]): string {
    const { bodies, codes, returns, type } = low.names;
    const { parameterNames } = bodies.get(c.id)!;
    return cText`${returns(low.layouts.abi(c.abi))} ${codes.get(c.id)}(void *environment${c.parameters.map((p, i) => `, ${type(p.layout)} ${parameterNames[i]}`).join('')})`;
}
