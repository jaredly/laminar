import React from 'react';
// import rsce from "react-simple-code-editor";
import { highlightSource } from '../src/highlight.ts';
import { CodeJar } from 'codejar';
import { examples } from './examples.ts';

import { useProgram } from './useProgram.ts';

// const Editor = rsce.default;
export function App() {
    const [code, setCode] = React.useState(examples.snake);
    const [line, setLine] = React.useState('');
    const { output, result, status, start, stop, sendLine, sendKey } = useProgram();
    const screen = React.useRef<HTMLPreElement>(null);

    // Keys go to the output, so that typing in the editor never reaches the program.
    React.useEffect(() => {
        if (status === 'key') screen.current?.focus();
    }, [status]);

    const jar = React.useRef<CodeJar>(null);
    // useEffect(() => {
    //
    // }, [text])

    return (
        <div
            style={{
                position: 'fixed',
                inset: 0,
                display: 'flex',
                flexDirection: 'row',
                padding: 32,
            }}
        >
            <div
                style={{
                    flex: 1,
                    fontFamily: 'monospace',
                }}
                ref={(node) => {
                    if (!node) return;
                    if (jar.current) return;
                    jar.current = CodeJar(node, (editor) => {
                        const source = editor.textContent ?? '';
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
                        editor.replaceChildren(fragment);
                    });
                    jar.current.updateCode(examples.snake);
                    jar.current.onUpdate((text) => setCode(text));
                }}
            />
            <div>
                <button onClick={() => start(code)}>Run</button>
                <button onClick={stop} disabled={status === 'idle'}>
                    Stop
                </button>
                {status === 'key' && <span> Press keys with the output focused.</span>}
                <pre
                    ref={screen}
                    tabIndex={0}
                    aria-label="Program output"
                    onKeyDown={(event) => {
                        if (status === 'idle' || event.metaKey || event.ctrlKey || event.altKey)
                            return;
                        const key = event.key === 'Enter' ? '\n' : event.key;
                        // `waitKey` reads one byte, so only ASCII keys count.
                        if (key.length !== 1 || key.charCodeAt(0) > 127) return;
                        event.preventDefault();
                        sendKey(key);
                    }}
                >
                    {output}
                </pre>
                {status === 'input' && (
                    <form
                        onSubmit={(event) => {
                            event.preventDefault();
                            sendLine(line);
                            setLine('');
                        }}
                    >
                        <input
                            autoFocus
                            aria-label="Program input"
                            value={line}
                            onChange={(event) => setLine(event.target.value)}
                        />
                        <button type="submit">Send</button>
                    </form>
                )}
                {result && <pre>{result}</pre>}
            </div>
        </div>
    );
}

const syntaxColors: Record<import('../src/highlight.ts').HighlightRole, string> = {
    keyword: '#9345a8',
    operator: '#8c4b16',
    punctuation: '#666',
    number: '#176b96',
    string: '#317735',
    escape: '#a64c14',
    comment: '#737b73',
    identifier: 'inherit',
    'function-declaration': '#335bb0',
    'parameter-declaration': '#775530',
    type: '#147d7b',
    field: '#8c4b16',
};
