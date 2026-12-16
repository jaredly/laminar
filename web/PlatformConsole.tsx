import React from 'react';
import { FilesPanel } from './FilesPanel.tsx';
import {
    getDemoIoPrompt,
    type ConsolePlatformEvent,
    type ConsolePlatformState,
    type DemoIoPlatformEvent,
    type DemoIoPlatformState,
} from './browser-platform-state.ts';
import type { BrowserPlatformViewProps } from './browser-platform-views.tsx';
import type { ReplDriverStatus } from './repl-driver.ts';

const statusLabels = {
    key: 'Waiting for keys',
    input: 'Waiting for input',
    suspended: 'Waiting for the platform',
    running: 'Running',
    preparing: 'Preparing reload',
    idle: 'Idle',
} satisfies Record<ReplDriverStatus, string>;

export function ConsoleStatus({
    status,
    exitStatus,
    label: override,
    children,
}: {
    status: ReplDriverStatus;
    exitStatus?: number;
    /** A platform's own word for a status, such as "Playing" for a running game. */
    label?: string;
    children?: React.ReactNode;
}) {
    const label =
        status === 'idle' && exitStatus !== undefined
            ? exitStatus === 0
                ? 'Exited'
                : `Exited with status ${exitStatus}`
            : (override ?? statusLabels[status]);
    return (
        <div className="platform-console-status">
            <span role="status">{label}</span>
            {children}
        </div>
    );
}

function ConsoleOutput({
    ref,
    output,
    input,
    onKeyDown,
}: {
    ref?: React.Ref<HTMLPreElement>;
    output: string;
    input?: boolean;
    onKeyDown?: React.KeyboardEventHandler<HTMLPreElement>;
}) {
    const screen = React.useRef<HTMLPreElement>(null);
    const following = React.useRef(true);
    React.useImperativeHandle(ref, () => screen.current!, []);
    React.useLayoutEffect(() => {
        const element = screen.current;
        if (element && following.current) element.scrollTop = element.scrollHeight;
    }, [output]);
    React.useEffect(() => {
        const element = screen.current;
        if (!element) return;
        const observer = new ResizeObserver(() => {
            if (following.current) element.scrollTop = element.scrollHeight;
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return (
        <pre
            className="console-output"
            ref={screen}
            aria-label="Program console"
            data-platform-focus={input ? undefined : ''}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onScroll={(event) => {
                const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
                if (clientHeight) following.current = scrollHeight - scrollTop - clientHeight < 2;
            }}
        >
            {output}
        </pre>
    );
}

export function DefaultConsoleView({
    state,
    status,
    output,
}: BrowserPlatformViewProps<ConsolePlatformState, ConsolePlatformEvent>) {
    return (
        <div className="platform-console">
            <ConsoleStatus status={status} exitStatus={state.exitStatus} />
            <ConsoleOutput output={output} />
        </div>
    );
}

function ConsoleLine({
    ref,
    prompt,
    onReply,
}: {
    ref: React.Ref<HTMLInputElement>;
    prompt: string;
    onReply: (line: string) => void;
}) {
    const [line, setLine] = React.useState('');
    return (
        <form
            className="console-input"
            onSubmit={(event) => {
                event.preventDefault();
                onReply(line);
            }}
        >
            <label>
                <span>{prompt || 'Program input'}</span>
                <input
                    ref={ref}
                    data-platform-focus
                    autoComplete="off"
                    spellCheck={false}
                    value={line}
                    onChange={(event) => setLine(event.target.value)}
                />
            </label>
            <button type="submit">Send</button>
        </form>
    );
}

/** Arrow keys steer demo-io games; other terminal input is printable ASCII or Enter. */
export function consoleKey(key: string): string | undefined {
    switch (key) {
        case 'ArrowUp':
            return 'w';
        case 'ArrowLeft':
            return 'a';
        case 'ArrowDown':
            return 's';
        case 'ArrowRight':
            return 'd';
        case 'Enter':
            return '\n';
        default:
            return key.length === 1 && key >= ' ' && key <= '~' ? key : undefined;
    }
}

export function DemoIoConsoleView({
    state,
    status,
    output,
    operation,
    suspension,
    send,
    sendKey,
    dispatch,
}: BrowserPlatformViewProps<DemoIoPlatformState, DemoIoPlatformEvent>) {
    const screen = React.useRef<HTMLPreElement>(null);
    const input = React.useRef<HTMLInputElement>(null);
    const pendingLine = suspension?.kind === 'input' ? suspension : undefined;
    const prompt = getDemoIoPrompt(pendingLine) ?? '';
    // Hosts already stream the prompt. Put it in the inline label until the line has been echoed.
    const screenText = prompt && output.endsWith(prompt) ? output.slice(0, -prompt.length) : output;
    const keyWait = status === 'key';
    const lastKeyOperation = React.useRef<number>(undefined);
    React.useLayoutEffect(() => {
        if (keyWait) lastKeyOperation.current = operation;
    }, [keyWait, operation]);
    const keyInput =
        operation !== undefined &&
        (keyWait || (status === 'running' && lastKeyOperation.current === operation));

    return (
        <div className="platform-console">
            <ConsoleStatus status={keyInput ? 'key' : status} exitStatus={state.exitStatus}>
                {(keyInput || pendingLine) && (
                    <button
                        type="button"
                        onClick={() => (pendingLine ? input.current : screen.current)?.focus()}
                    >
                        Focus console
                    </button>
                )}
            </ConsoleStatus>
            <ConsoleOutput
                ref={screen}
                output={screenText}
                input={pendingLine !== undefined}
                onKeyDown={(event) => {
                    if (
                        !keyInput ||
                        event.altKey ||
                        event.ctrlKey ||
                        event.metaKey ||
                        event.nativeEvent.isComposing
                    )
                        return;
                    const key = consoleKey(event.key);
                    if (key === undefined) return;
                    event.preventDefault();
                    event.stopPropagation();
                    sendKey(key, operation);
                }}
            />
            {pendingLine && (
                <ConsoleLine
                    key={`${pendingLine.operation}:${pendingLine.request}`}
                    ref={input}
                    prompt={prompt}
                    onReply={(line) => send(pendingLine, line)}
                />
            )}
            <FilesPanel
                files={state.files}
                onDelete={(path) => dispatch({ kind: 'file', path })}
                onClear={() => dispatch({ kind: 'clear-files' })}
            />
        </div>
    );
}
