// Generated Go publication surface: package `bindings` in the host module's reserved
// `laminar_generated/bindings` directory. This file declares the wire types, host interface,
// lifecycle and `Outcome[T,E]` protocol; `program.go` (emitted by the Go lowerer) holds the
// Laminar implementation, conversions and host-call glue. No cgo and no import cycle.
import type {
    BoundaryErrorPlan,
    GoBoundaryOptions,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    commentSafe,
    goRecordTypeName,
    goUnionNames,
    goUnionTypeName,
} from '@/src/backend/boundary-wire.ts';

const goWireType = (plan: WireValuePlan): string => {
    switch (plan.kind) {
        case 'unit':
            return 'struct{}';
        case 'bool':
            return 'bool';
        case 'u8':
            return 'uint8';
        case 'u32':
            return 'uint32';
        case 'int':
            return 'int64';
        case 'u64':
            return 'uint64';
        case 'float':
            return 'float64';
        case 'string':
            return 'string';
        case 'bytes':
            return '[]byte';
        case 'resource':
            return 'uint64';
        case 'record':
            return goRecordTypeName(plan.fingerprint);
        case 'union':
            return goUnionTypeName(plan.fingerprint);
        case 'ref':
            return plan.target === 'union'
                ? goUnionTypeName(plan.fingerprint)
                : goRecordTypeName(plan.fingerprint);
        case 'list':
            return `[]${goWireType(plan.element)}`;
    }
};

/**
 * The type of a record field, union payload item, constructor parameter or getter result. A
 * back-reference to a recursive nominal is a pointer (Go needs no forward declaration, but a struct
 * cannot contain itself by value; a present value is never nil). A slice element is not a slot:
 * `[]T` already holds its elements indirectly, so `goWireType` of a `ref` is right there.
 */
const goSlotType = (plan: WireValuePlan): string =>
    plan.kind === 'ref' ? `*${goWireType(plan)}` : goWireType(plan);

const comment = (text: string): string => `// ${text.replace(/[\r\n\u2028\u2029]+/g, ' ')}`;

/**
 * Declare one wire union: a one-based `Case uint32` (zero is invalid) and typed per-case payload
 * fields `C<discriminator>V<item>`, the same layout as a checked-error row. Constructors set only
 * the active case's fields, so inactive fields stay zero; nothing here allocates or copies a
 * slice. Getters return the typed payload values plus a boolean (zero values on a mismatch).
 */
const unionDeclaration = (union: WireUnionPlan): string[] => {
    const names = goUnionNames(union);
    const T = names.type;
    return [
        comment(`wire union ${union.fingerprint}`),
        comment(
            `cases: ${union.cases.map((entry) => `${entry.discriminator}=${commentSafe(entry.name)}`).join(', ')}`,
        ),
        `type ${T} struct {`,
        '\tCase uint32 // one-based case discriminator; zero is invalid',
        ...union.cases.flatMap((entry, index) =>
            entry.payload.map(
                (payload, item) =>
                    `\t${names.cases[index]!.fields[item]} ${goSlotType(payload)} // ${commentSafe(entry.name)}`,
            ),
        ),
        '}',
        '',
        'const (',
        ...union.cases.map(
            (entry, index) =>
                `\t${names.cases[index]!.tag} uint32 = ${entry.discriminator} // ${commentSafe(entry.name)}`,
        ),
        ')',
        '',
        ...union.cases.flatMap((entry, index) => {
            const member = names.cases[index]!;
            const parameters = entry.payload
                .map((payload, item) => `v${item} ${goSlotType(payload)}`)
                .join(', ');
            const results = [
                ...entry.payload.map((payload, item) => `v${item} ${goSlotType(payload)}`),
                'ok bool',
            ].join(', ');
            return [
                comment(`case ${entry.discriminator}: ${entry.name}`),
                `func ${member.constructor}(${parameters}) ${T} {`,
                `\treturn ${T}{${[
                    `Case: ${member.tag}`,
                    ...entry.payload.map((_, item) => `${member.fields[item]}: v${item}`),
                ].join(', ')}}`,
                '}',
                `func ${member.is}(value ${T}) bool {`,
                `\treturn value.Case == ${member.tag}`,
                '}',
                entry.payload.length
                    ? `func ${member.get}(value ${T}) (${results}) {`
                    : `func ${member.get}(value ${T}) bool {`,
                ...(entry.payload.length
                    ? [
                          `\tif value.Case != ${member.tag} {`,
                          '\t\treturn',
                          '\t}',
                          `\treturn ${[...member.fields.map((field) => `value.${field}`), 'true'].join(', ')}`,
                      ]
                    : [`\treturn value.Case == ${member.tag}`]),
                '}',
                '',
            ];
        }),
    ];
};

