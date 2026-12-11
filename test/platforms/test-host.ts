/**
 * A minimal in-repo test platform for the operations that used to be ambient globals: `Console`
 * input/output, `File`, `Random`, the scheduler's `Task`/`Channel`/`Clock`, and `Network`. Core
 * tests bind them here instead of depending on an example platform. The console/file/random and
 * network operations are foreign (adapter-bound), so the reference evaluator runs them through
 * the generic `ReferenceOptions.foreign` hook this module supplies; the scheduler operations are
 * compiler runtime services, exactly as an explicit platform declares them.
 */
import {
    decodeDeclarationIdentity,
    declarationIdentity,
    definitionIdentity,
    unitIdentity,
} from '../../src/frontend/identity.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { preparePlatformProject } from '../../src/platform.ts';
import {
    bundledPlatformSelection,
    compatibilityEffectAliases,
    compatibilityPlatform,
    freezePlatformSelection,
    type ResolvedPlatformSelection,
} from '../../src/compatibility-platform.ts';
import {
    createServiceBinding,
    serviceScheme,
    type CompilerServiceBindings,
    type RuntimeServiceBinding,
} from '../../src/runtime-services.ts';
import { importScheme } from '../../src/typed-ir/lower-typed.ts';
import {
    executeTypedProgram,
    foreignError,
    startTypedProgram,
    type Argument,
    type Data,
    type ForeignOperation,
    type Raised,
    type ReferenceOptions,
} from '../../src/eval-typed.ts';
import type { HostReply, HostRequest } from '../../src/eval-tasks.ts';
import type { WordValue } from '../../src/typed-ir/typed-ir.ts';
import { construct } from '../../src/runtime-values.ts';
import { goNativeTarget } from '../boundary/helpers.ts';
import { checkedEntry } from '../backend/checked-entry.ts';

const consoleModule = `type Console := {}
impl Console {
    effect Stdout
    effect Stdin

    type Error = [IoError({message: String, operation: String, resource: String})]

    hosted print :: (String) ={Error, !Stdout}> ()
    hosted write :: (String) ={Error, !Stdout}> ()
    hosted getInput :: (String) ={Error, ![Stdin, Stdout]}> String
    hosted waitKey :: (Int) ={Error, ![Stdin, Stdout]}> String
}`;

const fileModule = `import Console

type File := {}
impl File {
    effect Read
    effect Write

    type Error = [InvalidByte({index: Int, value: Int})]

    hosted readBytes :: (String) ={Console.Error, !Read}> Vector(U8)
    hosted writeFile :: (String, Vector(Int)) ={Console.Error, Error, !Write}> ()
    hosted writeBytes :: (String, Vector(U8)) ={Console.Error, !Write}> ()
}`;

const randomModule = `type Random := {}
impl Random {
    effect Draw

    type Error = [InvalidRandomBound(Int)]

    hosted below :: (Int) ={Error, !Draw}> Int
}`;

/**
 * Scheduler services (`Task`, `Channel`, `Clock`) mirror `async-cli` in pure mode and
 * `demo-net` in dual mode: `serviceScheme` checks the hosted signature's ownership against the
 * selected mode. The reference evaluator runs them as the compiler's native task operations.
 */
const taskModule = (mut: boolean) => `type Task := {}
impl Task {
    effect Spawn

    hosted spawn :: (${mut ? 'mut ' : ''}() ={!e}> ${mut ? 'mut ' : ''}()) ={![Spawn, ...e]}> ${mut ? 'mut ' : ''}()
}`;

const channelModule = (mut: boolean) => `type Channel := {}
impl Channel {
    effect Channel

    hosted new :: () ={!Channel}> ${mut ? 'mut ' : ''}Chan(a)
    hosted send :: (Chan(a), ${mut ? 'mut ' : ''}a) ={!Channel}> ${mut ? 'mut ' : ''}()
    hosted recv :: (Chan(a)) ={!Channel}> ${mut ? 'mut ' : ''}a
}`;

const clockModule = (mut: boolean) => `type Clock := {}
impl Clock {
    effect Sleep

    hosted sleep :: (Int) ={!Sleep}> ${mut ? 'mut ' : ''}()
}`;

/**
 * Network is a foreign module: its five operations are implemented by the selected adapter,
 * not by the compiler's runtime services. The test host supplies deterministic in-memory
 * sockets through `ReferenceOptions.foreign`.
 */
