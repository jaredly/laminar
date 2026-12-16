// The pane for `local:portable-cli`: the shared console view with the console reducer (design
// decision 8). It may import the playground's shared console UI; the view contract itself is a
// type-only import, so the registries never load React.
import { consolePlatformReducer } from '../../../../../src/browser-platform.ts';
import { DefaultConsoleView } from '../../../../../web/console-view.tsx';
import type { BrowserPlatformView } from '../../../../../web/browser-platform-views.tsx';
import type {
    ConsolePlatformEvent,
    ConsolePlatformState,
} from '../../../../../src/browser-platform.ts';

/** What the main-thread view registry registers for this package's manifest id. */
export const browserView: BrowserPlatformView<ConsolePlatformState, ConsolePlatformEvent> = {
    ...consolePlatformReducer,
    label: 'Portable CLI',
    View: DefaultConsoleView,
};
