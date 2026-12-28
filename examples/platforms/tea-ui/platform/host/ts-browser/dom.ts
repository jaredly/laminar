// DOM mounting. This is the only file that touches the DOM, and it is type-checked (the
// `ts-browser` build compiles it with the DOM library). The gate exercises the DOM-free renderer in
// vdom.ts, which builds the same tree; the Chromium tests in test/dev/browser.test.ts run `mount` in a
// real page, under `laminar dev`.
//
// Each button and checkbox gets its own event listener that closes over the actual `Msg` the view
// holds for it and hands that object to `App.send`: no `data-*` lookup, no JSON, no decoding. The
// handler's event and message types are the DOM's and the generated program's, so a mismatch fails the
// build. A listener lives only as long as the element it is on; a repaint replaces both.
import { hot } from '../../laminar_generated/program.js';
import type { App } from './index.js';
import { toVirtual, type VNode } from './vdom.js';

function build(
    document: Document,
    node: VNode | string,
    send: (msg: NonNullable<VNode['message']>) => void,
): Node {
    if (typeof node === 'string') return document.createTextNode(node);
    const element = document.createElement(node.tag);
    for (const [name, value] of Object.entries(node.attrs)) element.setAttribute(name, value);
    for (const child of node.children) element.appendChild(build(document, child, send));
    const message = node.message;
    if (message !== undefined)
        element.addEventListener(node.tag === 'button' ? 'click' : 'change', (_event: Event) => {
            send(message);
        });
    return element;
}

/**
 * Render the app's current view into `root` and keep it current: a click on a button, or a change of a
 * checkbox, sends the `Msg` value the view holds for it and the whole tree is rebuilt from the new
 * view. When `laminar dev` swaps in a new build, the view is rendered again from the model the host
 * holds, so that a changed `view` shows without a message. A page that a `laminar dev` reload opened
 * starts from the model that was saved before the reload, if it loads (else from `init`), and a reload
 * saves the model this app holds. Returns a function that stops reacting.
 */
export function mount(root: HTMLElement, app: App): () => void {
    let live = true;
    const paint = (): void => {
        const view = app.view();
        // The live tree carries no materialized message text.
        root.replaceChildren(
            view === undefined
                ? ''
                : build(root.ownerDocument, toVirtual(view), (msg) => {
                      if (!live) return;
                      app.send(msg);
                      paint();
                  }),
        );
    };
    app.startFrom(hot?.restored);
    paint();
    // Only the mounted app's model is kept; after the returned function runs, nothing is.
    hot?.preserve(() => (live ? app.savedText() : undefined));
    // A repaint replaces every element, so every action on the screen is the new view's own.
    const unsubscribe = hot?.onSwap(() => {
        app.refresh();
        paint();
    });
    return () => {
        live = false;
        unsubscribe?.();
    };
}
