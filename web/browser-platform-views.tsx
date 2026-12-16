// Main-thread registration of the component half of browser platforms. The worker and driver
// import only the host and pure reducer modules, respectively.
import type { ComponentType } from 'react';
import { defaultPlatformId } from '../src/platform.ts';
import { DefaultConsoleView } from './console-view.tsx';
import { DemoIoConsoleView } from './PlatformConsole.tsx';
import { TextGameView } from './TextGame.tsx';
import {
    demoIoPlatformId,
    demoIoPlatformReducer,
    textGamePlatformId,
    textGamePlatformReducer,
    type DemoIoPlatformEvent,
    type DemoIoPlatformState,
    type TextGamePlatformEvent,
    type TextGamePlatformState,
} from './browser-platform-state.ts';
import type { ReplDriverStatus } from './repl-driver.ts';
import type { ReplSuspensionToken } from './repl-protocol.ts';
import {
    consolePlatformReducer,
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type ConsolePlatformEvent,
    type ConsolePlatformState,
} from '../src/browser-platform.ts';

export interface BrowserPlatformViewProps<State, Event> {
    state: State;
    status: ReplDriverStatus;
    output: string;
    operation?: number;
    suspension?: ReplSuspensionToken & BrowserPlatformSuspension;
    send(token: ReplSuspensionToken, value: unknown): void;
    start(args?: unknown): void;
    dispatch(event: Event): void;
    /** Terminal-only convenience: a key can be buffered between suspensions. */
    sendKey(key: string, operation?: number): void;
}

/**
 * A view can render before the host runs, during a suspension, or after completion. For example:
 * - image-draw: `start(config: Config)`; reduce `{ kind: 'pixels'; width; height; rgba: Uint8Array }`
 *   into canvas state. The idle view renders its Config form.
 * - tea-ui: reduce `{ kind: 'view'; tree: ViewTree }`; `send(token, message: TeaMessage)` answers
 *   a pending `{ kind: 'next-message'; payload: Subscription }` request.
 */
export interface BrowserPlatformView<
    State = unknown,
    Event = unknown,
> extends BrowserPlatformReducer<State, Event> {
    label: string;
    View: ComponentType<BrowserPlatformViewProps<State, Event>>;
}

const consoleView: BrowserPlatformView<ConsolePlatformState, ConsolePlatformEvent> = {
    ...consolePlatformReducer,
    label: 'Console',
    View: DefaultConsoleView,
};
const demoIoView: BrowserPlatformView<DemoIoPlatformState, DemoIoPlatformEvent> = {
    ...demoIoPlatformReducer,
    label: 'Demo I/O',
    View: DemoIoConsoleView,
};
const textGameView: BrowserPlatformView<TextGamePlatformState, TextGamePlatformEvent> = {
    ...textGamePlatformReducer,
    label: 'Text game',
    View: TextGameView,
};

const views = new Map<string, BrowserPlatformView<any, any>>([
    [defaultPlatformId, consoleView],
    [demoIoPlatformId, demoIoView],
    [textGamePlatformId, textGameView],
]);

export const browserPlatformView = (id: string) => views.get(id);