const networkModule = (mut: boolean) => `import Console

type Network := {}
impl Network {
    effect Network

    type Error = [InvalidPort(Int), InvalidHandle({handle: Int, operation: String})]

    hosted listen :: (Int) ={Console.Error, [InvalidPort(Int)], !Network}> ${mut ? 'mut ' : ''}Int
    hosted accept :: (Int) ={Console.Error, [InvalidHandle({handle: Int, operation: String})], !Network}> ${mut ? 'mut ' : ''}Int
    hosted recv :: (Int) ={Console.Error, [InvalidHandle({handle: Int, operation: String})], !Network}> ${mut ? 'mut ' : ''}String
    hosted send :: (Int, String) ={Console.Error, [InvalidHandle({handle: Int, operation: String})], !Network}> ${mut ? 'mut ' : ''}()
    hosted closeHandle :: (Int) ={Console.Error, [InvalidHandle({handle: Int, operation: String})], !Network}> ${mut ? 'mut ' : ''}()
}`;

const platformModule =
    'platform "test:host"\nrequires {}\nexposes [Console, File, Random, Task, Channel, Clock, Network]';

const networkSymbols = {
    'Network.listen': 'Listen',
    'Network.accept': 'Accept',
    'Network.recv': 'Recv',
    'Network.send': 'Send',
    'Network.closeHandle': 'CloseHandle',
};

const platformConfig = (mut: boolean) => ({
    schemaVersion: 1,
    id: 'test:host',
    root: '.',
    modules: ['Console', 'File', 'Random', 'Task', 'Channel', 'Clock', 'Network'],
    entries: ['__entry'],
    adapters: [
        {
            id: 'test:host/go',
            profile: 'go-native',
            abiVersion: 1,
            operations: {
                'Console.print': 'Print',
                'Console.write': 'Write',
                'Console.getInput': 'GetInput',
                'Console.waitKey': 'WaitKey',
                'File.readBytes': 'ReadBytes',
                'File.writeFile': 'WriteFile',
                'File.writeBytes': 'WriteBytes',
                'Random.below': 'Below',
                ...networkSymbols,
            },
            exports: { __entry: 'Main' },
            runtimeServices: {
                schemaVersion: 1,
                operations: {
                    'Task.spawn': { service: 'task.spawn', version: 1, effects: ['Task.Spawn'] },
                    'Channel.new': {
                        service: 'channel.new',
                        version: 1,
                        effects: ['Channel.Channel'],
                    },
                    'Channel.send': {
                        service: 'channel.send',
                        version: 1,
                        effects: ['Channel.Channel'],
                    },
                    'Channel.recv': {
                        service: 'channel.receive',
                        version: 1,
                        effects: ['Channel.Channel'],
                    },
                    'Clock.sleep': { service: 'clock.sleep', version: 1, effects: ['Clock.Sleep'] },
                },
                slots: {
                    spawn: 'Task.spawn',
                    chanNew: 'Channel.new',
                    chanSend: 'Channel.send',
                    chanRecv: 'Channel.recv',
                    sleep: 'Clock.sleep',
                },
            },
        },
    ],
});

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const ioError = (text: string, operation: string, resource: string) =>
    foreignError('IoError', { message: text, operation, resource });

/**
 * Deterministic in-memory sockets for the test platform's foreign `Network`. A listener binds
 * a port (0 picks an ephemeral loopback port); `accept` hands out a connection whose inbox is
 * filled from `acceptInbox`, and `send` appends to `sent`. Tests may inspect the bound ports
 * and the bytes each connection received.
 */
export type TestNetwork = {
    nextHandle: number;
    listeners: Map<number, { port: number }>;
    connections: Map<number, { inbox: string[]; sent: string; closed: boolean }>;
    /** Text each newly accepted connection may read, then `recv` returns "". */
    acceptInbox: string[];
};

export function testNetwork(seed: Partial<TestNetwork> = {}): TestNetwork {
    return {
        nextHandle: 1,
        listeners: new Map(),
        connections: new Map(),
        acceptInbox: [],
        ...seed,
    };
}

const invalidHandle = (handle: bigint, operation: string) =>
    foreignError('InvalidHandle', { handle, operation });

/** Files the test platform's host operates on. Paths are exact keys, never inherited names. */
export type TestFiles = Record<string, Uint8Array>;

