import { describe, expect, it } from 'bun:test';
import { EditHistory } from '../web/edit-history.ts';

const state = (source: string, caret = source.length) => ({ source, start: caret, end: caret });

describe('the editor history', () => {
    it('undoes and redoes, with the text not yet recorded as the newest step', () => {
        const history = new EditHistory();
        history.record(state('a'));
        expect(history.undo(state('ab'))).toEqual(state('a'));
        expect(history.undo(state('a'))).toBeUndefined();
        expect(history.redo(state('a'))).toEqual(state('ab'));
        expect(history.redo(state('ab'))).toBeUndefined();
    });

    it('adds no step for a caret that moved, and keeps what can be redone', () => {
        const history = new EditHistory();
        history.record(state('a'));
        history.record(state('ab'));
        history.record(state('ab', 0));
        expect(history.undo(state('ab', 0))).toEqual(state('a'));
        history.record(state('a', 0));
        expect(history.redo(state('a', 0))).toEqual(state('ab', 0));
    });

    it('drops what could be redone once the text changes', () => {
        const history = new EditHistory();
        history.record(state('a'));
        history.record(state('ab'));
        history.undo(state('ab'));
        expect(history.redo(state('ac'))).toBeUndefined();
        history.record(state('ac'));
        expect(history.redo(state('ac'))).toBeUndefined();
        expect(history.undo(state('ac'))).toEqual(state('a'));
    });
});
