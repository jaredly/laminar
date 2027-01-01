// Generated C publication surface: `bindings.h` (host-facing), `bindings_internal.h` (the
// instance/current-entry plumbing shared with `program.c`) and `bindings.c` (creation,
// destruction and the lifecycle guard). Program and marshalling code lives in `program.c`;
// this module never writes files.
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import type {
    BoundaryErrorPlan,
    CBoundaryOptions,
    WireListPlan,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    cDeclaredType,
    commentSafe,
    cUnionNames,
    type ClaimedTypeNames,
} from '@/src/backend/boundary-wire.ts';
import { cWireType } from '@/src/boundary/emit/wire-plan.ts';
import type { EntryPolicy, ValidatedBoundary } from '@/src/boundary/types.ts';
import { poolFunctions, poolGrow, poolTypes } from './pool.ts';

/**
 * The type of a record field, union payload item or constructor parameter. A back-reference to a
 * recursive nominal is a pointer to its (forward-declared, still incomplete) struct; the host owns
 * the pointee for the call, and a present value is never NULL. A list element is not a slot: the
 * list already points at its elements, so `cWireType` of a `ref` is right there.
 */
const slotCType = (plan: WireValuePlan, typeNames?: ClaimedTypeNames): string =>
    plan.kind === 'ref'
        ? `const ${cWireType(plan, typeNames)} *`
        : `${cWireType(plan, typeNames)} `;

const cComment = (text: string): string =>
    `/* ${text.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ')} */`;

/**
 * Declare one wire union: a one-based `uint32_t tag` (zero is invalid) and a C union of per-case
 * payload structs named `c<discriminator>`, the same layout as a checked-error row. Nullary cases
 * keep a reserved byte so the struct is never empty in strict C11. Constructors zero the whole
 * value first, so inactive storage is deterministic; nothing here allocates or copies a view.
 */
const unionDeclaration = (union: WireUnionPlan, typeNames?: ClaimedTypeNames): string[] => {
    const names = cUnionNames(union, cDeclaredType(typeNames, 'union', union.fingerprint));
    const T = names.type;
    return [
        '',
        cComment(`wire union ${union.fingerprint}`),
        cComment(
            `cases: ${union.cases.map((entry) => `${entry.discriminator}=${commentSafe(entry.name)}`).join(', ')}`,
        ),
        union.recursive ? `struct ${T} {` : `typedef struct ${T} {`,
        '    uint32_t tag; /* one-based case discriminator; zero is invalid */',
        '    union {',
        ...union.cases.map((entry, index) => {
            const member = names.cases[index]!;
            const fields = entry.payload.length
                ? entry.payload
                      .map(
                          (payload, item) =>
                              `${slotCType(payload, typeNames)}${member.items[item]};`,
                      )
                      .join(' ')
                : 'uint8_t reserved;';
            return `        struct { ${fields} } ${member.member};${cComment(entry.name)}`;
        }),
        '    } as;',
        union.recursive ? '};' : `} ${T};`,
        'enum {',
        ...union.cases.map(
            (entry, index) =>
                `    ${names.cases[index]!.tag} = ${entry.discriminator}${index + 1 < union.cases.length ? ',' : ''}${cComment(entry.name)}`,
        ),
        '};',
        ...union.cases.flatMap((entry, index) => {
            const member = names.cases[index]!;
            const parameters = entry.payload.length
                ? entry.payload
                      .map(
                          (payload, item) =>
                              `${slotCType(payload, typeNames)}${member.items[item]}`,
                      )
                      .join(', ')
                : 'void';
            const outputs = entry.payload
                .map((payload, item) => `${slotCType(payload, typeNames)}*out${item}`)
                .join(', ');
            return [
                '',
                cComment(`case ${entry.discriminator}: ${entry.name}`),
                `static inline ${T} ${member.constructor}(${parameters}) {`,
                `    ${T} value;`,
                '    memset(&value, 0, sizeof value);',
                `    value.tag = ${member.tag};`,
                ...entry.payload.map(
                    (_, item) =>
                        `    value.as.${member.member}.${member.items[item]} = ${member.items[item]};`,
                ),
                '    return value;',
                '}',
                `static inline bool ${member.is}(const ${T} *value) {`,
                `    return value != NULL && value->tag == ${member.tag};`,
                '}',
                `static inline bool ${member.get}(const ${T} *value${outputs ? `, ${outputs}` : ''}) {`,
                `    if (value == NULL || value->tag != ${member.tag}) return false;`,
                ...entry.payload.map(
                    (_, item) =>
                        `    if (out${item}) *out${item} = value->as.${member.member}.${member.items[item]};`,
                ),
                '    return true;',
                '}',
            ];
        }),
    ];
};

