/**
 * A minimal in-repo test platform for the input/output operations that used to be ambient
 * globals. Core tests bind `Console.getInput` and `Console.waitKey` here instead of depending on
 * an example platform. The operations are foreign (adapter-bound), so the reference evaluator
 * runs them through the generic `ReferenceOptions.foreign` hook this module supplies.
 */
import { decodeDeclarationIdentity } from '../../src/frontend/identity.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { preparePlatformProject } from '../../src/platform.ts';
import {
    executeTypedProgram,
    foreignError,
    startTypedProgram,
    type ForeignOperation,
    type ReferenceOptions,
} from '../../src/eval-typed.ts';
import type { HostReply, HostRequest } from '../../src/eval-tasks.ts';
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

const platformModule = 'platform "test:host"\nrequires {}\nexposes [Console]';

const platformConfig = {
    schemaVersion: 1,
    id: 'test:host',
    root: '.',
    modules: ['Console'],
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
            },
            exports: { __entry: 'Main' },
        },
    ],
};

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const ioError = (text: string, operation: string, resource: string) =>
    foreignError('IoError', { message: text, operation, resource });

/** One hook per foreign Console operation. Arguments are the evaluator's own runtime values. */
const hooks: Record<string, ForeignOperation> = {
    print: function* (args, host) {
        try {
            host.stdout(`${String(args[0])}\n`);
            return null;
        } catch (error) {
            return ioError(message(error), 'print', 'stdout');
        }
    },
    getInput: function* (args, host) {
        try {
            host.stdout(String(args[0]));
        } catch (error) {
            return ioError(message(error), 'getInput', 'stdout');
        }
        const reply: HostReply = yield { op: 'input' };
        return typeof reply === 'string' ? reply : ioError(reply.message, 'getInput', 'stdin');
    },
    waitKey: function* (args) {
        const request: HostRequest = { op: 'key', milliseconds: Number(args[0] as bigint) };
        const reply: HostReply = yield request;
        return typeof reply === 'string' ? reply : ioError(reply.message, 'waitKey', 'stdin');
    },
};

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
): ReadonlyMap<string, ForeignOperation> {
    const definitions = testHostDefinitions(project);
    return new Map(
        Object.entries(hooks).map(([name, hook]) => [definitions.get(`Console.${name}`)!, hook]),
    );
}

/** Run a test-host program on the reference evaluator with scripted line/key input. */
export function runTestHost(
    body: string,
    options: TestHostOptions & {
        stdin?: string;
        key?: string;
        host?: Partial<ReferenceOptions>;
    } = {},
) {
    const project = testHostProject(body, options);
    const lines = (options.stdin ?? '').split('\n');
    const keys = options.key ?? options.stdin ?? '';
    let line = 0,
        byte = 0,
        output = '';
    const result = executeTypedProgram(project.program, {
        foreign: testHostForeign(project),
        stdout: (text) => {
            output += text;
        },
        stdin: () => lines[line++] ?? '',
        key: () => keys[byte++] ?? '',
        ...options.host,
    });
    return { project, result, output };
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
