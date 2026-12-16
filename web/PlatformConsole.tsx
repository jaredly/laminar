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
import { ConsoleOutput, ConsoleStatus, consoleKey } from './console-view.tsx';
import type { ReplDriverStatus } from './repl-driver.ts';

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
