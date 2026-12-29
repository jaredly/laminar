/**
 * The editor's undo stack. It holds text and caret only, so repainting the highlighting adds no
 * undo step and cannot discard the redo steps, as a stack of the editor's HTML would.
 */
export type EditState = { source: string; start: number; end: number };

const LIMIT = 300;

export class EditHistory {
    #states: EditState[] = [];
    #at = -1;

    /** Add a state, discarding what could be redone. Unchanged text only moves the caret. */
    record(state: EditState): void {
        if (this.#states[this.#at]?.source === state.source) {
            this.#states[this.#at] = state;
            return;
        }
        this.#states.splice(this.#at + 1, Infinity, state);
        if (this.#states.length > LIMIT) this.#states.shift();
        this.#at = this.#states.length - 1;
    }

    /** The state before `current`, which is recorded first so that it can be redone. */
    undo(current: EditState): EditState | undefined {
        if (this.#states[this.#at]?.source !== current.source) this.record(current);
        if (this.#at <= 0) return undefined;
        return this.#states[--this.#at];
    }

    /** The state undone last, unless the text has been edited since. */
    redo(current: EditState): EditState | undefined {
        if (this.#states[this.#at]?.source !== current.source) return undefined;
        if (this.#at >= this.#states.length - 1) return undefined;
        return this.#states[++this.#at];
    }
}
