// The one place that turns a browser platform's plain-JS hosted operations into each engine's
// protocol (docs/plans/unify-browser-host-adapters.md). A platform writes one function per
// operation, keyed by its Laminar qualified name (`Canvas.create`), over plain values: a `number`
// for `Int`, an object for a record, a `bigint` for a resource handle. The adapter reads the
// operation's checked signature and derives both
//
//   - the reference evaluator's `foreign` map (keyed by canonical definition identity), and
//   - the compiled TS engine's `hostOperations` (keyed by adapter symbol),
//
// converting arguments, results and thrown `LaminarThrow` payloads by declared type. A type the
// mapping cannot express fails when the adapter is built, naming the operation, not at a call.
//
// The work is split in three (docs/plans/ts-browser-shared-host-ops.md): `browser-host-plan.ts`
// turns a signature into a serializable codec plan, `browser-host-interpreter.ts` executes a plan
// against one engine's values and carries no imports (a standalone `ts-browser` product embeds it),
// and this file wires plans to the in-process engines, supplying their runtime classes.
// Worker-safe: no DOM and no React.

import { LaminarThrow, LaminarTrap } from './runtime/errors.ts';
import { Char, Vector } from './backends/ts/runtime.ts';
import {
    bindOperation,
    convertOperation,
    type HostRuntime,
    type PlainOperation,
} from './browser-host-interpreter.ts';
import { HostAdapterError, planOperation, type BrowserHostProgram } from './browser-host-plan.ts';
import { hostedDefinitions, type HostedOperation } from './browser-platform.ts';
import type { ForeignOperation } from './eval-typed.ts';
import type { ReplHosted } from './repl.ts';
import { construct, list, named } from './runtime-values.ts';

export { HostAdapterError, type BrowserHostProgram };

export type BrowserHostAdapter = {
    /** The reference evaluator's hooks, keyed by canonical definition identity. */
    foreign: Map<string, ForeignOperation>;
    /** The compiled TS engine's operations, keyed by the `ts-browser` adapter symbol. */
    hostOperations: Record<string, (...args: any[]) => unknown>;
};

const referenceRuntime: HostRuntime = {
    engine: 'reference',
    LaminarThrow,
    LaminarTrap,
    reference: { named: (values, names) => named(values, names), construct, list },
};

const tsRuntime: HostRuntime = { engine: 'ts', LaminarThrow, LaminarTrap, Char, Vector };

/**
 * Build both engines' bindings for a platform's `operations`.
 *
 * `hosted` is the checked platform the program runs against (`ReplHosted`) and `program` is the
 * checked program, whose `ints` mode and nominal constructors decide the engine forms. An
 * operation the platform declares but `operations` omits is simply not bound; an `operations`
 * key that names no hosted operation is an error, as is any type the mapping cannot express.
 * Without a hosted platform there is nothing to bind and the result is empty.
 */
export function createBrowserHostAdapter(
    operations: Readonly<Record<string, HostedOperation>>,
    context: { hosted: ReplHosted | undefined; program: BrowserHostProgram },
): BrowserHostAdapter {
    const adapter: BrowserHostAdapter = { foreign: new Map(), hostOperations: {} };
    const { hosted, program } = context;
    if (!hosted) return adapter;
    const definitions = hostedDefinitions(hosted.operations);
    const signatures = new Map(hosted.operations.map((entry) => [entry.id, entry.signature]));
    const resources = new Set(hosted.resources ?? []);
    for (const [name, operation] of Object.entries(operations)) {
        const id = definitions.get(name);
        if (id === undefined)
            throw new HostAdapterError(
                `the \`${hosted.platform}\` host implements \`${name}\`, which the platform does not declare`,
            );
        const plan = planOperation(name, signatures.get(id)!, program, resources);
        const reference = convertOperation(plan, operation as PlainOperation, referenceRuntime);
        // The evaluator pauses every task while the host does something, so nothing aborts it.
        const signal = () => (plan.waits ? [new AbortController().signal] : []);
        adapter.foreign.set(
            id,
            (args) => reference.call(reference.args([...args, ...signal()])) as any,
        );
        const symbol = hosted.hostOperations?.get(id);
        if (symbol !== undefined)
            adapter.hostOperations[symbol] = bindOperation(
                plan,
                operation as PlainOperation,
                tsRuntime,
            );
    }
    return adapter;
}
