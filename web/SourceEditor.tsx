import React from 'react';
import { CodeJar } from 'codejar';
import { highlightSource, type HighlightRole } from '../src/highlight.ts';

export type SourceEditorHandle = {
    /** Focus the editor and put the caret at a source offset, scrolling it into view. */
    focusAt: (offset: number) => void;
};

export const SourceEditor = React.forwardRef<
    SourceEditorHandle,
    { value: string; onChange: (source: string) => void }
>(function SourceEditor({ value, onChange }, ref) {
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
        const editor = CodeJar(
            element.current!,
            (node) => {
                const source = node.textContent ?? '';
                const fragment = document.createDocumentFragment();
                let at = 0;
                for (const span of highlightSource(source).spans) {
                    fragment.append(source.slice(at, span.start));
                    const token = document.createElement('span');
                    token.textContent = source.slice(span.start, span.end);
                    token.style.color = syntaxColors[span.role];
                    fragment.append(token);
                    at = span.end;
                }
                fragment.append(source.slice(at));
                node.replaceChildren(fragment);
            },
            { tab: '    ' },
        );
        jar.current = editor;
        editor.onUpdate((source) => {
            if (source !== currentValue.current) change.current(source);
        });
        return () => {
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

const syntaxColors: Record<HighlightRole, string> = {
    keyword: '#c5a3ff',
    operator: '#f1b879',
    punctuation: '#95a4b6',
    number: '#87c8fa',
    string: '#a6dba0',
    escape: '#f1b879',
    comment: '#81928b',
    'doc-comment': '#93b39a',
    identifier: 'inherit',
    'function-declaration': '#8eb8ff',
    'parameter-declaration': '#e4c79b',
    type: '#7bd5c9',
    field: '#f1b879',
};