/**
 * Readable signature-local names for the fingerprint-based union API. Everything is an alias: a
 * type synonym plus object-like macros, so an alias can never drift from the real functions.
 */
const unionAliasDeclarations = (plan: CBoundaryOptions): string[] => {
    const unions = new Map<string, WireUnionPlan>();
    for (const aggregate of plan.aggregates)
        if (aggregate.kind === 'union') unions.set(aggregate.fingerprint, aggregate);
    return plan.unionAliases.flatMap((alias) => {
        const union = unions.get(alias.fingerprint);
        if (!union) return [];
        const real = cUnionNames(union, cDeclaredType(plan.typeNames, 'union', union.fingerprint));
        const readable = cUnionNames(union, alias.name);
        return [
            '',
            cComment(
                `${alias.role === 'result' ? 'result' : `parameter ${alias.index}`} of ${alias.symbol}`,
            ),
            `typedef ${real.type} ${readable.type};`,
            ...readable.cases.flatMap((entry, index) => {
                const target = real.cases[index]!;
                return [
                    `#define ${entry.tag} ${target.tag}`,
                    `#define ${entry.constructor} ${target.constructor}`,
                    `#define ${entry.is} ${target.is}`,
                    `#define ${entry.get} ${target.get}`,
                ];
            }),
        ];
    });
};

/**
 * Declare one wire list: a read-only element array view, the same shape as `lm_view`. `data` may
 * be NULL only when `length` is zero. The fingerprint names the element type, not the container,
 * so `List(t)` and `Vector(t)` share the declaration.
 */
const listDeclaration = (list: WireListPlan, typeNames?: ClaimedTypeNames): string[] => [
    '',
    cComment(`wire list ${list.fingerprint}`),
    `typedef struct lm_l_${list.fingerprint} { const ${cWireType(list.element, typeNames)} *data; uint64_t length; } lm_l_${list.fingerprint};`,
];

/** Plain typedefs of a type's other source names; they have no helpers of their own. */
const typedefAliases = (
    claimed: { readonly name: string; readonly aliases: readonly string[] } | undefined,
): string[] => (claimed?.aliases ?? []).map((alias) => `typedef ${claimed!.name} ${alias};`);

/**
 * A recursive record or union is forward-declared before the first definition, so a member of its
 * component can hold a pointer to it (or a list of it) before it is complete. Its definition is
 * then a bare `struct` (a second `typedef` would be a C11 feature). Nothing is emitted otherwise.
 */
const forwardDeclarations = (
    aggregates: CBoundaryOptions['aggregates'],
    typeNames?: ClaimedTypeNames,
): string[] => {
    const names = aggregates.flatMap((aggregate) =>
        (aggregate.kind === 'record' || aggregate.kind === 'union') && aggregate.recursive
            ? [cWireType(aggregate, typeNames)]
            : [],
    );
    return names.length
        ? [
              '',
              cComment('forward declarations of recursive wire types'),
              ...names.map((name) => `typedef struct ${name} ${name};`),
          ]
        : [];
};

// Records, unions and lists share one dependency order: each follows every aggregate it contains
// by value (a recursive component is ordered by those edges alone).
const aggregateDeclarations = (
    aggregates: CBoundaryOptions['aggregates'],
    typeNames?: ClaimedTypeNames,
): string[] =>
    aggregates.flatMap((record) => {
        if (record.kind === 'union')
            return [
                ...unionDeclaration(record, typeNames),
                ...typedefAliases(typeNames?.unions.get(record.fingerprint)),
            ];
        if (record.kind === 'list') return listDeclaration(record, typeNames);
        const name = cDeclaredType(typeNames, 'record', record.fingerprint);
        return [
            '',
            cComment(`wire record ${record.fingerprint}`),
            cComment(
                `field map: ${
                    record.fields.map((field) => `f_${field.hex}=${field.name}`).join(', ') ||
                    '(empty record)'
                }`,
            ),
            record.recursive ? `struct ${name} {` : `typedef struct ${name} {`,
            ...(record.fields.length
                ? record.fields.map(
                      (field) =>
                          `    ${slotCType(field.plan, typeNames)}f_${field.hex};${cComment(field.name)}`,
                  )
                : ['    uint8_t reserved; /* empty record placeholder */']),
            record.recursive ? '};' : `} ${name};`,
            ...typedefAliases(typeNames?.records.get(record.fingerprint)),
        ];
    });

