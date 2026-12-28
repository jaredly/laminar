import { formatSource } from '../../web/format-source.ts';

/** Format a complete source document, or return null when the formatter refuses or throws. */
export function formatDocument(text: string): string | null {
    try {
        return formatSource(text);
    } catch {
        return null;
    }
}