/**
 * Readable signature-local names for the fingerprint-based union API: a type alias plus thin
 * forwarding declarations, so an alias can never drift from the real functions.
 */
const unionAliasDeclarations = (plan: GoBoundaryOptions): string[] => {
    const unions = new Map<string, WireUnionPlan>();
    for (const aggregate of plan.aggregates)
        if (aggregate.kind === 'union') unions.set(aggregate.fingerprint, aggregate);
    return plan.unionAliases.flatMap((alias) => {
        const union = unions.get(alias.fingerprint);
        if (!union) return [];
        const real = goUnionNames(union);
        const readable = goUnionNames(union, alias.name);
        return [
            comment(
                `${alias.role === 'result' ? 'result' : `parameter ${alias.index}`} of ${alias.symbol}`,
            ),
            `type ${readable.type} = ${real.type}`,
            'const (',
            ...readable.cases.map(
                (entry, index) => `\t${entry.tag} uint32 = ${real.cases[index]!.tag}`,
            ),
            ')',
            ...readable.cases.flatMap((entry, index) => {
                const target = real.cases[index]!;
                const payload = union.cases[index]!.payload;
                const parameters = payload
                    .map((item, position) => `v${position} ${goSlotType(item)}`)
                    .join(', ');
                const args = payload.map((_, position) => `v${position}`).join(', ');
                const results = [...payload.map((item) => goSlotType(item)), 'bool'].join(', ');
                return [
                    `func ${entry.constructor}(${parameters}) ${readable.type} { return ${target.constructor}(${args}) }`,
                    `func ${entry.is}(value ${readable.type}) bool { return ${target.is}(value) }`,
                    `func ${entry.get}(value ${readable.type}) ${payload.length ? `(${results})` : 'bool'} { return ${target.get}(value) }`,
                ];
            }),
            '',
        ];
    });
};

// Records and unions share one dependency order: each follows every aggregate it contains.
const aggregateDeclarations = (aggregates: GoBoundaryOptions['aggregates']): string[] =>
    aggregates.flatMap((record) =>
        record.kind === 'union'
            ? unionDeclaration(record)
            : record.kind === 'list'
              ? // A list is a plain slice; there is no generated declaration.
                []
              : [
                    comment(`wire record ${record.fingerprint}`),
                    `type ${goRecordTypeName(record.fingerprint)} struct {`,
                    ...record.fields.map(
                        (field) => `\tF_${field.hex} ${goSlotType(field.plan)} // ${field.name}`,
                    ),
                    '}',
                    '',
                ],
    );

/** The wire type declarations of a plan on their own (for tests and tools). */
export const goAggregateDeclarations = aggregateDeclarations;

const errorDeclarations = (errors: GoBoundaryOptions['errors']): string[] =>
    errors.flatMap((row) => errorDeclaration(row));

const errorDeclaration = (row: BoundaryErrorPlan): string[] => {
    if (!row.cases.length) return [];
    return [
        comment(`checked-error row ${row.fingerprint}`),
        `type LmE_${row.fingerprint} struct {`,
        '\tCase uint32 // one-based case discriminator; zero is invalid',
        ...row.cases.flatMap((entry) =>
            entry.payload.map(
                (payload, item) =>
                    `\tC${entry.discriminator}V${item} ${goWireType(payload)} // ${entry.name}`,
            ),
        ),
        '}',
        '',
    ];
};

