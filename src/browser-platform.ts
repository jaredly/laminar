// The worker-safe contract of a browser platform: the suspension payload, the host, the reducer
// and the shared console reducer. Suspensions, events and snapshots cross the worker boundary
// via structured clone. This module has no imports outside `src/`: no React and no DOM.

import { decodeDeclarationIdentity } from './frontend/identity.ts';
import type { HostRequest } from './eval-tasks.ts';

export type BrowserPlatformSuspension = { kind: string; payload?: unknown };
export type TerminalSuspension = { kind: 'input' } | { kind: 'key'; milliseconds: number };

/** Console hosts use strings for line/key replies; other hosts own their own reply types. */
function terminal(suspension: BrowserPlatformSuspension): TerminalSuspension | undefined {
    if (suspension.kind === 'input') return { kind: 'input' };
    if (suspension.kind !== 'key') return undefined;
    const { payload } = suspension;
    const timeout =
        payload && typeof payload === 'object' && 'milliseconds' in payload
            ? payload.milliseconds
            : undefined;
    return { kind: 'key', milliseconds: typeof timeout === 'number' ? timeout : 0 };
}

export interface BrowserPlatformReducer<State = unknown, Event = unknown> {
    initial(): State;
    reduce(state: State, event: Event): State;
    /** Start an operation, clearing transient state while keeping persistent state. */
    begin?(state: State): State;
    /** The portion of the view's state needed to seed the next worker. */
    snapshot?(state: State): unknown;
    /** May an already-posted event still apply after Stop, before the next operation starts? */
    retainAfterStop?(event: Event): boolean;
    /** Optional terminal input semantics (line echo and buffered keys). */
    terminal?(suspension: BrowserPlatformSuspension): TerminalSuspension | undefined;
}

/** The context a host is created with. */
export interface BrowserPlatformContext {
    stdout(text: string): void;
    emit(event: unknown): void;
    suspend(kind: string, payload?: unknown): Extract<HostRequest, { op: 'platform' }>;
    operations: readonly { id: string }[];
    /** State persisted by the platform view across operations, not shared with other hosts. */
    snapshot: unknown;
    /** Opaque arguments passed by the initiating view to start a document run. */
    args: unknown;
}

/**
 * One hosted operation in plain JavaScript, keyed in `BrowserPlatformRun.operations` by its
 * Laminar qualified name (`Canvas.create`). It takes plain arguments and returns a plain result:
 * `Int` is a `number`, a record is an object, a resource handle is a `bigint` (see
 * `src/browser-host-adapter.ts` for the full mapping). It throws a `LaminarThrow` of a declared
 * case, with plain payloads, for a checked error. An operation that suspends the program (input,
 * keys, frames) is a generator function that yields `suspend(...)` requests and returns its
 * result. The shared adapter converts it for the reference evaluator and the compiled engine.
 */
export type HostedOperation = (...args: any[]) => unknown;

/**
 * A loaded direct Wasm program: one method per exported entry symbol, over the boundary's plain
 * JavaScript wire values (`Int` is a `bigint`, a record is an object, a union is `{ tag, items }`).
 * Entries with a checked error row return `{ status, value | error }`; the others return the value.
 */
export type BrowserPlatformWasmProgram = {
    readonly [symbol: string]: (...args: unknown[]) => unknown;
};

/**
 * What a host's `createHost` returns. `operations` is the run's single record of hosted operations,
 * keyed by qualified name; the worker binds it to both engines with `createBrowserHostAdapter`
 * (`src/browser-host-adapter.ts`), so the host never supplies engine-specific hooks. A host that
 * also runs its platform on direct Wasm supplies `wasm`: the worker loads the generated program
 * and hands it to that generator, which drives the exported entries through the same suspension
 * loop as the other engines.
 */
export interface BrowserPlatformRun {
    operations?: Record<string, HostedOperation>;
    /**
     * Direct Wasm: return the generator that drives the loaded program, yielding the same host
     * suspension requests as the hosted operations.
     */
    wasm?(program: BrowserPlatformWasmProgram): Generator<HostRequest, unknown, unknown>;
    /** Publish platform-owned completion state; the REPL formats standalone values itself. */
    finishDocument?(value: unknown, hasPlatform: boolean): void;
}

/** Engines that can run a platform's prompt cells and documents in the browser. */
export type ReplCellEngine = 'reference' | 'ts' | 'wasm';

/** The contract a platform package's `host/browser/host.ts` exports as `browserHost`. */
export interface BrowserPlatformHost {
    id: string;
    /** When omitted, the host can run on every in-browser engine. */
    engines?: readonly ReplCellEngine[];
    createHost(context: BrowserPlatformContext): BrowserPlatformRun;
    /**
     * The Laminar call expression that starts the application's entry with the view's input, or
     * `undefined` to leave the prepared root entry-free. It replaces the default
     * `${entries[0]}()` linked by `src/project-files.ts`. An editor check and a proposal
     * supply no arguments, so the call must then be valid and harmless (an empty configuration).
     */
    entryCall?(args: unknown): string | undefined;
}

/**
 * One generated registry entry (`web/browser-platforms.generated.ts`): a package's browser host
 * and its reducer. `package` is the package's path relative to `examples/platforms`, kept for
 * diagnostics only.
 */
export interface BrowserPlatformEntry extends BrowserPlatformHost {
    package: string;
    reducer: BrowserPlatformReducer<any, any>;
}

/**
 * A platform schema requirement, as it crosses to the main thread in a document summary:
 * `name` is the type the contract wrote (`Config`), `descriptor` is the checked shape as plain
 * JSON data (nominal references inlined), and `runtime` is the generated JavaScript whose
 * `encodeInput(value)` the view evaluates once to validate a form value and produce its canonical
 * transport bytes. Both are compiler output, never user input.
 */
export type PlatformSchema = { name: string; descriptor: unknown; runtime: string };

export interface ConsolePlatformState {
    exitStatus?: number;
}

export type ConsolePlatformEvent = { kind: 'exit'; status: number };

export const consolePlatformReducer: BrowserPlatformReducer<
    ConsolePlatformState,
    ConsolePlatformEvent
> = {
    initial: () => ({}),
    terminal,
    begin: () => ({}),
    reduce: (state, event) =>
        event.kind === 'exit' ? { ...state, exitStatus: event.status } : state,
};

/** The canonical definition identity of each hosted operation, by qualified name. */
export function hostedDefinitions(operations: readonly { id: string }[]): Map<string, string> {
    const found = new Map<string, string>();
    for (const operation of operations) {
        const encoded = operation.id.split('/definition/')[1];
        const declaration = encoded && decodeDeclarationIdentity(decodeURIComponent(encoded));
        if (declaration) found.set(declaration.path.join('.'), operation.id);
    }
    return found;
}
