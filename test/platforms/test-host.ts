/**
 * A minimal in-repo test platform for the file and input/output operations that used to be
 * ambient globals. Core tests bind `Console.getInput`, `Console.waitKey` and the `File`
 * operations here instead of depending on an example platform. The operations are foreign
 * (adapter-bound), so the reference evaluator runs them through the generic
 * `ReferenceOptions.foreign` hook this module supplies.
 */
import { decodeDeclarationIdentity } from '../../src/frontend/identity.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { preparePlatformProject } from '../../src/platform.ts';
import {
    executeTypedProgram,
    foreignError,
    startTypedProgram,
    type Argument,
    type Data,
    type ForeignOperation,
    type ReferenceOptions,
} from '../../src/eval-typed.ts';
import type { HostReply, HostRequest } from '../../src/eval-tasks.ts';
import type { WordValue } from '../../src/typed-ir/typed-ir.ts';
import { goNativeTarget } from '../boundary/helpers.ts';
import { checkedEntry } from '../backend/checked-entry.ts';

const consoleModule = `type Console := {}
impl Console {
    effect Stdout
    effect Stdin

    type Error = [IoError({message: String, operation: String, resource: String})]

    hosted print :: (String) ={Error, !Stdout}> ()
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

const platformModule = 'platform "test:host"\nrequires {}\nexposes [Console, File]';

const platformConfig = {
    schemaVersion: 1,
    id: 'test:host',
    root: '.',
    modules: ['Console', 'File'],
    entries: ['__entry'],
    adapters: [
        {
            id: 'test:host/go',
            profile: 'go-native',
            abiVersion: 1,
            operations: {
                'Console.print': 'Print',
                'Console.getInput': 'GetInput',
                'Console.waitKey': 'WaitKey',
                'File.readBytes': 'ReadBytes',
                'File.writeFile': 'WriteFile',
                'File.writeBytes': 'WriteBytes',
            },
            exports: { __entry: 'Main' },
        },
    ],
};

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const ioError = (text: string, operation: string, resource: string) =>
    foreignError('IoError', { message: text, operation, resource });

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
const hooks = (files: TestFiles): Record<string, ForeignOperation> => ({
    'Console.print': function* (args, host) {
        try {
            host.stdout(`${String(args[0])}\n`);
            return null;
        } catch (error) {
            return ioError(message(error), 'print', 'stdout');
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
});

export type TestHostOptions = { mode?: 'pure' | 'dual' };

const source = (path: string, text: string) => ({ id: path, path, text });

/** A checked project for `app { pf: platform "../pf" }` with the test platform's `Console`. */
export function testHostProject(body: string, options: TestHostOptions = {}) {
    const mode = options.mode ?? 'pure';
    return preparePlatformProject({
        root: source(
            '/app/main.lm',
            [
                ...(mode === 'dual' ? ['// laminar: dual'] : []),
                'app { pf: platform "../pf" }',
                'import pf.Console',
                'import pf.File',
                'fn __entry() { () }',
                // Mirror the corpus entry boundary: uncaught checked errors become data, so a
                // fixture can perform a throwing operation without owning every error arm.
                checkedEntry(body),
            ].join('\n'),
        ),
        contract: source('/pf/platform.lm', platformModule),
        config: source('/pf/platform.json', JSON.stringify(platformConfig)),
        host: new MemoryModuleHost({
            '/pf/Console.lm': consoleModule,
            '/pf/File.lm': fileModule,
            '/pf/platform.lm': platformModule,
            '/pf/platform.json': JSON.stringify(platformConfig),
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
): ReadonlyMap<string, ForeignOperation> {
    const definitions = testHostDefinitions(project);
    return new Map(
        Object.entries(hooks(files)).map(([name, hook]) => [definitions.get(name)!, hook]),
    );
}

/** Run a test-host program on the reference evaluator with scripted line/key input. */
export function runTestHost(
    body: string,
    options: TestHostOptions & {
        stdin?: string;
        key?: string;
        files?: TestFiles;
        host?: Partial<ReferenceOptions>;
    } = {},
) {
    const project = testHostProject(body, options);
    const lines = (options.stdin ?? '').split('\n');
    const keys = options.key ?? options.stdin ?? '';
    const files = testFiles(options.files);
    let line = 0,
        byte = 0,
        output = '';
    const result = executeTypedProgram(project.program, {
        foreign: testHostForeign(project, files),
        stdout: (text) => {
            output += text;
        },
        stdin: () => lines[line++] ?? '',
        key: () => keys[byte++] ?? '',
        ...options.host,
    });
    return { project, result, output, files };
}

/** Start a test-host program without answering input, for suspension tests. */
export function startTestHost(
    body: string,
    options: TestHostOptions & {
        stdout?: (text: string) => void;
        host?: Partial<ReferenceOptions>;
    } = {},
) {
    const project = testHostProject(body, options);
    return startTypedProgram(project.program, {
        foreign: testHostForeign(project),
        ...(options.stdout && { stdout: options.stdout }),
        ...options.host,
    });
}