/** A fresh, prototype-free file store; inputs are copied so a fixture's map is never mutated. */
export function testFiles(files: TestFiles = {}): TestFiles {
    const store: TestFiles = Object.create(null);
    for (const [path, bytes] of Object.entries(files)) store[path] = Uint8Array.from(bytes);
    return store;
}

/** A lens argument is its focus; every other argument is already the value. */
const data = (argument: Argument): Data =>
    argument && typeof argument === 'object' && (argument as { kind?: string }).kind === 'lens'
        ? (argument as { peek(): Data }).peek()
        : (argument as Data);

const items = (value: Data): Data[] => {
    if (!value || typeof value !== 'object' || (value as { kind?: string }).kind !== 'vector')
        throw Error('test host expected a vector');
    return (value as { items: Data[] }).items;
};

/** One hook per foreign operation, keyed by qualified name. Arguments are runtime values. */
const hooks = (
    files: TestFiles,
    seed: number | undefined,
    network: TestNetwork,
): Record<string, ForeignOperation> => {
    // `Random.below` shares one xorshift32 state across every draw in a run, exactly as the
    // backend runtimes and the reference evaluator's random native do.
    let state = 0;
    return {
        'Console.print': function* (args, host) {
            try {
                host.stdout(`${String(args[0])}\n`);
                return null;
            } catch (error) {
                return ioError(message(error), 'print', 'stdout');
            }
        },
        'Console.write': function* (args, host) {
            try {
                host.stdout(String(args[0]));
                return null;
            } catch (error) {
                return ioError(message(error), 'write', 'stdout');
            }
        },
        'Console.getInput': function* (args, host) {
            try {
                host.stdout(String(args[0]));
            } catch (error) {
                return ioError(message(error), 'getInput', 'stdout');
            }
            const reply: HostReply = yield { op: 'input' };
            return typeof reply === 'string' ? reply : ioError(reply.message, 'getInput', 'stdin');
        },
        'Console.waitKey': function* (args) {
            const request: HostRequest = { op: 'key', milliseconds: Number(args[0] as bigint) };
            const reply: HostReply = yield request;
            return typeof reply === 'string' ? reply : ioError(reply.message, 'waitKey', 'stdin');
        },
        'File.readBytes': function* (args) {
            const path = String(args[0]);
            if (!Object.hasOwn(files, path))
                return ioError(`No such file: ${path}`, 'readBytes', path);
            return {
                kind: 'vector',
                items: Array.from(
                    files[path]!,
                    (byte): WordValue => ({ kind: 'word', type: 'U8', value: BigInt(byte) }),
                ),
            };
        },
        'File.writeFile': function* (args) {
            const path = String(args[0]);
            const values = items(data(args[1]!));
            const bad = values.findIndex(
                (value) => typeof value !== 'bigint' || value < 0n || value >= 256n,
            );
            if (bad >= 0)
                return foreignError('InvalidByte', {
                    index: BigInt(bad),
                    value: values[bad]!,
                });
            files[path] = Uint8Array.from(values.map((value) => Number(value)));
            return null;
        },
        'File.writeBytes': function* (args) {
            const path = String(args[0]);
            files[path] = Uint8Array.from(
                items(data(args[1]!)).map((value) => Number((value as WordValue).value)),
            );
            return null;
        },
        'Random.below': function* (args) {
            const bound = args[0] as bigint;
            if (typeof bound !== 'bigint' || bound < 1n || bound >= 2n ** 32n)
                return {
                    kind: 'raised',
                    error: construct('InvalidRandomBound', [bound]),
                } satisfies Raised;
            if (state === 0) state = (seed ?? Date.now()) >>> 0 || 2463534242;
            state = (state ^ (state << 13)) >>> 0;
            state = (state ^ (state >>> 17)) >>> 0;
            state = (state ^ (state << 5)) >>> 0;
            return BigInt(state % Number(bound));
        },
        'Network.listen': function* (args) {
            const bound = Number(args[0]);
            if (!Number.isInteger(bound) || bound < 0 || bound > 65535)
                return {
                    kind: 'raised',
                    error: construct('InvalidPort', [BigInt(bound)]),
                } satisfies Raised;
            const handle = network.nextHandle++;
            // Port 0 asks the host for an ephemeral port; a stable one keeps tests deterministic.
            network.listeners.set(handle, { port: bound === 0 ? 30000 + handle : bound });
            return BigInt(handle);
        },
        'Network.accept': function* (args) {
            const listener = Number(args[0]);
            if (!network.listeners.has(listener)) return invalidHandle(BigInt(listener), 'accept');
            const handle = network.nextHandle++;
            network.connections.set(handle, {
                inbox: network.acceptInbox.splice(0),
                sent: '',
                closed: false,
            });
            return BigInt(handle);
        },
        'Network.recv': function* (args) {
            const handle = Number(args[0]);
            const connection = network.connections.get(handle);
            if (!connection || connection.closed)
                return invalidHandle(BigInt(handle), 'recv');
            return connection.inbox.shift() ?? '';
        },
        'Network.send': function* (args) {
            const handle = Number(args[0]);
            const connection = network.connections.get(handle);
            if (!connection || connection.closed)
                return invalidHandle(BigInt(handle), 'send');
            connection.sent += String(args[1]);
            return null;
        },
        'Network.closeHandle': function* (args) {
            // Closing twice or an unknown handle is harmless, as the compiler runtime's was.
            const handle = Number(args[0]);
            network.listeners.delete(handle);
            network.connections.delete(handle);
            return null;
        },
    };
};

