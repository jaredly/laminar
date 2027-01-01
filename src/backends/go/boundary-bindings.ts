// Generated Go publication surface: package `bindings` in the host module's reserved
// `laminar_generated/bindings` directory. This file declares the wire types, host interface,
// lifecycle and `Outcome[T,E]` protocol; `program.go` (emitted by the Go lowerer) holds the
// Laminar implementation, conversions and host-call glue. No cgo and no import cycle.
import type { EntryPolicy } from '@/src/boundary/types.ts';
import type {
    BoundaryErrorPlan,
    GoBoundaryOptions,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    commentSafe,
    goDeclaredType,
    goUnionNames,
    type ClaimedTypeName,
    type ClaimedTypeNames,
} from '@/src/backend/boundary-wire.ts';
import { goErrorType, goWireType } from '@/src/boundary/emit/wire-plan.ts';
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import type { GoEntryMethod, GoFile } from './syntax.ts';

/**
 * The type of a record field, union payload item, constructor parameter or getter result. A
 * back-reference to a recursive nominal is a pointer (Go needs no forward declaration, but a struct
 * cannot contain itself by value; a present value is never nil). A slice element is not a slot:
 * `[]T` already holds its elements indirectly, so `goWireType` of a `ref` is right there.
 */
const goSlotType = (plan: WireValuePlan, names: ClaimedTypeNames | undefined): string =>
    plan.kind === 'ref' ? `*${goWireType(plan, names)}` : goWireType(plan, names);

/** The other source names of a type, as plain aliases: its helpers are only under `name`. */
const typeAliases = (claimed: ClaimedTypeName | undefined): string[] =>
    claimed?.aliases.length
        ? [...claimed.aliases.map((alias) => `type ${alias} = ${claimed.name}`), '']
        : [];

const comment = (text: string): string => `// ${text.replace(/[\r\n\u2028\u2029]+/g, ' ')}`;

/**
 * Declare one wire union: a one-based `Case uint32` (zero is invalid) and typed per-case payload
 * fields `C<discriminator>V<item>`, the same layout as a checked-error row. Constructors set only
 * the active case's fields, so inactive fields stay zero; nothing here allocates or copies a
 * slice. Getters return the typed payload values plus a boolean (zero values on a mismatch).
 */