/** The wire type declarations of a plan on their own, in definition order (for tests and tools). */
export const cAggregateDeclarations = (
    aggregates: CBoundaryOptions['aggregates'],
    typeNames?: ClaimedTypeNames,
): string[] => [
    ...forwardDeclarations(aggregates, typeNames),
    ...aggregateDeclarations(aggregates, typeNames),
];

const errorDeclarations = (
    errors: CBoundaryOptions['errors'],
    typeNames?: ClaimedTypeNames,
): string[] => errors.flatMap((row) => errorDeclaration(row, typeNames));

const errorDeclaration = (row: BoundaryErrorPlan, typeNames?: ClaimedTypeNames): string[] => {
    if (!row.cases.length) return [];
    const name = cDeclaredType(typeNames, 'error', row.fingerprint);
    return [
        '',
        cComment(`checked-error row ${row.fingerprint}`),
        `typedef struct ${name} {`,
        '    uint32_t tag; /* one-based case discriminator; zero is invalid */',
        '    union {',
        ...row.cases.flatMap((entry) => [
            `        struct { ${
                entry.payload.length
                    ? entry.payload
                          .map((payload, item) => `${cWireType(payload, typeNames)} v${item};`)
                          .join(' ')
                    : 'uint8_t reserved;'
            } } c${entry.discriminator};${cComment(entry.name)}`,
        ]),
        '    } as;',
        `} ${name};`,
        ...typedefAliases(typeNames?.errors.get(row.fingerprint)),
    ];
};

const outcomeDeclaration = (
    typeName: string,
    result: WireValuePlan,
    errorType: string | null,
    typeNames?: ClaimedTypeNames,
): string[] => [
    '',
    `typedef struct ${typeName} {`,
    '    lm_status status;',
    '    union {',
    `        struct { ${cWireType(result, typeNames)} value; } ok;`,
    ...(errorType ? [`        struct { ${errorType} error; } declared;`] : []),
    '        lm_failure failure;',
    '    } as;',
    '    lm_owner owner;',
    `} ${typeName};`,
];

const argsDeclaration = (
    typeName: string,
    parameters: readonly WireValuePlan[],
    typeNames?: ClaimedTypeNames,
): string[] => [
    '',
    `typedef struct ${typeName} {`,
    ...parameters.map(
        (parameter, index) =>
            `    ${cWireType(parameter, typeNames)} a${index};${cComment(`parameter ${index}`)}`,
    ),
    `} ${typeName};`,
];

const hostParameter = (
    parameter: WireValuePlan,
    index: number,
    ownership?: string,
    typeNames?: ClaimedTypeNames,
): string => {
    const base =
        parameter.kind === 'record' || parameter.kind === 'union'
            ? `const ${cWireType(parameter, typeNames)} *a${index}`
            : `${cWireType(parameter, typeNames)} a${index}`;
    return parameter.kind === 'resource' && ownership ? `${base} /* ${ownership} handle */` : base;
};

const statuses: readonly string[] = [
    'typedef uint32_t lm_status;',
    '#define LM_STATUS_OK 0u',
    '#define LM_STATUS_DECLARED_ERROR 1u',
    '#define LM_STATUS_FATAL 2u',
    '#define LM_STATUS_LIFECYCLE_ERROR 3u',
];

export type CGenerated = {
    readonly header: string;
    readonly internalHeader: string;
    readonly bindings: string;
};