export type TestHostOptions = { mode?: 'pure' | 'dual'; seed?: number };

const source = (path: string, text: string) => ({ id: path, path, text });

/** A checked project for `app { pf: platform "../pf" }` with the test platform's modules. */
export function testHostProject(body: string, options: TestHostOptions = {}) {
    const mode = options.mode ?? 'pure';
    const mut = mode === 'dual';
    const config = JSON.stringify(platformConfig(mut));
    return preparePlatformProject({
        root: source(
            '/app/main.lm',
            [
                ...(mode === 'dual' ? ['// laminar: dual'] : []),
                'app { pf: platform "../pf" }',
                'import pf.Console',
                'import pf.File',
                'import pf.Random',
                'import pf.Task',
                'import pf.Channel',
                'import pf.Clock',
                'import pf.Network',
                'fn __entry() { () }',
                // Mirror the corpus entry boundary: uncaught checked errors become data, so a
                // fixture can perform a throwing operation without owning every error arm.
                checkedEntry(body),
            ].join('\n'),
        ),
        contract: source('/pf/platform.lm', platformModule),
        config: source('/pf/platform.json', config),
        host: new MemoryModuleHost({
            '/pf/Console.lm': consoleModule,
            '/pf/File.lm': fileModule,
            '/pf/Random.lm': randomModule,
            '/pf/Task.lm': taskModule(mut),
            '/pf/Channel.lm': channelModule(mut),
            '/pf/Clock.lm': clockModule(mut),
            '/pf/Network.lm': networkModule(mut),
            '/pf/platform.lm': platformModule,
            '/pf/platform.json': config,
        }),
        target: goNativeTarget,
        mode,
        typeErrors: 'strict',
    });
}

/** The canonical definition identity of each hosted `Console` operation. */
export function testHostDefinitions(project: ReturnType<typeof testHostProject>) {
    const found = new Map<string, string>();
    for (const operation of project.operations) {
        const encoded = operation.id.split('/definition/')[1];
        const declaration = encoded && decodeDeclarationIdentity(decodeURIComponent(encoded));
        if (declaration) found.set(declaration.path.join('.'), operation.id);
    }
    return found;
}

/** The reference-evaluator hooks for a checked test-host project, by definition identity. */
export function testHostForeign(
    project: ReturnType<typeof testHostProject>,
    files: TestFiles = testFiles(),
    seed?: number,
    network: TestNetwork = testNetwork(),
): ReadonlyMap<string, ForeignOperation> {
    const definitions = testHostDefinitions(project);
    return new Map(
        Object.entries(hooks(files, seed, network)).map(([name, hook]) => [
            definitions.get(name)!,
            hook,
        ]),
    );
}

/** Run a test-host program on the reference evaluator with scripted line/key input. */
export function runTestHost(
    body: string,
    options: TestHostOptions & {
        stdin?: string;
        key?: string;
        files?: TestFiles;
        network?: TestNetwork;
        host?: Partial<ReferenceOptions>;
    } = {},
) {
    const project = testHostProject(body, options);
    const lines = (options.stdin ?? '').split('\n');
    const keys = options.key ?? options.stdin ?? '';
    const files = testFiles(options.files);
    const network = options.network ?? testNetwork();
    let line = 0,
        byte = 0,
        output = '';
    const result = executeTypedProgram(project.program, {
        foreign: testHostForeign(project, files, options.seed, network),
        stdout: (text) => {
            output += text;
        },
        stdin: () => lines[line++] ?? '',
        key: () => keys[byte++] ?? '',
        ...options.host,
    });
    return { project, result, output, files, network };
}