const unionDeclaration = (union: WireUnionPlan, typeNames?: ClaimedTypeNames): string[] => {
    const names = goUnionNames(union, goDeclaredType(typeNames, 'union', union.fingerprint));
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
                    `\t${names.cases[index]!.fields[item]} ${goSlotType(payload, typeNames)} // ${commentSafe(entry.name)}`,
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
                .map((payload, item) => `v${item} ${goSlotType(payload, typeNames)}`)
                .join(', ');
            const results = [
                ...entry.payload.map(
                    (payload, item) => `v${item} ${goSlotType(payload, typeNames)}`,
                ),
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
        ...typeAliases(typeNames?.unions.get(union.fingerprint)),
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
        const real = goUnionNames(
            union,
            goDeclaredType(plan.typeNames, 'union', union.fingerprint),
        );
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
                    .map((item, position) => `v${position} ${goSlotType(item, plan.typeNames)}`)
                    .join(', ');
                const args = payload.map((_, position) => `v${position}`).join(', ');
                const results = [
                    ...payload.map((item) => goSlotType(item, plan.typeNames)),
                    'bool',
                ].join(', ');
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
const aggregateDeclarations = (
    aggregates: GoBoundaryOptions['aggregates'],
    names?: ClaimedTypeNames,
): string[] =>
    aggregates.flatMap((record) => {
        if (record.kind === 'union') return unionDeclaration(record, names);
        // A list is a plain slice; there is no generated declaration.
        if (record.kind === 'list') return [];
        return [
            comment(`wire record ${record.fingerprint}`),
            `type ${goDeclaredType(names, 'record', record.fingerprint)} struct {`,
            ...record.fields.map(
                (field) => `\tF_${field.hex} ${goSlotType(field.plan, names)} // ${field.name}`,
            ),
            '}',
            '',
            ...typeAliases(names?.records.get(record.fingerprint)),
        ];
    });

/** The wire type declarations of a plan on their own (for tests and tools). */
export const goAggregateDeclarations = aggregateDeclarations;

const errorDeclarations = (
    errors: GoBoundaryOptions['errors'],
    names: ClaimedTypeNames,
): string[] => errors.flatMap((row) => errorDeclaration(row, names));

const errorDeclaration = (row: BoundaryErrorPlan, names: ClaimedTypeNames): string[] => {
    if (!row.cases.length) return [];
    return [
        comment(`checked-error row ${row.fingerprint}`),
        `type ${goErrorType(row, names)} struct {`,
        '\tCase uint32 // one-based case discriminator; zero is invalid',
        ...row.cases.flatMap((entry) =>
            entry.payload.map(
                (payload, item) =>
                    `\tC${entry.discriminator}V${item} ${goWireType(payload, names)} // ${entry.name}`,
            ),
        ),
        '}',
        '',
        ...typeAliases(names.errors.get(row.fingerprint)),
    ];
};

const outcomeAliases = (
    calls: readonly { outcomeAlias: string; resultType: string; errorType: string }[],
): string[] =>
    calls.flatMap((call) => [
        `type ${call.outcomeAlias} = Outcome[${call.resultType}, ${call.errorType}]`,
    ]);

const outcomeStruct: readonly string[] = [
    'type Outcome[T any, E any] struct {',
    '\tStatus Status',
    '\tValue T',
    '\tError E',
    '\tFailure *Fatal',
    '}',
];

/**
 * The types of ABI 3 that a hot module has for itself. A function that it makes has fields of its
 * own types, which only its package can fill in, so it cannot use those of the bindings.
 */
export const moduleDeclarations = ({
    declarations,
}: NonNullable<GoFile['published']>): PublishedDeclaration[] => [
    { text: outcomeStruct.join('\n') },
    ...declarations.filter(({ text }) => /^(?:type|const) (?!Host )/.test(text)),
];

/** The status of an operation that takes a context. */
const interruption: readonly string[] = [
    '\t// An operation was interrupted, as the context it was given is done.',
    '\tStatusCancelled Status = 4',
];

/** The instance's call protocol, which both kinds of values cross by. */
const protocol = (statuses: readonly string[] = []): string[] => [
    'type Status uint32',
    '',
    'const (',
    '\tStatusOk Status = 0',
    '\tStatusDeclaredError Status = 1',
    '\tStatusFatal Status = 2',
    '\tStatusLifecycleError Status = 3',
    ...statuses,
    ')',
    '',
    'type Fatal struct {',
    '\tCode string',
    '\tMessage string',
    '}',
    '',
    ...outcomeStruct,
    '',
];

/** What an instance has besides, and what its methods do about it. */
type InstanceParts = {
    readonly fields?: readonly string[];
    /** What `New` does with the new instance before it makes its program. */
    readonly start?: readonly string[];
    /** What `Destroy` does last. */
    readonly end: readonly string[];
    /** What gives the outcome of an entry that does not run. */
    readonly refuses: readonly string[];
};

const copying: InstanceParts = {
    end: ['\t\t\ti.program = nil', '\t\t\ti.host = nil'],
    refuses: [
        'func lmBoundaryLifecycle[T any, E any]() Outcome[T, E] {',
        '\treturn Outcome[T, E]{Status: StatusLifecycleError, Failure: &Fatal{Code: "lifecycle", Message: "entry is not available"}}',
        '}',
        '',
    ],
};

/** The parts of an instance whose host is called by one goroutine at a time (ABI 3). */
const hosting: InstanceParts = {
    ...copying,
    fields: [
        '\t// Whether the host is running for the program, which can be called then.',
        '\thosting bool',
        '\t// What stopped a call that the host made then: nothing goes on after it.',
        '\tbroken *Fatal',
    ],
};

/**
 * The parts of an instance with tasks (ABI 3). These may still run after `Destroy`, so the program
 * and the host stay. All else that several goroutines use is atomic.
 */
const working: InstanceParts = {
    fields: [
        '\t// What stopped the instance, for good: a panic, or Destroy. Nothing goes on after it.',
        '\tstopped atomic.Pointer[Fatal]',
        '\t// The context of all tasks, which is done once the instance is stopped.',
        '\twork context.Context',
        '\tcancel context.CancelFunc',
    ],
    start: ['\tinstance.work, instance.cancel = context.WithCancel(context.Background())'],
    end: ['\t\t\ti.stop(&Fatal{Code: "lifecycle", Message: "the instance was destroyed"})'],
    refuses: [
        'func lmBoundaryLifecycle[T any, E any](i *Instance) Outcome[T, E] {',
        '\treturn Outcome[T, E]{Status: StatusLifecycleError, Failure: i.refusal("entry is not available")}',
        '}',
        '',
        '// Says why a call does not run, if it is that the instance has stopped.',
        'func (i *Instance) refusal(message string) *Fatal {',
        '\tif i != nil {',
        '\t\tif stopped := i.stopped.Load(); stopped != nil {',
        '\t\t\tmessage += ": " + stopped.Message',
        '\t\t}',
        '\t}',
        '\treturn &Fatal{Code: "lifecycle", Message: message}',
        '}',
        '',
    ],
};

/** The instance, and when it can be entered. */
const lifecycle = (
    entryPolicy: EntryPolicy,
    { fields, start, end, refuses }: InstanceParts,
): string[] => [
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
    ...(fields ?? []),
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
    ...(start ?? []),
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
    `\t\tstate = ${entryPolicy === 'repeatable' ? 'lmStateReady' : 'lmStateFinished'}`,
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
    ...end,
    '\t\t\treturn nil',
    '\t\t}',
    '\t}',
    '}',
    '',
    ...refuses,
    'func lmBoundaryFatalCode(code string) bool {',
    '\tswitch code {',
    '\tcase "invalid-value", "host-fault", "allocation", "panic", "deferred-type-error", "lifecycle":',
    '\t\treturn true',
    '\t}',
    '\treturn false',
    '}',
    '',
];

/** What ends the program's code if the host failed, or returned what it cannot. */
const statusChecks: readonly string[] = [
    '\tif status == StatusFatal && failure != nil {',
    '\t\tpanic(lmBoundaryFailure{code: failure.Code, message: failure.Message})',
    '\t}',
    '\tif status == StatusFatal {',
    '\t\tpanic(lmBoundaryFailure{code: "host-fault", message: "host operation failed"})',
    '\t}',
    '\tif status != StatusOk && !(declares && status == StatusDeclaredError) {',
    '\t\tpanic(lmBoundaryFailure{code: "invalid-value", message: "invalid host outcome status"})',
    '\t}',
];

/** What the outcome of a call that panicked says of it. */
const faultOf: readonly string[] = [
    'func lmBoundaryFault(recovered any) *Fatal {',
    '\tcode, message := lmBoundaryPanicInfo(recovered)',
    '\tif !lmBoundaryFatalCode(code) {',
    '\t\tcode = "host-fault"',
    '\t}',
    '\tif !utf8.ValidString(message) {',
    '\t\tmessage = "host operation failed"',
    '\t}',
    '\treturn &Fatal{Code: code, Message: message}',
    '}',
    '',
];

/**
 * The program's calls of the host, and the host's of functions. One of these is nested if the host
 * is running for the instance. If it fails, the state is not touched, since what called the host
 * ends the entry once the host has returned.
 */
const hostCalls: readonly string[] = [
    '// Ends the entry if the host failed, or returned what it cannot.',
    'func (i *Instance) returned(status Status, failure *Fatal, declares bool) {',
    '\ti.hosting = false',
    '\tif i.broken != nil {',
    '\t\tpanic(lmBoundaryFailure{code: i.broken.Code, message: i.broken.Message})',
    '\t}',
    ...statusChecks,
    '}',
    '',
    'func (i *Instance) enterCall() (resumes int32, entered bool) {',
    '\tresumes = atomic.LoadInt32(&i.state)',
    '\tswitch resumes {',
    '\tcase lmStateRunning:',
    '\t\tentered = i.hosting && i.broken == nil',
    '\t\tif entered {',
    '\t\t\ti.hosting = false',
    '\t\t}',
    '\tcase lmStateReady, lmStateFinished:',
    '\t\tentered = atomic.CompareAndSwapInt32(&i.state, resumes, lmStateRunning)',
    '\t}',
    '\treturn',
    '}',
    '',
    '// Is deferred by a call, whose panic it stops.',
    'func (i *Instance) leaveCall(resumes int32, status *Status, failure **Fatal) {',
    '\tif recovered := recover(); recovered != nil {',
    '\t\t*status, *failure = StatusFatal, lmBoundaryFault(recovered)',
    '\t\ti.broken = *failure',
    '\t}',
    '\tif resumes == lmStateRunning {',
    '\t\ti.hosting = true',
    '\t\treturn',
    '\t}',
    '\tif i.broken != nil {',
    '\t\tresumes = lmStateFailed',
    '\t}',
    '\tatomic.StoreInt32(&i.state, resumes)',
    '}',
    '',
    'func lmBoundaryUncalled[T any](out Outcome[T, struct{}]) Outcome[T, struct{}] {',
    '\tout.Status = StatusLifecycleError',
    '\tout.Failure = &Fatal{Code: "lifecycle", Message: "function cannot be called now"}',
    '\treturn out',
    '}',
    '',
    ...faultOf,
];

/**
 * The same for a program with tasks, which call the host at the same time, as goroutines of the
 * host's may call functions. The first panic in any of them stops the instance: whatever waits, or
 * is about to call the host, panics with it too, down to its entry, call or task.
 */
const taskCalls: readonly string[] = [
    '// Ends all that runs in the instance, unless it has been stopped already.',
    'func (i *Instance) stop(fault *Fatal) {',
    '\tif i.stopped.CompareAndSwap(nil, fault) {',
    '\t\ti.cancel()',
    '\t}',
    '}',
    '',
    '// Stops the instance after a panic, and gives what stopped it first.',
    'func (i *Instance) failed(recovered any) *Fatal {',
    '\ti.stop(lmBoundaryFault(recovered))',
    '\tfault := *i.stopped.Load()',
    '\treturn &fault',
    '}',
    '',
    '// Whether a task stopped the instance before the entry that has begun.',
    'func (i *Instance) halted() bool {',
    '\tif i.stopped.Load() == nil {',
    '\t\treturn false',
    '\t}',
    '\ti.complete(false)',
    '\treturn true',
    '}',
    '',
    '// Ends the goroutine, or the call that it is in, if the instance is stopped.',
    'func (i *Instance) proceed() {',
    '\tif stopped := i.stopped.Load(); stopped != nil {',
    '\t\tpanic(lmBoundaryFailure{code: stopped.Code, message: stopped.Message})',
    '\t}',
    '}',
    '',
    '// Stops the instance if the host failed, or returned what it cannot.',
    'func (i *Instance) returned(status Status, failure *Fatal, declares bool) {',
    '\ti.proceed()',
    ...statusChecks,
    '}',
    '',
    '// Whether an operation was interrupted, which it can be only if its task is cancelled.',
    'func (i *Instance) interrupted(status Status, task context.Context) bool {',
    '\ti.proceed()',
    '\tif status == StatusCancelled && task.Err() == nil {',
    '\t\tpanic(lmBoundaryFailure{code: "host-fault", message: "a host operation was interrupted, but its task is not cancelled"})',
    '\t}',
    '\treturn status == StatusCancelled',
    '}',
    '',
    '// Is deferred by a task, with what it recovered.',
    'func (i *Instance) leaveTask(recovered any, cancel func()) {',
    '\tif recovered != nil {',
    '\t\ti.failed(recovered)',
    '\t}',
    '\tcancel()',
    '}',
    '',
    '// Is deferred by a call, whose panic it stops.',
    'func (i *Instance) leaveCall(status *Status, failure **Fatal) {',
    '\tif recovered := recover(); recovered != nil {',
    '\t\t*status, *failure = StatusFatal, i.failed(recovered)',
    '\t}',
    '}',
    '',
    'func lmBoundaryUncalled[T any](i *Instance, out Outcome[T, struct{}]) Outcome[T, struct{}] {',
    '\tout.Status = StatusLifecycleError',
    '\tout.Failure = i.refusal("function cannot be called now")',
    '\treturn out',
    '}',
    '',
    ...faultOf,
];

/** What a host sees of an entry. */
export const methodSignature = ({ outcome, parameters, symbol }: GoEntryMethod): string =>
    `func (i *Instance) ${symbol}(${parameters.map((p) => `${p.name} ${p.type}`).join(', ')}) (out ${outcome})`;

/** The method of an entry, with what is only to be done for outcomes that may not be valid. */
const entryMethod = (entry: GoEntryMethod, check: readonly string[] = []): string[] => [
    ...(entry.comment ? [comment(entry.comment)] : []),
    `${methodSignature(entry)} {`,
    `\tif ${(entry.needed ?? []).map((name) => `${name} == nil || `).join('')}i == nil || !i.enter() {`,
    `\t\treturn lmBoundaryLifecycle[${entry.types}]()`,
    '\t}',
    '\tdefer func() {',
    '\t\tif recovered := recover(); recovered != nil {',
    '\t\t\ti.complete(false)',
    '\t\t\tcode, message := lmBoundaryPanicInfo(recovered)',
    '\t\t\tif !lmBoundaryFatalCode(code) { code = "host-fault" }',
    '\t\t\tif !utf8.ValidString(message) { message = "host operation failed" }',
    `\t\t\tout = ${entry.outcome}{Status: StatusFatal, Failure: &Fatal{Code: code, Message: message}}`,
    '\t\t}',
    '\t}()',
    `\tout = i.program.${entry.run}`,
    ...check,
    '\ti.complete(out.Status != StatusFatal)',
    '\treturn',
    '}',
    '',
];

/** The method of an entry of a program with tasks: a panic in any of them ends it too. */
const taskEntryMethod = (entry: GoEntryMethod): string[] => [
    ...(entry.comment ? [comment(entry.comment)] : []),
    `${methodSignature(entry)} {`,
    `\tif ${(entry.needed ?? []).map((name) => `${name} == nil || `).join('')}i == nil || !i.enter() || i.halted() {`,
    `\t\treturn lmBoundaryLifecycle[${entry.types}](i)`,
    '\t}',
    '\tdefer func() {',
    '\t\tif recovered := recover(); recovered != nil {',
    `\t\t\tout = ${entry.outcome}{Status: StatusFatal, Failure: i.failed(recovered)}`,
    '\t\t\ti.complete(false)',
    '\t\t}',
    '\t}()',
    `\tout = i.program.${entry.run}`,
    '\ti.proceed()',
    '\ti.complete(true)',
    '\treturn',
    '}',
    '',
];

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
        ...protocol(interruption),
        ...aggregateDeclarations(plan.aggregates, plan.typeNames),
        ...unionAliasDeclarations(plan),
        ...errorDeclarations(plan.errors, plan.typeNames),
        ...outcomeAliases([...plan.hosts, ...plan.exports]),
        '',
        'type Host interface {',
        ...plan.hosts.map((host) => {
            const parameters = host.signature.parameters
                .map((parameter, index) =>
                    parameter.kind === 'unit'
                        ? undefined
                        : `a${index} ${goWireType(parameter, plan.typeNames)}${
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
                              `\tA${index} ${goWireType(parameter, plan.typeNames)} // parameter ${index}`,
                      ),
                      '}',
                      '',
                  ]
                : [],
        ),
        ...lifecycle(plan.entryPolicy, copying),
        ...plan.exports.flatMap((entry) =>
            entryMethod(
                {
                    symbol: entry.symbol,
                    parameters: entry.argsType ? [{ name: 'args', type: entry.argsType }] : [],
                    outcome: entry.outcomeAlias,
                    types: `${entry.resultType}, ${entry.errorType}`,
                    run: `${entry.runFunction}(${entry.argsType ? 'args' : ''})`,
                },
                [
                    '\tif out.Status > StatusFatal {',
                    `\t\tout = ${entry.outcomeAlias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid outcome status"}}`,
                    '\t}',
                ],
            ),
        ),
    ];
    return lines.join('\n');
}

