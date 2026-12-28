/**
 * The entries of a boundary that passes the program's own values (ABI 3). Each is a method of the
 * instance, in the bindings, around a function here that calls the program's code with the host's
 * arguments as they are and puts the result or the error into an outcome. Nothing is converted or
 * copied. A `mut ~T` argument is a pointer to the host's variable, which the program writes where it
 * is.
 */
import type { ReferenceEntry } from '@/src/backend/boundary-plan.ts';
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import type { ConcreteABI } from '@/src/concrete-ir/concrete-ir.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { GoNames } from '../names.ts';
import type { GoEntryMethod, GoFile, GoFunction, Statement } from '../syntax.ts';
import { failureType } from './hot.ts';
import { instanceProgram } from './instance.ts';
import type { GoLowering, GoReferenceOptions } from './module.ts';
import { crossingType, outcomeName, publishedTypes } from './published.ts';
import { functionHelpers } from './reference-functions.ts';
import { declareHost, lentLayout, resource } from './reference-operations.ts';

type Run = {
    /** The function that the method calls. */
    name: string;
    entry: ReferenceEntry;
    /** The id of the program's code, and how that is called. */
    code: string;
    abi: ConcreteABI;
};

/** The file of the program, with what the bindings have for the host. */
export function referenceProgram(
    low: GoLowering,
    { packageName, entries, operations }: GoReferenceOptions,
    /** Those of the program's code. */
    functions: GoFunction[],
): GoFile {
    const { abi, code, program } = low.layouts;
    const { addHelper, declare, helpers } = low.registry;
    declare(
        'lmBoundaryFailure',
        failureType(
            low,
            'type lmBoundaryFailure struct { code string; message string }',
            'lmBoundaryFailure',
            ['f.code', 'f.message'],
        ),
    );
    const types = publishedTypes(low, low.reference!.published, functionHelpers);
    const runs = entries.map((entry, n): Run => {
        const id = program.entries[n]!;
        return { name: `lmBoundaryRun${n}`, entry, code: id, abi: abi(code(id).abi) };
    });
    const published = {
        declarations: [
            ...types.declarations,
            ...declareHost(low, operations),
            ...runs.map((run) => outcome(low, run)),
        ],
        entries: runs.map((run) => entryMethod(low, run)),
    };
    for (const run of runs) addHelper(run.name, () => runEntry(low, run));
    const names = runs.map((run) => run.name);
    // Those are for the host, which has its own of them already if this is a module.
    const shared = low.hot?.version.module ? [] : types.functions;
    const all = [...functions, ...helpers, ...shared];
    return { ...instanceProgram(low, packageName, all, names), published };
}

/** What the host passes for each parameter. */
const parameterTypes = (low: GoLowering, { abi, entry }: Run): string[] =>
    abi.arguments.map((id, n) => {
        const how = entry.parameters[n]!;
        if (how === 'handle') return 'uint64';
        const whole = how === 'lens' ? lentLayout(low.layouts, id) : id;
        return `${how === 'lens' ? '*' : ''}${crossingType(low, entry.types.parameters[n]!, whole)}`;
    });

/** What the outcome of an entry has: its result, and its error. */
const outcomeTypes = (low: GoLowering, { abi, entry }: Run): string =>
    `${crossingType(low, entry.types.result, abi.result)}, ${abi.error ? low.names.type(abi.error) : 'struct{}'}`;

const outcome = (low: GoLowering, run: Run): PublishedDeclaration => ({
    text: `type ${outcomeName(run.entry.symbol)} = Outcome[${outcomeTypes(low, run)}]`,
});

function entryMethod(low: GoLowering, run: Run): GoEntryMethod {
    const { abi, entry, name } = run;
    const { symbol, parameters: how, alone } = entry;
    const scalar = (id: string) => isScalarStorage(low.layouts.layout(id).kind);
    const parameters = parameterTypes(low, run).map((type, n) => ({ name: `a${n}`, type }));
    const given = abi.arguments.flatMap((id, n) =>
        how[n] === 'given' && !scalar(id) ? [`a${n}`] : [],
    );
    const lent = how.flatMap((h, n) => (h === 'lens' ? [`a${n}`] : []));
    const notes = [
        ...(given.length ? [`Takes ${given.join(' and ')} from the host.`] : []),
        ...(lent.length ? [`Writes through ${lent.join(' and ')}.`] : []),
        ...(alone && !scalar(abi.result) ? ['The result is alone.'] : []),
    ];
    return {
        symbol,
        ...(notes.length ? { comment: notes.join(' ') } : {}),
        parameters,
        needed: lent,
        outcome: outcomeName(symbol),
        types: outcomeTypes(low, run),
        run: `${name}(${parameters.map((p) => p.name).join(', ')})`,
    };
}

function runEntry(low: GoLowering, run: Run): GoFunction {
    const { abi, code, entry, name } = run;
    const { package: names, noTask, type } = low.names;
    const result = outcomeName(entry.symbol);
    // It calls the program's functions, so its own names must not hide one.
    const local = new GoNames(names.taken);
    const parameters = parameterTypes(low, run).map((type, n) => ({
        name: local.source(`a${n}`),
        type,
    }));
    const body: Statement[] = [];
    const given = parameters.map(({ name }, n) => {
        const how = entry.parameters[n]!;
        const id = abi.arguments[n]!;
        if (how === 'lens') return `${type(id)}{read: ${name}}`;
        if (how !== 'handle') return name;
        // The program's lens is on a resource of its own, which holds the handle for the call.
        const cell = local.source('cell');
        body.push(`${cell} := ${resource(low, lentLayout(low.layouts, id), name)}`);
        return `${type(id)}{read: &${cell}}`;
    });
    const call = low.code.callCode(code, () => 'nil', noTask, given);
    if (abi.error) {
        const [made, thrown, failed] = ['made', 'thrown', 'failed'].map((n) => local.source(n));
        body.push(
            `${made}, ${thrown}, ${failed} := ${call}`,
            {
                head: `if ${failed}`,
                body: [`return ${result}{Status: StatusDeclaredError, Error: ${thrown}}`],
            },
            `return ${result}{Status: StatusOk, Value: ${made}}`,
        );
    } else body.push(`return ${result}{Status: StatusOk, Value: ${call}}`);
    const list = parameters.map((p) => `${p.name} ${p.type}`).join(', ');
    return { signature: `func ${name}(${list}) ${result}`, body };
}
