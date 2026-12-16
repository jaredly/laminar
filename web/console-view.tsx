// The shared console pane every console-shaped platform renders: status line, output screen and
// the arrow-key mapping for terminal input. React-free host code lives in src/browser-platform.ts.
import React from 'react';
import type { ConsolePlatformEvent, ConsolePlatformState } from '../src/browser-platform.ts';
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

export function ConsoleOutput({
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

/** Arrow keys steer terminal games; other terminal input is printable ASCII or Enter. */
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
