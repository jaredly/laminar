type Attributes = readonly (readonly [string, string])[];
type ElementOptions = { key?: string; attributes: Attributes };

export type DomTree =
    | { kind: 'text'; text: string }
    | (ElementOptions & { kind: 'element'; tag: string; children: readonly DomTree[] })
    | (ElementOptions & { kind: 'button'; label: string; action: number })
    | (ElementOptions & { kind: 'input'; value: string; action: number });

export type DomEvent =
    | { kind: 'click'; frame: number; action: number; mount: number }
    | { kind: 'input'; frame: number; action: number; mount: number; value: string }
    | { kind: 'retire'; frame: number }
    | { kind: 'unmount' };

type Mounted =
    | { kind: 'text'; node: Text }
    | (MountedElement & { kind: 'element'; tag: string; children: Mounted[] })
    | (MountedElement & { kind: 'button'; mount: number; target: Target })
    | (MountedElement & {
          kind: 'input';
          node: HTMLInputElement;
          mount: number;
          target: Target;
          composing: boolean;
          compositionValue?: string;
      });
type MountedElement = { node: HTMLElement; key?: string; attributes: Map<string, string> };
type Target = { frame: number; action: number };

function keyOf(tree: DomTree | Mounted): string | undefined {
    return tree.kind === 'text' ? undefined : tree.key;
}

function validateKeys(tree: DomTree): void {
    if (tree.kind !== 'element') return;
    const keys = new Set<string>();
    for (const child of tree.children) {
        const key = keyOf(child);
        if (key !== undefined) {
            if (keys.has(key)) throw new Error(`Duplicate sibling key: ${key}`);
            keys.add(key);
        }
        validateKeys(child);
    }
}

function patchAttributes(
    mounted: Exclude<Mounted, { kind: 'text' }>,
    attributes: Attributes,
): void {
    const next = new Map(attributes.map(([name, value]) => [name.toLowerCase(), value] as const));
    if (mounted.kind !== 'element') next.delete('type');
    if (mounted.kind === 'input') next.delete('value');
    for (const name of mounted.attributes.keys()) {
        if (!next.has(name)) mounted.node.removeAttribute(name);
    }
    for (const [name, value] of next) {
        if (mounted.attributes.get(name) !== value) mounted.node.setAttribute(name, value);
    }
    mounted.attributes = next;
}

function patchValue(input: HTMLInputElement, value: string): void {
    if (input.value === value) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const direction = input.selectionDirection;
    input.value = value;
    if (start !== null && end !== null && input.ownerDocument.activeElement === input)
        input.setSelectionRange(start, end, direction ?? 'none');
}

/** One mount's frame, DOM identity and FIFO event stream. */
export class DomRenderer {
    #tree?: Mounted;
    #frame?: number;
    #nextMount = 0;
    #controls = new Map<number, HTMLElement>();
    #events: DomEvent[] = [];
    #waiter?: (event: DomEvent) => void;
    #closed = false;

    constructor(readonly root: HTMLElement) {
        root.replaceChildren();
    }

    present(frame: number, tree: DomTree): void {
        if (this.#closed) return;
        validateKeys(tree);
        const previousFrame = this.#frame;
        this.#frame = frame;
        const [mounted] = this.#patchChildren(
            this.root,
            this.#tree ? [this.#tree] : [],
            [tree],
            frame,
        );
        this.#tree = mounted;
        // Listeners now refer to the new frame. Its predecessor's remaining events
        // are already ahead of the retirement marker in input order.
        if (previousFrame !== undefined) this.#enqueue({ kind: 'retire', frame: previousFrame });
    }

    isMounted(mount: number): boolean {
        const node = this.#controls.get(mount);
        return node !== undefined && this.root.contains(node);
    }

