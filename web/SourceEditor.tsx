import React from 'react';
import { CodeJar } from 'codejar';
import { highlightSource } from '../src/highlight.ts';
import type { Highlight } from '../src/language-service/highlights.ts';
import { EditHistory, type EditState } from './edit-history.ts';
import { shiftHighlights, type SourceHighlights } from './shift-highlights.ts';

export type SourceEditorHandle = {
    /** Focus the editor and put the caret at a source offset, scrolling it into view. */
    focusAt: (offset: number) => void;
};

const noHighlights: SourceHighlights = { source: '', highlights: [] };

export const SourceEditor = React.forwardRef<
    SourceEditorHandle,
    {
        value: string;
        onChange: (source: string) => void;
        /** What the checker last found, with the text it found it in, which may be older. */
        highlights?: SourceHighlights;
        /** Off shows only the lexical colors: no semantic classes, and no tooltips. */
        semanticColors?: boolean;
    }
>(function SourceEditor({ value, onChange, highlights, semanticColors = true }, ref) {
    const element = React.useRef<HTMLDivElement>(null);
    const gutter = React.useRef<HTMLDivElement>(null);
    const jar = React.useRef<CodeJar | null>(null);
    const lineCount = value.split('\n').length;
    const lineNumbers = React.useMemo(
        () => Array.from({ length: lineCount }, (_, index) => index + 1).join('\n'),
        [lineCount],
    );
    const change = React.useRef(onChange);
    change.current = onChange;
    const currentValue = React.useRef(value);
    currentValue.current = value;
    // The last results, moved along with every edit since.
    const semantic = React.useRef(noHighlights);
    const showSemantic = React.useRef(semanticColors);
    showSemantic.current = semanticColors;
    // What the editor paints: nothing from the checker while the toggle is off.
    const shown = () => (showSemantic.current ? semantic.current.highlights : []);
    const composing = React.useRef(false);
    React.useImperativeHandle(ref, () => ({
        focusAt(offset) {
            const editor = element.current;
            if (!editor) return;
            editor.focus({ preventScroll: true });
            const selection = window.getSelection();
            if (!selection) return;
            let remaining = Math.max(0, offset);
            const range = document.createRange();
            const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
            let placed = false;
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const length = node.textContent?.length ?? 0;
                if (remaining <= length) {
                    range.setStart(node, remaining);
                    placed = true;
                    break;
                }
                remaining -= length;
            }
            if (placed) range.collapse(true);
            else {
                range.selectNodeContents(editor);
                range.collapse(false);
            }
            selection.removeAllRanges();
            selection.addRange(range);
            const caret = range.getBoundingClientRect();
            const box = editor.getBoundingClientRect();
            if (caret.top < box.top) editor.scrollTop -= box.top - caret.top + 22;
            else if (caret.bottom > box.bottom) editor.scrollTop += caret.bottom - box.bottom + 22;
        },
    }));
    React.useEffect(() => {
        const node = element.current!;
        const history = new EditHistory();
        // A run of typing is one undo step: its start and, after a pause, its end are recorded.
        let typing = false;
        let pause: ReturnType<typeof setTimeout> | undefined;
        const current = (): EditState => ({
            source: editor.toString(),
            ...(document.activeElement === node ? editor.save() : { start: 0, end: 0 }),
        });
        const record = () => history.record(current());
        // Listens before CodeJar does, which skips an event already handled.
        const keydown = (event: KeyboardEvent) => {
            const command = event.metaKey || event.ctrlKey;
            const key = event.key.toUpperCase();
            if (command && key === 'Z') {
                event.preventDefault();
                clearTimeout(pause);
                typing = false;
                const state = event.shiftKey ? history.redo(current()) : history.undo(current());
                if (!state) return;
                editor.updateCode(state.source);
                editor.restore(state);
            } else if (!typing && !/^(Meta|Control|Shift|Alt|Arrow.*)$/.test(event.key)) {
                record();
                typing = true;
            }
        };
        const keyup = () => {
            if (!typing) return;
            clearTimeout(pause);
            pause = setTimeout(() => {
                record();
                typing = false;
            }, 300);
        };
        // Before and after CodeJar pastes or cuts.
        const clipboard = () => {
            record();
            queueMicrotask(record);
        };
        const compose = (event: Event) => {
            composing.current = event.type === 'compositionstart';
        };
        node.addEventListener('keydown', keydown);
        node.addEventListener('keyup', keyup);
        node.addEventListener('paste', clipboard);
        node.addEventListener('cut', clipboard);
        node.addEventListener('compositionstart', compose);
        node.addEventListener('compositionend', compose);
        const editor = CodeJar(
            node,
            (target) => {
                const source = target.textContent ?? '';
                semantic.current = shiftHighlights(semantic.current, source);
                paint(target, source, shown());
            },
            { tab: '    ', history: false },
        );
        jar.current = editor;
        editor.onUpdate((source) => {
            if (source !== currentValue.current) change.current(source);
        });
        return () => {
            clearTimeout(pause);
            node.removeEventListener('keydown', keydown);
            node.removeEventListener('keyup', keyup);
            node.removeEventListener('paste', clipboard);
            node.removeEventListener('cut', clipboard);
            node.removeEventListener('compositionstart', compose);
            node.removeEventListener('compositionend', compose);
            editor.destroy();
            jar.current = null;
        };
    }, []);
    React.useEffect(() => {
        const editor = element.current!;
        const syncScroll = () => {
            if (gutter.current)
                gutter.current.style.transform = `translateY(${-editor.scrollTop}px)`;
        };
        syncScroll();
        editor.addEventListener('scroll', syncScroll, { passive: true });
        return () => editor.removeEventListener('scroll', syncScroll);
    }, []);
    React.useEffect(() => {
        if (jar.current?.toString() !== value) jar.current?.updateCode(value);
    }, [value]);
    // New results and the toggle repaint the same text, so the caret is put back and focus is not
    // taken. A composition is left alone; the repaint that follows it shows them.
    const repaint = () => {
        const editor = jar.current;
        const node = element.current!;
        if (!editor || composing.current) return;
        const focused = document.activeElement === node;
        const caret = focused ? editor.save() : undefined;
        const source = editor.toString();
        semantic.current = shiftHighlights(semantic.current, source);
        paint(node, source, shown());
        if (caret) editor.restore(caret);
    };
    // Kept apart, so a toggle does not reset the results shifted across edits since.
    React.useEffect(() => {
        semantic.current = highlights ?? noHighlights;
        repaint();
    }, [highlights]);
    React.useEffect(() => repaint(), [semanticColors]);
    return (
        <div className="source-editor-frame">
            <div className="source-editor-gutter" aria-hidden="true">
                <div ref={gutter} className="source-editor-gutter-lines">
                    {lineNumbers}
                </div>
            </div>
            <div
                ref={element}
                className="source-editor"
                role="textbox"
                aria-label="Laminar source code"
                aria-multiline="true"
                spellCheck={false}
            />
        </div>
    );
});