/** Generate the three C binding files from the validated boundary and its marshalling plan. */
export function generateC(boundary: ValidatedBoundary, plan: CBoundaryOptions): CGenerated {
    const header: string[] = [
        '/* Generated by the Laminar host-boundary generator. Do not edit. */',
        '#ifndef LAMINAR_BOUNDARY_BINDINGS_H',
        '#define LAMINAR_BOUNDARY_BINDINGS_H',
        '#include <stddef.h>',
        '#include <stdint.h>',
        '#include <stdbool.h>',
        // Union constructors zero their whole value with `memset`.
        ...(plan.aggregates.some((aggregate) => aggregate.kind === 'union')
            ? ['#include <string.h>']
            : []),
        '',
        'typedef struct lm_instance lm_instance;',
        ...statuses,
        '',
        'typedef struct { const uint8_t *data; uint64_t length; } lm_view;',
        'typedef struct {',
        '    void *context;',
        '    void (*release)(void *context);',
        '} lm_owner;',
        'typedef struct { const char *code; const char *message; } lm_failure;',
        ...forwardDeclarations(plan.aggregates, plan.typeNames),
        ...aggregateDeclarations(plan.aggregates, plan.typeNames),
        ...unionAliasDeclarations(plan),
        ...errorDeclarations(plan.errors, plan.typeNames),
        ...plan.hosts.flatMap((host) =>
            outcomeDeclaration(
                host.outcomeType,
                host.signature.result,
                host.errorType,
                plan.typeNames,
            ),
        ),
        ...plan.exports.flatMap((entry) => [
            ...(entry.argsType
                ? argsDeclaration(entry.argsType, entry.signature.parameters, plan.typeNames)
                : []),
            ...outcomeDeclaration(
                entry.outcomeType,
                entry.signature.result,
                entry.errorType,
                plan.typeNames,
            ),
        ]),
        '',
        '/* The host supplies one implementation and one borrowed context per instance. */',
        'typedef struct {',
        '    void *context;',
        ...plan.hosts.map((host) => {
            const parameters = host.signature.parameters
                .map((parameter, index) =>
                    parameter.kind === 'unit'
                        ? undefined
                        : hostParameter(parameter, index, host.ownership?.[index], plan.typeNames),
                )
                .filter((entry): entry is string => entry !== undefined);
            const list = ['void *context', ...parameters, `${host.outcomeType} *out`].join(', ');
            return `    lm_status (*${host.symbol})(${list});`;
        }),
        '} lm_host;',
        '',
        cComment('Copies the table and context; returns NULL in `out` on failure.'),
        'lm_status lm_create(const lm_host *host, lm_instance **out, lm_failure *failure);',
        cComment('Allowed from Ready, Finished and Failed. Frees the instance.'),
        'lm_status lm_destroy(lm_instance *instance);',
        ...plan.exports.map((entry) =>
            entry.argsType
                ? `lm_status ${entry.symbol}(lm_instance *instance, const ${entry.argsType} *args, ${entry.outcomeType} *out);`
                : `lm_status ${entry.symbol}(lm_instance *instance, ${entry.outcomeType} *out);`,
        ),
        '',
        '#endif',
        '',
    ];

    return {
        header: header.join('\n'),
        internalHeader: internalHeader(false).join('\n'),
        bindings: bindingsSource(
            plan.hosts.map((host) => host.symbol),
            boundary.conventions.entryPolicy,
            false,
        ).join('\n'),
    };
}

/** What `program.c` and `bindings.c` share. `reference`: the host counts values between entries. */
const internalHeader = (reference: boolean): string[] => [
    '/* Generated by the Laminar host-boundary generator. Do not edit. */',
    '#ifndef LAMINAR_BOUNDARY_INTERNAL_H',
    '#define LAMINAR_BOUNDARY_INTERNAL_H',
    '#include "bindings.h"',
    '#include <setjmp.h>',
    '#include <stdatomic.h>',
    '',
    'enum {',
    '    LM_STATE_READY = 0,',
    '    LM_STATE_RUNNING = 1,',
    '    LM_STATE_FINISHED = 2,',
    '    LM_STATE_FAILED = 3,',
    '    LM_STATE_DESTROYED = 4',
    '};',
    '',
    ...poolTypes,
    'typedef struct lm_runtime_block lm_runtime_block;',
    ...(reference
        ? [
              '/* The environment of a function that the host made, in a list of those that are held. */',
              'typedef struct lm_hosted {',
              '    struct lm_hosted *previous, *next;',
              '    void (*call)(void);',
              '    void *context;',
              '    void (*release)(void *context);',
              '    bool released;',
              '} lm_hosted;',
          ]
        : []),
    'struct lm_instance {',
    '    lm_host host;',
    '    _Atomic int state;',
    '    jmp_buf *jump;',
    '    lm_failure pending;',
    '    char *failure_message;',
    '    lm_runtime_block *allocations;',
    '    lm_pool pool;',
    ...(reference
        ? [
              '    /* Set from lm_begin to lm_end: the state to go back to, and what was current. */',
              '    bool begun;',
              '    int resumes;',
              '    lm_instance *outer;',
              '    /* A fault in a call that the host made while it was called itself: nothing goes on. */',
              '    bool broken;',
              '    lm_hosted *hosted;',
          ]
        : []),
    '};',
    '',
    'extern _Thread_local lm_instance *lm_current_instance;',
    'lm_instance *lm_current(void);',
    'void lm_set_current(lm_instance *instance);',
    '_Noreturn void lm_boundary_fail(const char *code, const char *message);',
    reference
        ? '_Noreturn void lm_boundary_host_fail(lm_failure failure);'
        : '_Noreturn void lm_boundary_host_fail(const char *code, const char *message, lm_owner owner);',
    'void *lm_runtime_alloc(size_t size);',
    'void lm_runtime_free(void *pointer);',
    ...poolFunctions,
    'int lm_enter(lm_instance *instance);',
    'void lm_complete(lm_instance *instance, int failed);',
    ...(reference
        ? [
              '',
              '/* A call that the host makes of a function, and what it interrupts. */',
              'typedef struct {',
              '    jmp_buf jump;',
              '    bool nested;',
              '    int resumes;',
              '    lm_instance *previous;',
              '} lm_call;',
              'bool lm_call_enter(lm_instance *instance, lm_call *call);',
              'void lm_call_leave(lm_instance *instance, lm_call *call, bool failed);',
              'void lm_hosted_add(lm_instance *instance, lm_hosted *made);',
              'void lm_hosted_release(lm_instance *instance, lm_hosted *held);',
          ]
        : []),
    '',
    '#endif',
    '',
];

