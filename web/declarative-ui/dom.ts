import type { VNode } from './runtime.ts';

type ElementView = Exclude<VNode, string>;
type Listener = { action: string[]; run: EventListener };
type Mounted = { dom: Node; view: VNode; children: Mounted[]; listeners: Map<string, Listener> };
export type DomMetrics = {
    created: number;
    removed: number;
    moved: number;
    changed: number;
    listeners: number;
};
const tags = new Set([
    'div',
    'aside',
    'section',
    'header',
    'footer',
    'p',
    'span',
    'h1',
    'h2',
    'ul',
    'li',
    'input',
    'textarea',
    'button',
    'label',
]);

/** A small keyed renderer, independent of notes, search or the application model. */
export class KeyedRenderer {
    private root?: Mounted;
    private composing = new WeakSet<EventTarget>();
    readonly metrics: DomMetrics = { created: 0, removed: 0, moved: 0, changed: 0, listeners: 0 };

    constructor(
        private container: HTMLElement,
        private dispatch: (action: string[], value: string) => void,
    ) {}

    render(view: VNode) {
        this.validate(view);
        const active = this.container.ownerDocument.activeElement;
        const input =
            active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
                ? active
                : undefined;
        const selection =
            input && input.type !== 'search'
                ? ([input.selectionStart, input.selectionEnd, input.selectionDirection] as const)
                : undefined;
        this.root = this.patch(this.container, this.root, view);
        if (input?.isConnected && this.container.contains(input) && !this.composing.has(input)) {
            if (this.container.ownerDocument.activeElement !== input)
                input.focus({ preventScroll: true });
            if (selection && selection[0] !== null && selection[1] !== null) {
                input.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
            }
        }
    }

    private validate(view: VNode) {
        if (typeof view === 'string') return;
        if (!tags.has(view.tag)) throw new Error(`Unsupported element: ${view.tag}`);
        const keys = new Set<string>();
        for (const child of view.children) {
            if (typeof child !== 'string') {
                if (keys.has(child.key)) throw new Error(`Duplicate key: ${child.key}`);
                keys.add(child.key);
            }
            this.validate(child);
        }
        for (const name of Object.keys(view.attrs)) {
            if (
                !/^(class|id|type|for|role|value|placeholder|maxlength|spellcheck|disabled|aria-[\w-]+|data-[\w-]+)$/.test(
                    name,
                )
            ) {
                throw new Error(`Unsupported attribute: ${name}`);
            }
        }
        for (const name of Object.keys(view.events)) {
            if (!['click', 'input', 'change'].includes(name))
                throw new Error(`Unsupported event: ${name}`);
        }
    }

    private create(view: VNode): Mounted {
        const dom =
            typeof view === 'string'
                ? document.createTextNode(view)
                : document.createElement(view.tag);
        const mounted: Mounted = { dom, view, children: [], listeners: new Map() };
        this.metrics.created++;
        if (typeof view !== 'string') {
            this.attributes(mounted, {}, view);
            if (view.tag === 'input' || view.tag === 'textarea') {
                this.listen(mounted, 'compositionstart', () => {
                    this.composing.add(dom);
                });
                this.listen(mounted, 'compositionend', () => {
                    this.composing.delete(dom);
                    const current = mounted.view as ElementView;
                    if (current.events.input)
                        this.dispatch(current.events.input, (dom as HTMLInputElement).value);
                });
            }
            for (const child of view.children) {
                const created = this.create(child);
                mounted.children.push(created);
                dom.appendChild(created.dom);
            }
        }
        return mounted;
    }

    private listen(mounted: Mounted, name: string, run: EventListener, action: string[] = []) {
        mounted.dom.addEventListener(name, run);
        mounted.listeners.set(name, { run, action });
        this.metrics.listeners++;
    }

