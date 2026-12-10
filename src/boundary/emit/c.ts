// Generated C publication surface: `bindings.h` (host-facing), `bindings_internal.h` (the
// instance/current-entry plumbing shared with `program.c`) and `bindings.c` (creation,
// destruction and the lifecycle guard). Program and marshalling code lives in `program.c`;
// this module never writes files.
import type {
    BoundaryErrorPlan,
    CBoundaryOptions,
    WireValuePlan,
} from '../../backend/boundary-plan.ts';
import { cUnionTypeName } from '../../backend/boundary-wire.ts';
import type { ValidatedBoundary } from '../types.ts';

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
            return `lm_t_${plan.fingerprint}`;
        case 'union':
            return cUnionTypeName(plan.fingerprint);
    }
};

const cComment = (text: string): string =>
    `/* ${text.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ')} */`;

// Union declarations, constructors and inspection helpers are published by platform unions
// stage 3; `emitBoundary` refuses any boundary containing a union until then, so only records
// reach this point. The aggregate sequence is already in dependency order.
const recordDeclarations = (aggregates: CBoundaryOptions['aggregates']): string[] =>
    aggregates.flatMap((record) =>
        record.kind !== 'record'
            ? []
            : [
                  '',
                  cComment(`wire record ${record.fingerprint}`),
                  cComment(
                      `field map: ${
                          record.fields.map((field) => `f_${field.hex}=${field.name}`).join(', ') ||
                          '(empty record)'
                      }`,
                  ),
                  `typedef struct lm_t_${record.fingerprint} {`,
                  ...(record.fields.length
                      ? record.fields.map(
                            (field) =>
                                `    ${wireCType(field.plan)} f_${field.hex};${cComment(field.name)}`,
                        )
                      : ['    uint8_t reserved; /* empty record placeholder */']),
                  `} lm_t_${record.fingerprint};`,
              ],
    );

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

const hostParameter = (
    parameter: WireValuePlan,
    index: number,
    ownership?: string,
): string => {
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
        ...recordDeclarations(plan.aggregates),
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
        'typedef struct lm_runtime_block lm_runtime_block;',
        'struct lm_instance {',
        '    lm_host host;',
        '    _Atomic int state;',
        '    jmp_buf *jump;',
        '    lm_failure pending;',
        '    char *failure_message;',
        '    lm_runtime_block *allocations;',
        '};',
        '',
        'lm_instance *lm_current(void);',
        'void lm_set_current(lm_instance *instance);',
        '_Noreturn void lm_boundary_fail(const char *code, const char *message);',
        '_Noreturn void lm_boundary_host_fail(const char *code, const char *message, lm_owner owner);',
        'void *lm_runtime_alloc(size_t size);',
        'void lm_runtime_free(void *pointer);',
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
        'static _Thread_local lm_instance *lm_current_instance = NULL;',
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
            boundary.conventions.entryPolicy === 'repeatable' ? 'LM_STATE_READY' : 'LM_STATE_FINISHED'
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