/**
 * The bindings of a boundary that passes the program's own values (ABI 3). `published` is what the
 * lowered program shares.
 */
export function generateReferenceGo(
    packageName: string,
    entryPolicy: EntryPolicy,
    { declarations, entries }: NonNullable<GoFile['published']>,
    abiFingerprint: string,
    { scheduler, waits }: { scheduler: boolean; waits: boolean },
): string {
    const lines = [
        '// Generated by the Laminar host-boundary generator. Do not edit.',
        '',
        '// Package bindings has the values that the program itself works on, and nothing checks what a',
        '// host does with them. docs/host-invariants.md says what it must keep true. In short:',
        '//',
        '//   - Assigning a value copies its pointers and slices, so both are the same value.',
        '//   - Write only what is alone: what nothing else reaches, constants of the program included.',
        '//   - T_dup(v) is a deep copy of v, for any type T, which may be written, lent or given.',
        '//   - T_make...(...) is a new value of what it is given, and T_at_f(&v) is where field f of the',
        '//     record v is.',
        ...(scheduler
            ? [
                  '//   - T_call(instance, f, ...) calls f, for a function type T, at any time and on any goroutine.',
                  '//     T_make(instance, call) makes one of a function of the host, which is called as a method of',
                  '//     the Host is. program.go has both, and T_dup.',
              ]
            : [
                  '//   - T_call(instance, f, ...) calls f, for a function type T, between entries or in a method of',
                  '//     the Host. T_make(instance, call) makes one of a function of the host, which is called as',
                  '//     a method of the Host is. program.go has both, and T_dup.',
              ]),
        '//',
        '// An entry only borrows its arguments, except for those that it says it takes. It writes through',
        '// a pointer until it returns. With StatusLifecycleError it did not run, and took nothing. After',
        '// StatusFatal what it was lent or given is not to be used.',
        '//',
        '// A method of the Host is the other way round: it only borrows its arguments, except for those',
        ...(scheduler
            ? [
                  '// that it says it is given. Tasks call these methods, and functions of the host, at the same time,',
                  '// and a detached one also between entries. What crosses without `mut` may be read by any of them',
                  '// from then on, so write a T_dup of it. A panic in any task stops the instance, and so does Destroy.',
              ]
            : [
                  '// that it says it is given. One goroutine at a time may use an instance and its values.',
              ]),
        `package ${packageName}`,
        '',
        'import (',
        ...(scheduler || waits ? ['\t"context"'] : []),
        '\t"reflect"',
        '\t"sync/atomic"',
        '\t"unicode/utf8"',
        ')',
        '',
        '// LmAbiFingerprint names the signatures and the declarations that this file was generated from.',
        `const LmAbiFingerprint = "${abiFingerprint}"`,
        '',
        ...protocol(scheduler || waits ? interruption : []),
        ...declarations.flatMap(({ comment: note, text, apart }) => [
            ...(apart ? [''] : []),
            ...(note ? [comment(note)] : []),
            text,
        ]),
        '',
        ...lifecycle(entryPolicy, scheduler ? working : hosting),
        ...(scheduler ? taskCalls : hostCalls),
        ...entries.flatMap((entry) => (scheduler ? taskEntryMethod(entry) : entryMethod(entry))),
    ];
    return lines.join('\n');
}