/** Start a test-host program without answering input, for suspension tests. */
export function startTestHost(
    body: string,
    options: TestHostOptions & {
        stdout?: (text: string) => void;
        network?: TestNetwork;
        host?: Partial<ReferenceOptions>;
    } = {},
) {
    const project = testHostProject(body, options);
    return startTypedProgram(project.program, {
        foreign: testHostForeign(project, testFiles(), options.seed, options.network),
        ...(options.stdout && { stdout: options.stdout }),
        ...options.host,
    });
}

/**
 * The test platform's source-compatible scheduler names. Low-level compiler tests use bare
 * `spawn`, `sleep` and `chan*` fixtures; production source only binds them through an explicit
 * platform's `runtimeServices.slots`. The names here are compatibility identities (so the
 * written effect spellings and printed types stay stable) but they are supplied by this
 * test-only selection, not by the bundled platform, which no longer knows these operations.
 */
const legacyTaskOperations = [
    { slot: 'spawn', owner: 'Task', name: 'spawn', service: 'task.spawn', effect: 'Spawn' },
    {
        slot: 'chanNew',
        owner: 'Channel',
        name: 'chanNew',
        service: 'channel.new',
        effect: 'Channel',
    },
    {
        slot: 'chanSend',
        owner: 'Channel',
        name: 'chanSend',
        service: 'channel.send',
        effect: 'Channel',
    },
    {
        slot: 'chanRecv',
        owner: 'Channel',
        name: 'chanRecv',
        service: 'channel.receive',
        effect: 'Channel',
    },
    { slot: 'sleep', owner: 'Clock', name: 'sleep', service: 'clock.sleep', effect: 'Sleep' },
] as const;

/** Whether a fixture calls one of the removed ambient scheduler names as a bare function. */
export function needsLegacyTaskBindings(source: string): boolean {
    return /(?<![A-Za-z0-9_.])(?:spawn|sleep|chanNew|chanSend|chanRecv)\b/.test(source);
}

const legacyTaskSelections = new Map<boolean, ResolvedPlatformSelection>();

/**
 * A compatibility-shaped selection for tests: the surviving bundled operations plus the
 * compiler's scheduler services under their former bare spellings. It is never a production
 * selection and disappears with the compatibility platform in Stage 5.
 */
export function legacyTaskSelection(linearTypes = false): ResolvedPlatformSelection {
    const cached = legacyTaskSelections.get(linearTypes);
    if (cached) return cached;
    const base = bundledPlatformSelection(linearTypes);
    const bindings: CompilerServiceBindings = new Map(base.bindings);
    const authorityBindings: RuntimeServiceBinding[] = [...base.authority.bindings];
    const operations = [...base.authority.operations];
    const slots = { ...base.authority.slots };
    const sourceId = `package/${encodeURIComponent(compatibilityPlatform.id)}`;
    for (const operation of legacyTaskOperations) {
        const module = `${sourceId}/${operation.owner}.lm`;
        const definition = definitionIdentity(
            unitIdentity(module),
            declarationIdentity(module, [operation.owner, operation.name]),
        );
        const effects = [compatibilityEffectAliases.get(operation.effect)!];
        const scheme = serviceScheme(operation.service, effects, linearTypes);
        bindings.set(operation.slot, { scheme, definition, service: operation.service });
        authorityBindings.push(
            createServiceBinding(importScheme(definition, scheme), compatibilityPlatform.id, {
                service: operation.service,
                effects,
                version: 1,
            }),
        );
        operations.push({ id: definition, implementation: 'service' });
        slots[operation.slot] = definition;
    }
    const selected = freezePlatformSelection({
        kind: 'compatibility',
        ownerId: compatibilityPlatform.id,
        authority: {
            schemaVersion: 1,
            ownerId: compatibilityPlatform.id,
            compatibility: true,
            bindings: authorityBindings,
            operations,
            slots,
        },
        bindings,
    });
    legacyTaskSelections.set(linearTypes, selected);
    return selected;
}
