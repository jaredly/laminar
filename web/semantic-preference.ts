/** Whether the editor shows what the checker knows about names. On by default; kept in localStorage. */

const STORAGE_KEY = 'laminar-playground-semantic-colors';

export function readSemanticColors(): boolean {
    try {
        return window.localStorage.getItem(STORAGE_KEY) !== 'off';
    } catch {
        // Unavailable storage reads as the default.
        return true;
    }
}

export function writeSemanticColors(on: boolean): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
    } catch {
        // Quota or privacy mode: the choice lasts only for this page.
    }
}