    nextEvent(signal: AbortSignal): Promise<DomEvent> {
        if (signal.aborted) return Promise.reject(signal.reason);
        if (this.#waiter)
            return Promise.reject(new Error('Only one browser input read may be pending.'));
        let event = this.#events.shift();
        while (event && 'mount' in event && !this.isMounted(event.mount))
            event = this.#events.shift();
        if (event) return Promise.resolve(event);
        if (this.#closed) return Promise.resolve({ kind: 'unmount' });

        return new Promise((resolve, reject) => {
            const abort = () => {
                this.#waiter = undefined;
                reject(signal.reason);
            };
            signal.addEventListener('abort', abort, { once: true });
            this.#waiter = (next) => {
                this.#waiter = undefined;
                signal.removeEventListener('abort', abort);
                resolve(next);
            };
        });
    }

    unmount(): void {
        if (this.#closed) return;
        this.#closed = true;
        this.#controls.clear();
        this.#events.length = 0;
        this.#tree = undefined;
        this.root.replaceChildren();
        this.#enqueue({ kind: 'unmount' });
    }

    #enqueue(event: DomEvent): void {
        if (this.#waiter) this.#waiter(event);
        else this.#events.push(event);
    }

    #patchChildren(
        parent: HTMLElement,
        previous: readonly Mounted[],
        children: readonly DomTree[],
        frame: number,
    ): Mounted[] {
        const keyed = new Map<string, Mounted>();
        for (const child of previous) {
            const key = keyOf(child);
            if (key !== undefined) keyed.set(key, child);
        }
        const retained = new Set<Mounted>();
        const next = children.map((tree, index) => {
            const key = keyOf(tree);
            const old = key === undefined ? previous[index] : keyed.get(key);
            const candidate = old && keyOf(old) === key ? old : undefined;
            const mounted = this.#patch(candidate, tree, frame);
            if (mounted === candidate) retained.add(mounted);
            return mounted;
        });

        for (const child of previous) {
            if (!retained.has(child)) {
                this.#forget(child);
                child.node.remove();
            }
        }
        // Move siblings around the focused subtree. Moving that subtree with
        // insertBefore would blur the input and could terminate an active IME.
        const active = parent.ownerDocument.activeElement;
        let position = parent.firstChild;
        for (const { node } of next) {
            if (node !== position && !(active && node.contains(active)))
                parent.insertBefore(node, position);
            position = node.nextSibling;
        }
        return next;
    }

    #forget(mounted: Mounted): void {
        if (mounted.kind === 'element') {
            for (const child of mounted.children) this.#forget(child);
        } else if ('mount' in mounted) {
            this.#controls.delete(mounted.mount);
        }
    }

    #patch(previous: Mounted | undefined, tree: DomTree, frame: number): Mounted {
        const mounted =
            previous?.kind === tree.kind &&
            (previous.kind !== 'element' || (tree.kind === 'element' && previous.tag === tree.tag))
                ? previous
                : this.#create(tree);
        switch (mounted.kind) {
            case 'text':
                if (tree.kind === 'text' && mounted.node.data !== tree.text)
                    mounted.node.data = tree.text;
                break;
            case 'element':
                if (tree.kind !== 'element') break;
                patchAttributes(mounted, tree.attributes);
                mounted.children = this.#patchChildren(
                    mounted.node,
                    mounted.children,
                    tree.children,
                    frame,
                );
                break;
            case 'button':
                if (tree.kind !== 'button') break;
                patchAttributes(mounted, tree.attributes);
                if (mounted.node.textContent !== tree.label) mounted.node.textContent = tree.label;
                mounted.target = { frame, action: tree.action };
                break;
            case 'input':
                if (tree.kind !== 'input') break;
                patchAttributes(mounted, tree.attributes);
                mounted.target = { frame, action: tree.action };
                if (!mounted.composing) patchValue(mounted.node, tree.value);
                break;
        }
        return mounted;
    }

    #create(tree: DomTree): Mounted {
        const document = this.root.ownerDocument;
        if (tree.kind === 'text') return { kind: 'text', node: document.createTextNode(tree.text) };
        const options = { key: tree.key, attributes: new Map<string, string>() };
        if (tree.kind === 'element')
            return {
                ...options,
                kind: 'element',
                tag: tree.tag,
                node: document.createElement(tree.tag),
                children: [],
            };

        const mount = ++this.#nextMount;
        const target = { frame: -1, action: tree.action };
        if (tree.kind === 'button') {
            const node = document.createElement('button');
            node.type = 'button';
            const mounted = { ...options, kind: 'button' as const, node, mount, target };
            this.#controls.set(mount, node);
            node.addEventListener('click', () => {
                if (this.isMounted(mount))
                    this.#enqueue({ kind: 'click', ...mounted.target, mount });
            });
            return mounted;
        }

        const node = document.createElement('input');
        node.type = 'text';
        const mounted: Extract<Mounted, { kind: 'input' }> = {
            ...options,
            kind: 'input',
            node,
            mount,
            target,
            composing: false,
        };
        this.#controls.set(mount, node);
        const publish = () => {
            if (this.isMounted(mount))
                this.#enqueue({ kind: 'input', ...mounted.target, mount, value: node.value });
        };
        node.addEventListener('compositionstart', () => {
            mounted.composing = true;
            mounted.compositionValue = undefined;
        });
        node.addEventListener('compositionend', () => {
            mounted.composing = false;
            const committed = node.value;
            mounted.compositionValue = committed;
            publish();
            queueMicrotask(() => {
                if (mounted.compositionValue === committed) mounted.compositionValue = undefined;
            });
        });
        node.addEventListener('input', (event) => {
            if (mounted.composing || event.isComposing) return;
            const duplicateCommit = mounted.compositionValue === node.value;
            mounted.compositionValue = undefined;
            if (!duplicateCommit) publish();
        });
        return mounted;
    }
}