/** The codes that a failure has. Another one of the host's is `host-fault`. */
const failureCodes =
    '    const char *codes[] = {"invalid-value", "host-fault", "allocation", "panic", "deferred-type-error", "lifecycle"};';

const hostFailure: readonly string[] = [
    '/* Copy trusted host failure storage before releasing its producer owner. */',
    '_Noreturn void lm_boundary_host_fail(const char *code, const char *message, lm_owner owner) {',
    '    const char *safe_code = "host-fault";',
    failureCodes,
    '    for (size_t n = 0; n < sizeof codes / sizeof *codes; n++) if (code && strcmp(code, codes[n]) == 0) safe_code = codes[n];',
    '    const char *text = message ? message : "host operation failed";',
    '    size_t length = strlen(text);',
    '    extern size_t lm_utf8_valid_length(const unsigned char *, size_t);',
    '    if (lm_utf8_valid_length((const unsigned char *)text, length) != length) { text = "host operation failed"; length = strlen(text); }',
    '    char *copy = malloc(length + 1);',
    '    if (copy) memcpy(copy, text, length + 1);',
    '    if (owner.release) owner.release(owner.context);',
    '    lm_instance *instance = lm_current_instance;',
    '    if (instance) { free(instance->failure_message); instance->failure_message = copy; }',
    '    else free(copy);',
    '    lm_boundary_fail(copy ? safe_code : "allocation", copy ? copy : "failure message allocation failed");',
    '}',
    '',
];

/** Ends the entry for a hosted operation that failed. The text has to last as long as the instance. */
const referenceHostFailure: readonly string[] = [
    '_Noreturn void lm_boundary_host_fail(lm_failure failure) {',
    '    const char *code = "host-fault";',
    failureCodes,
    '    for (size_t n = 0; n < sizeof codes / sizeof *codes; n++)',
    '        if (failure.code && strcmp(failure.code, codes[n]) == 0) code = codes[n];',
    '    const char *text = failure.message ? failure.message : "host operation failed";',
    '    size_t size = strlen(text) + 1;',
    '    char *copy = malloc(size);',
    '    if (!copy) lm_boundary_fail("allocation", "failure message allocation failed");',
    '    memcpy(copy, text, size);',
    '    free(lm_current_instance->failure_message);',
    '    lm_current_instance->failure_message = copy;',
    '    lm_boundary_fail(code, copy);',
    '}',
    '',
];

/**
 * A stretch of host code that counts or builds values of an instance, on this thread. No entry can
 * run in it, and it is refused while one does, as in a hosted operation, which needs none.
 *
 * There is no way back from a helper that runs out of memory: the host is not compiled to be jumped
 * over, and a status from every helper would have to be tested. So `jump` stays unset, which ends
 * the process.
 */
