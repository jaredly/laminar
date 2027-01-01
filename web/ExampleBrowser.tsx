import React from 'react';
import { exampleGroups, type PlaygroundExample } from './example-catalog.ts';
import './example-browser.css';

type Props = {
    open: boolean;
    examples: Record<string, PlaygroundExample>;
    activeId: string;
    hasEdits: boolean;
    openerRef: React.RefObject<HTMLButtonElement | null>;
    onSelect: (id: string) => void;
    onClose: () => void;
};

function ExampleCard({
    id,
    example,
    active,
    onClick,
}: {
    id: string;
    example: PlaygroundExample;
    active: boolean;
    onClick: React.MouseEventHandler<HTMLButtonElement>;
}) {
    const title = React.useId();
    const summary = React.useId();
    const note = React.useId();
    return (
        <button
            className="example-card"
            type="button"
            data-example-id={id}
            aria-current={active ? 'true' : undefined}
            aria-labelledby={title}
            aria-describedby={example.compileOnly ? `${summary} ${note}` : summary}
            onClick={onClick}
        >
            {example.screenshot && (
                <img src={example.screenshot} alt="" loading="lazy" decoding="async" />
            )}
            <span className="example-card-title" id={title}>
                {example.name}
            </span>
            <span className="example-card-summary" id={summary} title={example.description}>
                {example.description}
            </span>
            {example.compileOnly && (
                <span className="example-card-note" id={note}>
                    Compile only in the playground
                </span>
            )}
        </button>
    );
}

export function ExampleBrowser({
    open,
    examples,
    activeId,
    hasEdits,
    openerRef,
    onSelect,
    onClose,
}: Props) {
    const dialog = React.useRef<HTMLDialogElement>(null);
    const closeButton = React.useRef<HTMLButtonElement>(null);
    const keepEditing = React.useRef<HTMLButtonElement>(null);
    const requestedCard = React.useRef<HTMLButtonElement | null>(null);
    const [pending, setPending] = React.useState<string | null>(null);
    const entries = Object.entries(examples);

    React.useLayoutEffect(() => {
        const element = dialog.current;
        if (!element) return;
        if (open && !element.open) {
            element.showModal();
            closeButton.current?.focus();
        } else if (!open && element.open) {
            element.close();
            openerRef.current?.focus();
        }
    }, [open, openerRef]);

    React.useLayoutEffect(() => {
        if (pending) {
            keepEditing.current?.focus();
        } else if (requestedCard.current) {
            requestedCard.current.focus();
            requestedCard.current = null;
        }
    }, [pending]);

    const dismiss = () => {
        requestedCard.current = null;
        setPending(null);
        dialog.current?.close();
        openerRef.current?.focus();
        onClose();
    };
    const select = (id: string) => {
        dismiss();
        onSelect(id);
    };

    return (
        <dialog
            id="example-browser"
            ref={dialog}
            className="example-browser"
            aria-labelledby="example-browser-title"
            onCancel={(event) => {
                event.preventDefault();
                if (pending) setPending(null);
                else dismiss();
            }}
        >
            <header className="example-browser-header">
                <h2 id="example-browser-title">Browse examples</h2>
                <button ref={closeButton} type="button" onClick={dismiss}>
                    Close
                </button>
            </header>
            <div className="example-browser-body">
                {pending && (
                    <section className="example-discard" aria-labelledby="example-discard-title">
                        <h3 id="example-discard-title">Discard project edits?</h3>
                        <p id="example-discard-description">
                            Opening {examples[pending].name} will discard your current project
                            edits.
                        </p>
                        <div className="example-discard-actions">
                            <button
                                ref={keepEditing}
                                type="button"
                                onClick={() => setPending(null)}
                                aria-describedby="example-discard-description"
                            >
                                Keep editing
                            </button>
                            <button
                                className="primary"
                                type="button"
                                onClick={() => select(pending)}
                            >
                                Discard and open
                            </button>
                        </div>
                    </section>
                )}
                <div className="example-browser-groups" hidden={pending !== null}>
                    {exampleGroups.map((group) => (
                        <section key={group} aria-label={group}>
                            <h3>{group}</h3>
                            <ul>
                                {entries
                                    .filter(([, example]) => example.group === group)
                                    .map(([id, example]) => (
                                        <li key={id}>
                                            <ExampleCard
                                                id={id}
                                                example={example}
                                                active={id === activeId}
                                                onClick={(event) => {
                                                    if (hasEdits && id !== activeId) {
                                                        requestedCard.current = event.currentTarget;
                                                        setPending(id);
                                                    } else {
                                                        select(id);
                                                    }
                                                }}
                                            />
                                        </li>
                                    ))}
                            </ul>
                        </section>
                    ))}
                </div>
            </div>
        </dialog>
    );
}