const outcomeAliases = (
    calls: readonly { outcomeAlias: string; resultType: string; errorType: string }[],
): string[] =>
    calls.flatMap((call) => [
        `type ${call.outcomeAlias} = Outcome[${call.resultType}, ${call.errorType}]`,
    ]);

/** Generate the Go `bindings` package publication file. */
export function generateGo(plan: GoBoundaryOptions): string {
    const lines: string[] = [
        '// Generated by the Laminar host-boundary generator. Do not edit.',
        `package ${plan.packageName}`,
        '',
        'import (',
        ...(plan.hosts.some((host) => host.waits) ? ['\t"context"'] : []),
        '\t"reflect"',
        '\t"sync/atomic"',
        '\t"unicode/utf8"',
        ')',
        '',
        'type Status uint32',
        '',
        'const (',
        '\tStatusOk Status = 0',
        '\tStatusDeclaredError Status = 1',
        '\tStatusFatal Status = 2',
        '\tStatusLifecycleError Status = 3',
        '\t// An operation was interrupted, as the context it was given is done.',
        '\tStatusCancelled Status = 4',
        ')',
        '',
        'type Fatal struct {',
        '\tCode string',
        '\tMessage string',
        '}',
        '',
        'type Outcome[T any, E any] struct {',
        '\tStatus Status',
        '\tValue T',
        '\tError E',
        '\tFailure *Fatal',
        '}',
        '',
        ...aggregateDeclarations(plan.aggregates),
        ...unionAliasDeclarations(plan),
        ...errorDeclarations(plan.errors),
        ...outcomeAliases([...plan.hosts, ...plan.exports]),
        '',
        'type Host interface {',
        ...plan.hosts.map((host) => {
            const parameters = host.signature.parameters
                .map((parameter, index) =>
                    parameter.kind === 'unit'
                        ? undefined
                        : `a${index} ${goWireType(parameter)}${
                              parameter.kind === 'resource' && host.ownership?.[index]
                                  ? ` /* ${host.ownership[index]} handle */`
                                  : ''
                          }`,
                )
                .filter((entry): entry is string => entry !== undefined);
            // Done once the task is cancelled.
            if (host.waits) parameters.unshift('ctx context.Context');
            return `\t${host.symbol}(${parameters.join(', ')}) ${host.outcomeAlias}`;
        }),
        '}',
        '',
        ...plan.exports.flatMap((entry) =>
            entry.argsType
                ? [
                      `type ${entry.argsType} struct {`,
                      ...entry.signature.parameters.map(
                          (parameter, index) =>
                              `\tA${index} ${goWireType(parameter)} // parameter ${index}`,
                      ),
                      '}',
                      '',
                  ]
                : [],
        ),
        'const (',
        '\tlmStateReady int32 = 0',
        '\tlmStateRunning int32 = 1',
        '\tlmStateFinished int32 = 2',
        '\tlmStateFailed int32 = 3',
        '\tlmStateDestroyed int32 = 4',
        ')',
        '',
        'type Instance struct {',
        '\thost Host',
        '\tstate int32',
        '\tprogram *lmBoundaryProgram',
        '}',
        '',
        '// New rejects nil and typed-nil hosts and captures the implementation for the instance.',
        'func New(host Host) (*Instance, *Fatal) {',
        '\tif host == nil {',
        '\t\treturn nil, &Fatal{Code: "invalid-value", Message: "New requires a host implementation"}',
        '\t}',
        '\tvalue := reflect.ValueOf(host)',
        '\tswitch value.Kind() {',
        '\tcase reflect.Chan, reflect.Func, reflect.Interface, reflect.Map, reflect.Ptr, reflect.Slice:',
        '\t\tif value.IsNil() {',
        '\t\t\treturn nil, &Fatal{Code: "invalid-value", Message: "New requires a non-nil host implementation"}',
        '\t\t}',
        '\t}',
        '\tinstance := &Instance{host: host, state: lmStateReady}',
        '\tinstance.program = lmBoundaryNewProgram(instance)',
        '\treturn instance, nil',
        '}',
        '',
        'func (i *Instance) enter() bool {',
        '\treturn atomic.CompareAndSwapInt32(&i.state, lmStateReady, lmStateRunning)',
        '}',
        '',
        'func (i *Instance) complete(completed bool) {',
        '\tstate := lmStateFailed',
        '\tif completed {',
        `\t\tstate = ${plan.entryPolicy === 'repeatable' ? 'lmStateReady' : 'lmStateFinished'}`,
        '\t}',
        '\tatomic.StoreInt32(&i.state, int32(state))',
        '}',
        '',
        '// Destroy is idempotent and is rejected while an entry is running.',
        'func (i *Instance) Destroy() *Fatal {',
        '\tif i == nil {',
        '\t\treturn &Fatal{Code: "lifecycle", Message: "nil instance"}',
        '\t}',
        '\tfor {',
        '\t\tstate := atomic.LoadInt32(&i.state)',
        '\t\tif state == lmStateDestroyed {',
        '\t\t\treturn nil',
        '\t\t}',
        '\t\tif state == lmStateRunning {',
        '\t\t\treturn &Fatal{Code: "lifecycle", Message: "cannot destroy a running instance"}',
        '\t\t}',
        '\t\tif atomic.CompareAndSwapInt32(&i.state, state, lmStateDestroyed) {',
        '\t\t\ti.program = nil',
        '\t\t\ti.host = nil',
        '\t\t\treturn nil',
        '\t\t}',
        '\t}',
        '}',
        '',
        'func lmBoundaryLifecycle[T any, E any]() Outcome[T, E] {',
        '\treturn Outcome[T, E]{Status: StatusLifecycleError, Failure: &Fatal{Code: "lifecycle", Message: "entry is not available"}}',
        '}',
        '',
        'func lmBoundaryFatalCode(code string) bool {',
        '\tswitch code {',
        '\tcase "invalid-value", "host-fault", "allocation", "panic", "deferred-type-error", "lifecycle":',
        '\t\treturn true',
        '\t}',
        '\treturn false',
        '}',
        '',
        ...plan.exports.flatMap((entry) => {
            const parameters = entry.argsType ? `args ${entry.argsType}` : '';
            const value = entry.resultType;
            const error = entry.errorType;
            return [
                `func (i *Instance) ${entry.symbol}(${parameters}) (out ${entry.outcomeAlias}) {`,
                `\tif i == nil || !i.enter() {`,
                `\t\treturn lmBoundaryLifecycle[${value}, ${error}]()`,
                '\t}',
                '\tdefer func() {',
                '\t\tif recovered := recover(); recovered != nil {',
                '\t\t\ti.complete(false)',
                '\t\t\tcode, message := lmBoundaryPanicInfo(recovered)',
                '\t\t\tif !lmBoundaryFatalCode(code) { code = "host-fault" }',
                '\t\t\tif !utf8.ValidString(message) { message = "host operation failed" }',
                `\t\t\tout = ${entry.outcomeAlias}{Status: StatusFatal, Failure: &Fatal{Code: code, Message: message}}`,
                '\t\t}',
                '\t}()',
                `\tout = i.program.${entry.runFunction}(${entry.argsType ? 'args' : ''})`,
                '\tif out.Status > StatusFatal {',
                `\t\tout = ${entry.outcomeAlias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid outcome status"}}`,
                '\t}',
                '\ti.complete(out.Status != StatusFatal)',
                '\treturn',
                '}',
                '',
            ];
        }),
    ];
    return lines.join('\n');
}