const spans: readonly string[] = [
    'lm_status lm_begin(lm_instance *instance) {',
    '    if (!instance) return LM_STATUS_LIFECYCLE_ERROR;',
    '    int from = LM_STATE_READY;',
    '    if (!atomic_compare_exchange_strong(&instance->state, &from, LM_STATE_RUNNING)) {',
    '        from = LM_STATE_FINISHED;',
    '        if (!atomic_compare_exchange_strong(&instance->state, &from, LM_STATE_RUNNING))',
    '            return LM_STATUS_LIFECYCLE_ERROR;',
    '    }',
    '    instance->begun = true;',
    '    instance->resumes = from;',
    '    instance->outer = lm_current_instance;',
    '    lm_current_instance = instance;',
    '    return LM_STATUS_OK;',
    '}',
    '',
    'lm_status lm_end(lm_instance *instance) {',
    '    if (!instance || lm_current_instance != instance || !instance->begun)',
    '        return LM_STATUS_LIFECYCLE_ERROR;',
    '    instance->begun = false;',
    '    lm_current_instance = instance->outer;',
    '    atomic_store(&instance->state, instance->broken ? LM_STATE_FAILED : instance->resumes);',
    '    return LM_STATUS_OK;',
    '}',
    '',
];

/**
 * The host's calls of functions, and its own that the program holds.
 *
 * A call is nested if the host is running for the instance: in a hosted operation, in a function of
 * its own or in a span. `jump` is unset exactly then. If it faults, the state is not touched, since
 * what the host runs in ends the entry, or the span, once it sees that the instance is broken.
 */
const functionCalls: readonly string[] = [
    'bool lm_call_enter(lm_instance *instance, lm_call *call) {',
    '    call->previous = lm_current_instance;',
    '    call->resumes = atomic_load(&instance->state);',
    '    call->nested = call->resumes == LM_STATE_RUNNING;',
    '    if (call->nested) {',
    '        if (lm_current_instance != instance || instance->jump || instance->broken) return false;',
    '    } else {',
    '        if (call->resumes != LM_STATE_READY && call->resumes != LM_STATE_FINISHED) return false;',
    '        if (!atomic_compare_exchange_strong(&instance->state, &call->resumes, LM_STATE_RUNNING))',
    '            return false;',
    '    }',
    '    lm_current_instance = instance;',
    '    instance->jump = &call->jump;',
    '    return true;',
    '}',
    '',
    'void lm_call_leave(lm_instance *instance, lm_call *call, bool failed) {',
    '    instance->jump = NULL;',
    '    lm_current_instance = call->previous;',
    '    if (failed) instance->broken = true;',
    '    if (!call->nested) atomic_store(&instance->state, failed ? LM_STATE_FAILED : call->resumes);',
    '}',
    '',
    'void lm_hosted_add(lm_instance *instance, lm_hosted *made) {',
    '    made->next = instance->hosted;',
    '    if (made->next) made->next->previous = made;',
    '    instance->hosted = made;',
    '}',
    '',
    '/* The last hold on a function of the host ends. As in a hosted operation, nothing jumps over it. */',
    'void lm_hosted_release(lm_instance *instance, lm_hosted *held) {',
    '    /* lm_destroy has done it, and what it released may still drop the function. */',
    '    if (held->released) return;',
    '    held->released = true;',
    '    if (held->previous) held->previous->next = held->next;',
    '    else instance->hosted = held->next;',
    '    if (held->next) held->next->previous = held->previous;',
    '    if (!held->release) return;',
    '    jmp_buf *jump = instance->jump;',
    '    instance->jump = NULL;',
    '    held->release(held->context);',
    '    instance->jump = jump;',
    '    if (jump && instance->broken)',
    '        lm_boundary_fail(instance->pending.code, instance->pending.message);',
    '}',
    '',
];