    private attributes(mounted: Mounted, previous: Record<string, string>, view: ElementView) {
        const dom = mounted.dom as HTMLElement;
        for (const name of Object.keys(previous)) {
            if (!(name in view.attrs)) {
                dom.removeAttribute(name);
                this.metrics.changed++;
            }
        }
        for (const [name, value] of Object.entries(view.attrs)) {
            if (
                name === 'value' &&
                (dom instanceof HTMLInputElement || dom instanceof HTMLTextAreaElement)
            ) {
                if (dom.value !== value && !this.composing.has(dom)) {
                    dom.value = value;
                    this.metrics.changed++;
                }
            } else if (previous[name] !== value) {
                dom.setAttribute(name, value);
                this.metrics.changed++;
            }
        }
        for (const [name, listener] of mounted.listeners) {
            if (!name.startsWith('composition') && !(name in view.events)) {
                dom.removeEventListener(name, listener.run);
                mounted.listeners.delete(name);
                this.metrics.listeners--;
            }
        }
        for (const [name, action] of Object.entries(view.events)) {
            const old = mounted.listeners.get(name);
            if (old) {
                old.action = action;
                continue;
            }
            const listener: Listener = { action, run: () => {} };
            listener.run = (event) => {
                if (this.composing.has(dom) || (event instanceof InputEvent && event.isComposing))
                    return;
                this.dispatch(
                    listener.action,
                    dom instanceof HTMLInputElement || dom instanceof HTMLTextAreaElement
                        ? dom.value
                        : '',
                );
            };
            this.listen(mounted, name, listener.run, action);
            // Keep the same mutable listener cell that the callback reads.
            mounted.listeners.set(name, listener);
        }
    }

    private patch(parent: Node, old: Mounted | undefined, view: VNode): Mounted {
        const compatible =
            old &&
            (typeof old.view === 'string'
                ? typeof view === 'string'
                : typeof view !== 'string' &&
                  old.view.tag === view.tag &&
                  old.view.key === view.key);
        if (!compatible) {
            const next = this.create(view);
            if (old) {
                parent.replaceChild(next.dom, old.dom);
                this.release(old);
            } else parent.appendChild(next.dom);
            return next;
        }
        if (typeof view === 'string') {
            if (old.dom.nodeValue !== view) {
                old.dom.nodeValue = view;
                this.metrics.changed++;
            }
        } else {
            this.attributes(old, (old.view as ElementView).attrs, view);
            const keyed = new Map<string, Mounted>();
            const text: Mounted[] = [];
            for (const child of old.children) {
                if (typeof child.view === 'string') text.push(child);
                else keyed.set(child.view.key, child);
            }
            let textIndex = 0;
            let cursor: Node | null = old.dom.firstChild;
            const next: Mounted[] = [];
            for (const child of view.children) {
                const previous =
                    typeof child === 'string' ? text[textIndex++] : keyed.get(child.key);
                if (typeof child !== 'string') keyed.delete(child.key);
                const atCursor = previous?.dom === cursor;
                const updated = this.patch(old.dom, previous, child);
                if (atCursor) cursor = updated.dom;
                if (updated.dom !== cursor) {
                    old.dom.insertBefore(updated.dom, cursor);
                    if (previous) this.metrics.moved++;
                }
                cursor = updated.dom.nextSibling;
                next.push(updated);
            }
            for (const removed of [...keyed.values(), ...text.slice(textIndex)]) {
                old.dom.removeChild(removed.dom);
                this.release(removed);
            }
            old.children = next;
        }
        old.view = view;
        return old;
    }

    private release(mounted: Mounted) {
        for (const child of mounted.children) this.release(child);
        for (const [name, listener] of mounted.listeners) {
            mounted.dom.removeEventListener(name, listener.run);
            this.metrics.listeners--;
        }
        mounted.listeners.clear();
        this.metrics.removed++;
    }

    dispose() {
        if (!this.root) return;
        this.root.dom.parentNode?.removeChild(this.root.dom);
        this.release(this.root);
        this.root = undefined;
    }
}
