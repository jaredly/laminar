// DOM mounting. This is the only file that touches the DOM, and it is type-checked (the
// `ts-browser` build compiles it with the DOM library) but not executed by any test: the gate
// exercises the DOM-free renderer in vdom.ts, which builds the same tree. Do not read "mounted in
// a browser" into anything here.
import type { App } from './index.js';
import { toVirtual, type VNode } from './vdom.js';

function build(document: Document, node: VNode | string): Node {
    if (typeof node === 'string') return document.createTextNode(node);
    const element = document.createElement(node.tag);
    for (const [name, value] of Object.entries(node.attrs)) element.setAttribute(name, value);
    for (const child of node.children) element.appendChild(build(document, child));
    return element;
}

/**
 * Render the app's current view into `root` and keep it current: a click on an element that carries
 * a `data-action` clicks that action (the app sends the `Msg` value the view holds for it) and the
 * whole tree is rebuilt from the new view. Returns a function that detaches the handler.
 */
export function mount(root: HTMLElement, app: App): () => void {
    const paint = (): void => {
        const view = app.view();
        root.replaceChildren(view === undefined ? '' : build(root.ownerDocument, toVirtual(view)));
    };
    const onClick = (event: Event): void => {
        const target = (event.target as Element | null)?.closest('[data-action]');
        if (!target) return;
        app.click(Number(target.getAttribute('data-action')));
        paint();
    };
    root.addEventListener('click', onClick);
    app.start();
    paint();
    return () => root.removeEventListener('click', onClick);
}
