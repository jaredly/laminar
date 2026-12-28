// Generated C publication surface: `bindings.h` (host-facing), `bindings_internal.h` (the
// instance/current-entry plumbing shared with `program.c`) and `bindings.c` (creation,
// destruction and the lifecycle guard). Program and marshalling code lives in `program.c`;
// this module never writes files.
import type {
    BoundaryErrorPlan,
    CBoundaryOptions,
    WireListPlan,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    commentSafe,
    cRecordTypeName,
    cUnionNames,
    cUnionTypeName,
} from '@/src/backend/boundary-wire.ts';
import type { ValidatedBoundary } from '@/src/boundary/types.ts';
import { poolFunctions, poolGrow, poolTypes } from './pool.ts';

const wireCType = (plan: WireValuePlan): string => {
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
            return cRecordTypeName(plan.fingerprint);
        case 'union':
            return cUnionTypeName(plan.fingerprint);
        case 'ref':
            return plan.target === 'union'
                ? cUnionTypeName(plan.fingerprint)
                : cRecordTypeName(plan.fingerprint);
        case 'list':
            return `lm_l_${plan.fingerprint}`;
    }
};

/**
 * The type of a record field, union payload item or constructor parameter. A back-reference to a
 * recursive nominal is a pointer to its (forward-declared, still incomplete) struct; the host owns
 * the pointee for the call, and a present value is never NULL. A list element is not a slot: the
 * list already points at its elements, so `wireCType` of a `ref` is right there.
 */
const slotCType = (plan: WireValuePlan): string =>
    plan.kind === 'ref' ? `const ${wireCType(plan)} *` : `${wireCType(plan)} `;

const cComment = (text: string): string =>
    `/* ${text.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ')} */`;

/**
 * Declare one wire union: a one-based `uint32_t tag` (zero is invalid) and a C union of per-case
 * payload structs named `c<discriminator>`, the same layout as a checked-error row. Nullary cases
 * keep a reserved byte so the struct is never empty in strict C11. Constructors zero the whole
 * value first, so inactive storage is deterministic; nothing here allocates or copies a view.
 */
