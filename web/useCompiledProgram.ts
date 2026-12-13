import React from 'react';

import { CompileError } from '../src/frontend.ts';
import { runtimeError } from './runtime-error.ts';
import { checkPlaygroundSource, platformOnlyMessage, playgroundResult } from './platform.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { demoIoHostOperations, type MemoryFiles } from './demo-io-host.ts';
import { resultProtocol, type HostRequest, type HostReply } from '../src/backends/ts/runtime.ts';

/** The page is frozen while the program computes, so this bounds each stretch between pauses. */
const maxStepsBetweenPauses = 5_000_000;
const clearScreen = '\x1b[H\x1b[2J';

export type CompiledStatus = 'idle' | 'running' | 'input' | 'key';

type Run = {
    platform: boolean;
    execution: Generator<HostRequest, unknown, HostReply>;
    screen: string;
    steps: number;
    keys: string[];
    onKey?: (key: string) => void;
    timer?: ReturnType<typeof setTimeout>;
};

/**
 * Runs the compiled module rather than the reference evaluator. The TypeScript backend's
 * `startProgram` yields the same host requests, so input and keys behave the same way.
 */
export function useCompiledProgram(files: MemoryFiles) {
    const [output, setOutput] = React.useState('');
    const [result, setResult] = React.useState('');
    /** What was deferred to traps in the program being run. */
    const [typeErrors, setTypeErrors] = React.useState('');
    const [status, setStatus] = React.useState<CompiledStatus>('idle');
    const current = React.useRef<Run | null>(null);

    const drop = () => {
        clearTimeout(current.current?.timer);
        current.current = null;
    };
    React.useEffect(() => drop, []);

    const finish = (outcome: string) => {
        drop();
        setResult(outcome);
        setStatus('idle');
    };

    const write = (run: Run, text: string) => {
        run.screen += text;
        const cleared = run.screen.lastIndexOf(clearScreen);
        if (cleared >= 0) run.screen = run.screen.slice(cleared + clearScreen.length);
    };

    /**
     * Run to the next pause or the end, answering the last request. As in `useProgram`, the
     * playground supplies the platform host's stdout and answers `input` (one line for
     * `Console.getInput`) and `key` (`Console.waitKey`) requests from the console UI, because a
     * browser cannot block in the synchronous form `demo-io`'s ts-node adapter uses.
     */
    const advance = (run: Run, answer = '') => {
        run.steps = 0;
        let step;
        try {
            step = run.execution.next(answer);
        } catch (error) {
            setOutput(run.screen);
            finish(runtimeError(error));
            return;
        }
        setOutput(run.screen);
        if (step.done) {
            finish(
                playgroundResult(run.platform, step.value, (value) =>
                    JSON.stringify(resultProtocol(value)),
                ),
            );
            return;
        }
        const request = step.value;
        setStatus(request.op);
        if (request.op === 'input') return;
        const resume = (key: string) => {
            clearTimeout(run.timer);
            run.onKey = undefined;
            run.timer = setTimeout(() => advance(run, key));
        };
        const buffered = run.keys.shift();
        if (buffered !== undefined) resume(buffered);
        else {
            run.onKey = resume;
            run.timer = setTimeout(
                () => {
                    run.onKey = undefined;
                    advance(run, '');
                },
                Math.max(0, request.milliseconds),
            );
        }
    };

    const start = (source: string) => {
        drop();
        setOutput('');
        setResult('');
        setTypeErrors('');
        const options = {
            typeErrors: 'defer' as const,
            onTypeErrors: (errors: CompileError) => setTypeErrors(errors.render()),
        };
        try {
            const checked = checkPlaygroundSource(source, options);
            const { hosted } = checked;
            const compiled = compileTsJavaScript(
                checked.program,
                { suspending: true, ...(hosted && { hostOperations: hosted.hostOperations }) },
                // Compiled code calls hosted operations synchronously, so the platform's files
                // and console are served directly rather than through suspension requests.
                hosted
                    ? demoIoHostOperations((text) => write(run, text), files, {
                          prompt: (message) => window.prompt(message),
                      })
                    : {},
            );
            const run: Run = {
                platform: checked.platform,
                screen: '',
                steps: 0,
                keys: [],
                execution: compiled.program.startProgram({
                    // The host's stdout; input and key requests are answered by `advance`.
                    stdout: (text: string) => write(run, text),
                }) as Generator<HostRequest, unknown, HostReply>,
            };
            current.current = run;
            setStatus('running');
            run.timer = setTimeout(() => advance(run));
        } catch (error) {
            if (error instanceof CompileError && error.code === 'import-loader-required') {
                finish(platformOnlyMessage(source) ?? error.render());
                return;
            }
            finish(error instanceof CompileError ? error.render() : (error as Error).message);
        }
    };

    const stop = () => finish('Stopped');
    const reset = () => {
        drop();
        setOutput('');
        setResult('');
        setTypeErrors('');
        setStatus('idle');
    };

    const sendLine = (line: string) => {
        const run = current.current;
        if (!run || status !== 'input') return;
        write(run, `${line}\n`);
        setStatus('running');
        advance(run, line);
    };

    const sendKey = (key: string) => {
        const run = current.current;
        if (!run) return;
        if (run.onKey) run.onKey(key);
        else run.keys.push(key);
    };

    return { output, result, typeErrors, status, start, stop, reset, sendLine, sendKey };
}