function bindingsSource(
    hosted: readonly string[],
    entryPolicy: EntryPolicy,
    reference: boolean,
): string[] {
    const required = hosted.map((symbol) => `!host->${symbol}`).join(' || ');
    return [
        '/* Generated by the Laminar host-boundary generator. Do not edit. */',
        '#include "bindings_internal.h"',
        ...(reference ? ['#include <stdio.h>'] : []),
        '#include <stdlib.h>',
        '#include <string.h>',
        '',
        'struct lm_runtime_block { lm_runtime_block *previous, *next; lm_instance *owner; max_align_t alignment; };',
        '_Thread_local lm_instance *lm_current_instance = NULL;',
        '',
        'lm_instance *lm_current(void) { return lm_current_instance; }',
        'void lm_set_current(lm_instance *instance) { lm_current_instance = instance; }',
        '',
        'static const lm_failure lm_create_null_host = {',
        '    "invalid-value", "lm_create requires a host table and an output slot" };',
        ...(required
            ? [
                  'static const lm_failure lm_create_missing_callback = {',
                  '    "invalid-value", "lm_create requires every host operation callback" };',
              ]
            : []),
        'static const lm_failure lm_create_allocation = {',
        '    "allocation", "lm_create could not allocate an instance" };',
        '',
        'void *lm_runtime_alloc(size_t size) {',
        '    if (size > SIZE_MAX - sizeof(lm_runtime_block)) return NULL;',
        '    lm_runtime_block *block = malloc(sizeof *block + size);',
        '    if (!block) return NULL;',
        '    block->owner = lm_current_instance;',
        '    block->previous = NULL;',
        '    block->next = block->owner ? block->owner->allocations : NULL;',
        '    if (block->next) block->next->previous = block;',
        '    if (block->owner) block->owner->allocations = block;',
        '    return block + 1;',
        '}',
        'void lm_runtime_free(void *pointer) {',
        '    lm_runtime_block *block = (lm_runtime_block *)pointer - 1;',
        '    if (block->previous) block->previous->next = block->next;',
        '    else if (block->owner) block->owner->allocations = block->next;',
        '    if (block->next) block->next->previous = block->previous;',
        '    free(block);',
        '}',
        ...poolGrow,
        '',
        'lm_status lm_create(const lm_host *host, lm_instance **out, lm_failure *failure) {',
        '    if (out) *out = NULL;',
        '    if (!host || !out) {',
        '        if (failure) *failure = lm_create_null_host;',
        '        return LM_STATUS_FATAL;',
        '    }',
        ...(required
            ? [
                  `    if (${required}) {`,
                  '        if (failure) *failure = lm_create_missing_callback;',
                  '        return LM_STATUS_FATAL;',
                  '    }',
              ]
            : []),
        '    lm_instance *instance = calloc(1, sizeof *instance);',
        '    if (!instance) {',
        '        if (failure) *failure = lm_create_allocation;',
        '        return LM_STATUS_FATAL;',
        '    }',
        '    instance->host = *host;',
        '    instance->jump = NULL;',
        '    instance->pending = (lm_failure){NULL, NULL};',
        '    atomic_init(&instance->state, LM_STATE_READY);',
        '    *out = instance;',
        '    return LM_STATUS_OK;',
        '}',
        '',
        'lm_status lm_destroy(lm_instance *instance) {',
        '    if (!instance) return LM_STATUS_LIFECYCLE_ERROR;',
        '    int expected = atomic_load(&instance->state);',
        '    for (;;) {',
        '        if (expected == LM_STATE_RUNNING) return LM_STATUS_LIFECYCLE_ERROR;',
        '        if (atomic_compare_exchange_weak(&instance->state, &expected, LM_STATE_DESTROYED)) {',
        ...(reference
            ? [
                  '            /* Each function of the host is released, which may drop values that it holds. */',
                  '            lm_instance *previous = lm_current_instance;',
                  '            lm_current_instance = instance;',
                  '            instance->broken = true;',
                  '            while (instance->hosted) lm_hosted_release(instance, instance->hosted);',
                  '            lm_current_instance = previous;',
              ]
            : []),
        '            while (instance->allocations) lm_runtime_free(instance->allocations + 1);',
        '            free(instance->failure_message);',
        '            free(instance);',
        '            return LM_STATUS_OK;',
        '        }',
        '    }',
        '}',
        '',
        'int lm_enter(lm_instance *instance) {',
        '    int expected = LM_STATE_READY;',
        '    return atomic_compare_exchange_strong(&instance->state, &expected, LM_STATE_RUNNING);',
        '}',
        '',
        'void lm_complete(lm_instance *instance, int failed) {',
        `    atomic_store(&instance->state, failed ? LM_STATE_FAILED : ${
            entryPolicy === 'repeatable' ? 'LM_STATE_READY' : 'LM_STATE_FINISHED'
        });`,
        '}',
        '',
        ...(reference ? [...spans, ...functionCalls, ...referenceHostFailure] : hostFailure),
        '_Noreturn void lm_boundary_fail(const char *code, const char *message) {',
        '    lm_instance *instance = lm_current_instance;',
        '    if (instance && instance->jump) {',
        '        instance->pending = (lm_failure){code, message};',
        '        longjmp(*instance->jump, 1);',
        '    }',
        ...(reference
            ? [
                  '    /* The host is running, and nothing jumps over its frames: only the process can stop. */',
                  '    fprintf(stderr, "laminar: %s: %s\\n", code, message);',
              ]
            : []),
        '    abort();',
        '}',
        '',
    ];
}