const unionDeclaration = (union: WireUnionPlan): string[] => {
    const names = cUnionNames(union);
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
                      .map((payload, item) => `${slotCType(payload)}${member.items[item]};`)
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
                      .map((payload, item) => `${slotCType(payload)}${member.items[item]}`)
                      .join(', ')
                : 'void';
            const outputs = entry.payload
                .map((payload, item) => `${slotCType(payload)}*out${item}`)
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
        const real = cUnionNames(union);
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
const listDeclaration = (list: WireListPlan): string[] => [
    '',
    cComment(`wire list ${list.fingerprint}`),
    `typedef struct lm_l_${list.fingerprint} { const ${wireCType(list.element)} *data; uint64_t length; } lm_l_${list.fingerprint};`,
];

/**
 * A recursive record or union is forward-declared before the first definition, so a member of its
 * component can hold a pointer to it (or a list of it) before it is complete. Its definition is
 * then a bare `struct` (a second `typedef` would be a C11 feature). Nothing is emitted otherwise.
 */
const forwardDeclarations = (aggregates: CBoundaryOptions['aggregates']): string[] => {
    const names = aggregates.flatMap((aggregate) =>
        (aggregate.kind === 'record' || aggregate.kind === 'union') && aggregate.recursive
            ? [wireCType(aggregate)]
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
const aggregateDeclarations = (aggregates: CBoundaryOptions['aggregates']): string[] =>
    aggregates.flatMap((record) =>
        record.kind === 'union'
            ? unionDeclaration(record)
            : record.kind === 'list'
              ? listDeclaration(record)
              : [
                    '',
                    cComment(`wire record ${record.fingerprint}`),
                    cComment(
                        `field map: ${
                            record.fields
                                .map((field) => `f_${field.hex}=${field.name}`)
                                .join(', ') || '(empty record)'
                        }`,
                    ),
                    record.recursive
                        ? `struct lm_t_${record.fingerprint} {`
                        : `typedef struct lm_t_${record.fingerprint} {`,
                    ...(record.fields.length
                        ? record.fields.map(
                              (field) =>
                                  `    ${slotCType(field.plan)}f_${field.hex};${cComment(field.name)}`,
                          )
                        : ['    uint8_t reserved; /* empty record placeholder */']),
                    record.recursive ? '};' : `} lm_t_${record.fingerprint};`,
                ],
    );

/** The wire type declarations of a plan on their own, in definition order (for tests and tools). */
export const cAggregateDeclarations = (aggregates: CBoundaryOptions['aggregates']): string[] => [
    ...forwardDeclarations(aggregates),
    ...aggregateDeclarations(aggregates),
];

const errorDeclarations = (errors: CBoundaryOptions['errors']): string[] =>
    errors.flatMap((row) => errorDeclaration(row));

const errorDeclaration = (row: BoundaryErrorPlan): string[] => {
    if (!row.cases.length) return [];
    return [
        '',
        cComment(`checked-error row ${row.fingerprint}`),
        `typedef struct lm_e_${row.fingerprint} {`,
        '    uint32_t tag; /* one-based case discriminator; zero is invalid */',
        '    union {',
        ...row.cases.flatMap((entry) => [
            `        struct { ${
                entry.payload.length
                    ? entry.payload
                          .map((payload, item) => `${wireCType(payload)} v${item};`)
                          .join(' ')
                    : 'uint8_t reserved;'
            } } c${entry.discriminator};${cComment(entry.name)}`,
        ]),
        '    } as;',
        `} lm_e_${row.fingerprint};`,
    ];
};

const outcomeDeclaration = (
    typeName: string,
    result: WireValuePlan,
    errorType: string | null,
): string[] => [
    '',
    `typedef struct ${typeName} {`,
    '    lm_status status;',
    '    union {',
    `        struct { ${wireCType(result)} value; } ok;`,
    ...(errorType ? [`        struct { ${errorType} error; } declared;`] : []),
    '        lm_failure failure;',
    '    } as;',
    '    lm_owner owner;',
    `} ${typeName};`,
];

const argsDeclaration = (typeName: string, parameters: readonly WireValuePlan[]): string[] => [
    '',
    `typedef struct ${typeName} {`,
    ...parameters.map(
        (parameter, index) =>
            `    ${wireCType(parameter)} a${index};${cComment(`parameter ${index}`)}`,
    ),
    `} ${typeName};`,
];

const hostParameter = (parameter: WireValuePlan, index: number, ownership?: string): string => {
    const base =
        parameter.kind === 'record' || parameter.kind === 'union'
            ? `const ${wireCType(parameter)} *a${index}`
            : `${wireCType(parameter)} a${index}`;
    return parameter.kind === 'resource' && ownership ? `${base} /* ${ownership} handle */` : base;
};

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
        'typedef uint32_t lm_status;',
        '#define LM_STATUS_OK 0u',
        '#define LM_STATUS_DECLARED_ERROR 1u',
        '#define LM_STATUS_FATAL 2u',
        '#define LM_STATUS_LIFECYCLE_ERROR 3u',
        '',
        'typedef struct { const uint8_t *data; uint64_t length; } lm_view;',
        'typedef struct {',
        '    void *context;',
        '    void (*release)(void *context);',
        '} lm_owner;',
        'typedef struct { const char *code; const char *message; } lm_failure;',
        ...forwardDeclarations(plan.aggregates),
        ...aggregateDeclarations(plan.aggregates),
        ...unionAliasDeclarations(plan),
        ...errorDeclarations(plan.errors),
        ...plan.hosts.flatMap((host) =>
            outcomeDeclaration(host.outcomeType, host.signature.result, host.errorType),
        ),
        ...plan.exports.flatMap((entry) => [
            ...(entry.argsType ? argsDeclaration(entry.argsType, entry.signature.parameters) : []),
            ...outcomeDeclaration(entry.outcomeType, entry.signature.result, entry.errorType),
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
                        : hostParameter(parameter, index, host.ownership?.[index]),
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

    const internalHeader: string[] = [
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
        'struct lm_instance {',
        '    lm_host host;',
        '    _Atomic int state;',
        '    jmp_buf *jump;',
        '    lm_failure pending;',
        '    char *failure_message;',
        '    lm_runtime_block *allocations;',
        '    lm_pool pool;',
        '};',
        '',
        'extern _Thread_local lm_instance *lm_current_instance;',
        'lm_instance *lm_current(void);',
        'void lm_set_current(lm_instance *instance);',
        '_Noreturn void lm_boundary_fail(const char *code, const char *message);',
        '_Noreturn void lm_boundary_host_fail(const char *code, const char *message, lm_owner owner);',
        'void *lm_runtime_alloc(size_t size);',
        'void lm_runtime_free(void *pointer);',
        ...poolFunctions,
        'int lm_enter(lm_instance *instance);',
        'void lm_complete(lm_instance *instance, int failed);',
        '',
        '#endif',
        '',
    ];

    const required = plan.hosts.map((host) => `!host->${host.symbol}`).join(' || ');
    const bindings: string[] = [
        '/* Generated by the Laminar host-boundary generator. Do not edit. */',
        '#include "bindings_internal.h"',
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
            boundary.conventions.entryPolicy === 'repeatable'
                ? 'LM_STATE_READY'
                : 'LM_STATE_FINISHED'
        });`,
        '}',
        '',
        '/* Copy trusted host failure storage before releasing its producer owner. */',
        '_Noreturn void lm_boundary_host_fail(const char *code, const char *message, lm_owner owner) {',
        '    const char *safe_code = "host-fault";',
        '    const char *codes[] = {"invalid-value", "host-fault", "allocation", "panic", "deferred-type-error", "lifecycle"};',
        '    for (size_t n = 0; n < sizeof codes / sizeof *codes; n++) if (code && strcmp(code, codes[n]) == 0) safe_code = codes[n];',
        '    const char *text = message ? message : "host operation failed";',
        '    size_t length = strlen(text);',
        '    extern int lm_utf8_valid(const uint8_t *, uint64_t);',
        '    if (!lm_utf8_valid((const uint8_t *)text, (uint64_t)length)) { text = "host operation failed"; length = strlen(text); }',
        '    char *copy = malloc(length + 1);',
        '    if (copy) memcpy(copy, text, length + 1);',
        '    if (owner.release) owner.release(owner.context);',
        '    lm_instance *instance = lm_current_instance;',
        '    if (instance) { free(instance->failure_message); instance->failure_message = copy; }',
        '    else free(copy);',
        '    lm_boundary_fail(copy ? safe_code : "allocation", copy ? copy : "failure message allocation failed");',
        '}',
        '',
        '_Noreturn void lm_boundary_fail(const char *code, const char *message) {',
        '    lm_instance *instance = lm_current_instance;',
        '    if (instance && instance->jump) {',
        '        instance->pending = (lm_failure){code, message};',
        '        longjmp(*instance->jump, 1);',
        '    }',
        '    abort();',
        '}',
        '',
    ];

    return {
        header: header.join('\n'),
        internalHeader: internalHeader.join('\n'),
        bindings: bindings.join('\n'),
    };
}
