// Main-thread registration of the component half of browser platforms. The worker and driver
// import only the host and pure reducer modules, respectively.
import type { ComponentType } from 'react';
import { defaultPlatformId } from '../src/platform/manifest.ts';
import { DefaultConsoleView } from './console-view.tsx';
import { generatedBrowserViews } from './browser-platform-views.generated.tsx';
import type { ReplDriverStatus } from './repl-driver.ts';
import type { ReplSuspensionToken } from './repl-protocol.ts';
import {
    consolePlatformReducer,
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type PlatformSchema,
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
    /**
     * The platform's `derives schema` descriptors and encoders for the active document, so a view
     * can build its input form and encode the value into the bytes `start` passes as arguments.
     */
    schemas?: readonly PlatformSchema[];
}

/**
 * A view can render before the host runs, during a suspension, or after completion. Shipped:
 * - image-draw (`examples/platforms/image-draw/host/browser/view.tsx`): the idle view renders its
 *   Config form and calls `start(bytes)` with the canonical encoding; the reducer folds
 *   `{ kind: 'pixels'; width; height; rgba: Uint8Array }` into canvas state.
 * Not yet written:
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

/** One generated registry entry (`web/browser-platform-views.generated.tsx`). */
export type BrowserPlatformViewEntry = BrowserPlatformView<any, any> & { id: string };

const consoleView: BrowserPlatformViewEntry = {
    ...consolePlatformReducer,
    id: defaultPlatformId,
    label: 'Console',
    View: DefaultConsoleView,
};
const views = new Map<string, BrowserPlatformViewEntry>([
    [consoleView.id, consoleView],
    ...generatedBrowserViews.map((view) => [view.id, view] as const),
]);

export const browserPlatformView = (id: string) => views.get(id);
