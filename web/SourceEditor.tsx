import React from 'react';
import { CodeJar } from 'codejar';
import { highlightSource, type HighlightRole } from '../src/highlight.ts';

export function SourceEditor({
    value,
    onChange,
}: {
    value: string;
    onChange: (source: string) => void;
}) {
    const element = React.useRef<HTMLDivElement>(null);
    const jar = React.useRef<CodeJar | null>(null);
    const change = React.useRef(onChange);
    change.current = onChange;
    const currentValue = React.useRef(value);
    currentValue.current = value;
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
        if (jar.current?.toString() !== value) jar.current?.updateCode(value);
    }, [value]);
    return (
        <div
            ref={element}
            className="source-editor"
            role="textbox"
            aria-label="Laminar source code"
            aria-multiline="true"
            spellCheck={false}
        />
    );
}

const syntaxColors: Record<HighlightRole, string> = {
    keyword: '#c5a3ff',
    operator: '#f1b879',
    punctuation: '#95a4b6',
    number: '#87c8fa',
    string: '#a6dba0',
    escape: '#f1b879',
    comment: '#81928b',
    identifier: 'inherit',
    'function-declaration': '#8eb8ff',
    'parameter-declaration': '#e4c79b',
    type: '#7bd5c9',
    field: '#f1b879',
};