/**
 * The binding files of a boundary that passes the program's own values (ABI 3). `published` is what
 * the lowered program shares with its host, and `abiFingerprint` names the whole interface.
 */
export function generateReferenceC(
    entryPolicy: EntryPolicy,
    /** The members of the host table. */
    hosted: readonly string[],
    published: readonly PublishedDeclaration[],
    abiFingerprint: string,
): CGenerated {
    const header: string[] = [
        '/* Generated by the Laminar host-boundary generator. Do not edit.',
        ' *',
        ' * These are the values that the program itself works on, and nothing checks what a host does',
        ' * with them. docs/host-invariants.md says what it must keep true. In short, for a type T:',
        ' *   T_share(v)  one more hold on v, which is then shared and must not be written',
        ' *   T_dup(v)    a deep copy that nothing else reaches, so it may be written or lent',
        ' *   T_drop(v)   ends a hold',
        ' *   T_make...   a new value, which takes over the holds of what it is made of',
        ' *   T_at_f(&v)  where field f of the record v is',
        ' * All but the last are called between lm_begin and lm_end, or in a hosted operation. A',
        ' * function type has these instead of T_dup and constructors of its parts:',
        ' *   T_call(...)  calls it, between entries or in a hosted operation or a span. If it faults,',
        ' *                it returns LM_STATUS_FATAL here, and what it was called in ends with that',
        ' *   T_make(...)  makes one of a function of the host, which is called as an operation is',
        ' *',
        ' * An entry only borrows its arguments, except for those that it says it takes. What it puts',
        ' * into its outcome, a declared error too, is one hold for the host to end. With',
        ' * LM_STATUS_LIFECYCLE_ERROR it did not run, and took nothing.',
        ' *',
        ' * A hosted operation in lm_host is the other way round. It only borrows its arguments, except',
        ' * for those that it says it is given: it has to share or copy what it keeps. It puts one',
        ' * hold into `as.ok.value` or `as.declared.error` for the program to end, or the reason of a',
        ' * failure into `as.failure`, and returns LM_STATUS_OK, LM_STATUS_DECLARED_ERROR or',
        ' * LM_STATUS_FATAL to say which. The text of a failure is copied once it has returned. It has',
        ' * to return, and cannot call an entry of the instance. */',
        '#ifndef LAMINAR_BOUNDARY_BINDINGS_H',
        '#define LAMINAR_BOUNDARY_BINDINGS_H',
        '#include <stddef.h>',
        '#include <stdint.h>',
        '#include <stdbool.h>',
        '',
        '/* What this header was generated from: the signatures and the layouts below. */',
        `#define LM_ABI_FINGERPRINT "${abiFingerprint}"`,
        '',
        'typedef struct lm_instance lm_instance;',
        ...statuses,
        '',
        cComment('Its text lasts until lm_destroy.'),
        'typedef struct { const char *code; const char *message; } lm_failure;',
        '',
        ...published.flatMap(({ comment, text, apart }) => [
            ...(apart ? [''] : []),
            ...(comment ? [cComment(comment)] : []),
            text,
        ]),
        '',
        cComment('Copies the table and context; returns NULL in `out` on failure.'),
        'lm_status lm_create(const lm_host *host, lm_instance **out, lm_failure *failure);',
        cComment(
            'Allowed between entries, and after a failed one. Frees the instance and its values.',
        ),
        'lm_status lm_destroy(lm_instance *instance);',
        cComment('Allows this thread to count and build values of the instance, until lm_end.'),
        cComment(
            'Refused while an entry runs and after a failed one. Out of memory ends the process.',
        ),
        'lm_status lm_begin(lm_instance *instance);',
        cComment('Spans of different instances end in the reverse order.'),
        'lm_status lm_end(lm_instance *instance);',
        '',
        '#endif',
        '',
    ];
    return {
        header: header.join('\n'),
        internalHeader: internalHeader(true).join('\n'),
        bindings: bindingsSource(hosted, entryPolicy, true).join('\n'),
    };
}
