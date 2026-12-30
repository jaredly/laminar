import { LmList, type LmHostOperations } from './laminar_generated/bindings.js';
import { createProgram, hot, LaminarThrow } from './laminar_generated/program.js';
import { DomRenderer, type DomTree } from './dom.js';
import { HttpStreams } from './stream.js';

type ProjectedTree = Parameters<LmHostOperations['browserPresent']>[1];
type Key = Extract<ProjectedTree, { tag: 'Element' }>['items'][1];

const key = (value: Key): string | undefined => (value.tag === 'Some' ? value.items[0] : undefined);

function domTree(tree: ProjectedTree): DomTree {
    switch (tree.tag) {
        case 'Text':
            return { kind: 'text', text: tree.items[0] };
        case 'Element': {
            const [tag, identity, attributes, children] = tree.items;
            return {
                kind: 'element',
                tag,
                key: key(identity),
                attributes: Array.from(LmList.iterate(attributes)),
                children: Array.from(LmList.iterate(children), domTree),
            };
        }
        case 'Button': {
            const [identity, attributes, label, action] = tree.items;
            return {
                kind: 'button',
                key: key(identity),
                attributes: Array.from(LmList.iterate(attributes)),
                label,
                action,
            };
        }
        case 'Input': {
            const [identity, attributes, value, action] = tree.items;
            return {
                kind: 'input',
                key: key(identity),
                attributes: Array.from(LmList.iterate(attributes)),
                value,
                action,
            };
        }
    }
}

function start(root: HTMLElement) {
    const renderer = new DomRenderer(root);
    const streams = new HttpStreams();
    const operations: LmHostOperations = {
        browserPresent(frame, tree) {
            renderer.present(frame, domTree(tree));
            return null;
        },
        async browserNextEvent(signal) {
            const event = await renderer.nextEvent(signal);
            switch (event.kind) {
                case 'click':
                    return { tag: 'Click', items: [event.frame, event.action, event.mount] };
                case 'input':
                    return {
                        tag: 'Input',
                        items: [event.frame, event.action, event.mount, event.value],
                    };
                case 'retire':
                    return { tag: 'Retire', items: [event.frame] };
                case 'unmount':
                    return { tag: 'Unmount', items: [] };
            }
        },
        browserIsMounted(mount) {
            return renderer.isMounted(mount);
        },
        streamReserve(url) {
            return streams.open(url);
        },
        streamRelease(handle) {
            return streams.close(handle);
        },
        async streamRead(handle, signal) {
            try {
                const text = await streams.read(handle, signal);
                return text === null ? { tag: 'End', items: [] } : { tag: 'Chunk', items: [text] };
            } catch (error) {
                if (signal.aborted) throw signal.reason;
                throw new LaminarThrow({
                    tag: 'ReadFailed',
                    items: [error instanceof Error ? error.message : String(error)],
                });
            }
        },
    };
    const program = createProgram(operations);
    const settled = (async () => {
        try {
            await program.platformRun();
        } finally {
            renderer.unmount();
            streams.closeAll();
        }
    })();
    void settled.catch((error) => console.error('The Laminar UI entry failed.', error));
    return async () => {
        renderer.unmount();
        await settled;
    };
}

/** Starts one entry. A dev swap waits for it to end and mounts a fresh model. */
export function mount(root: HTMLElement): { unmount(): Promise<void> } {
    let stop = start(root);
    const before = hot?.beforeSwap(() => stop());
    const after = hot?.onSwap(() => {
        stop = start(root);
    });
    return {
        unmount() {
            before?.();
            after?.();
            return stop();
        },
    };
}
