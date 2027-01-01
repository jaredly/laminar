/** Keeping the editor's document and the page's copy of it the same. */
import { isolateHistory } from '@codemirror/commands';
import { Annotation, type Text, type TransactionSpec } from '@codemirror/state';

/** Marks a transaction that applies the page's text, which is not reported back to the page. */
export const external = Annotation.define<boolean>();

/** CodeMirror ends lines with `\n`, and offsets into the page's text must be offsets into it. */
export const normalizeLineEndings = (text: string) => text.replace(/\r\n?/g, '\n');

/** One change that turns `old` into `value`, leaving what they share at both ends. */
export function changedRange(old: string, value: string) {
    const shared = Math.min(old.length, value.length);
    let prefix = 0;
    while (prefix < shared && old[prefix] === value[prefix]) prefix++;
    let suffix = 0;
    while (suffix < shared - prefix && old.at(-1 - suffix) === value.at(-1 - suffix)) suffix++;
    return {
        from: prefix,
        to: old.length - suffix,
        insert: value.slice(prefix, value.length - suffix),
    };
}

/** The transaction that turns `doc` into `value`: one change, one undo step of its own. */
export function replaceDocument(doc: Text, value: string): TransactionSpec {
    return {
        changes: changedRange(doc.toString(), value),
        annotations: [external.of(true), isolateHistory.of('full')],
    };
}

/**
 * Tells a new value of the page's from an old report coming back. The page can render with text
 * the editor reported before its latest edit, which must not overwrite that edit.
 */
export class ValueSync {
    private seen: string;
    private unseen: string[] = [];

    constructor(value: string) {
        this.seen = value;
    }

    /** The editor reported this text to the page. */
    report(text: string): void {
        this.unseen.push(text);
    }

    /** The page rendered with `value`; what, if anything, the editor has to apply. */
    receive(doc: Text, value: string): TransactionSpec | undefined {
        const changed = value !== this.seen;
        this.seen = value;
        if (value === doc.toString()) {
            this.unseen = [];
            return;
        }
        const echo = this.unseen.indexOf(value);
        if (echo >= 0) {
            this.unseen.splice(0, echo + 1);
            return;
        }
        if (!changed) return;
        this.unseen = [];
        return replaceDocument(doc, value);
    }
}