/** Lexical colors, then what the checker knows about each name (both styled in editor.css). */
function paint(node: HTMLElement, source: string, highlights: readonly Highlight[]) {
    const names = new Map(highlights.map((one) => [one.span.start, one]));
    const fragment = document.createDocumentFragment();
    let at = 0;
    for (const span of highlightSource(source).spans) {
        fragment.append(source.slice(at, span.start));
        const token = document.createElement('span');
        token.textContent = source.slice(span.start, span.end);
        token.className = `syntax-${span.role}`;
        const name = names.get(span.start);
        // An edit may have turned the name into a keyword or a comment since it was checked.
        if (name?.span.end === span.end && !/^(keyword|string|.*comment)$/.test(span.role)) {
            token.classList.add(...semanticClasses(name));
            token.title = name.description;
        }
        fragment.append(token);
        at = span.end;
    }
    fragment.append(source.slice(at));
    node.replaceChildren(fragment);
}

function semanticClasses({ kind, modifiers }: Highlight): string[] {
    // A function held in a `mut` or lens variable takes its color from that access.
    const plain = !modifiers.includes('mutable') && !modifiers.includes('lens');
    return [
        kind === 'function' && plain ? 'semantic-function' : 'semantic-variable',
        ...modifiers.map((modifier) => `semantic-${modifier}`),
    ];
}
