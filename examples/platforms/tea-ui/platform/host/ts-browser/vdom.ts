// A DOM-free renderer. `toVirtual` turns the program's view into a plain tree of elements, `toHtml`
// serializes that tree, and `findAction` resolves an action the way a click would. The tests (and
// any server-side or headless use) exercise exactly this code; `mount` in dom.ts only walks the
// same tree and creates real nodes.
//
// Element shapes (one per view node):
//
//   text      <span>text</span>
//   column    <div class="tea-column">...</div>        row   <div class="tea-row">...</div>
//   button    <button data-action="n" data-message="json">label</button>
//   checkbox  <label><input type="checkbox" data-action="n" data-message="json" [checked]>label</label>
//   error     <pre class="tea-error">reason</pre>
//
// `data-action` is the 1-based document-order index the terminal host's `click` command uses and
// `data-message` is the message as JSON text, for inspection (a materialized copy, present only when
// the caller supplies `messageText`). The live path does not read either: an action element carries
// `message`, the very `Msg` object the program put in the view, and a DOM handler sends that object
// back as it is.
import { LmList } from '../../laminar_generated/bindings.js';
import { jsonText, type MessageText, type Msg, type ViewNode } from './view.js';

export type VNode = {
    readonly tag: string;
    readonly attrs: Readonly<Record<string, string>>;
    readonly children: readonly (VNode | string)[];
    /** On a button, and on a checkbox's `input`: the actual `Msg` the view holds for it. */
    readonly message?: Msg;
};

const el = (
    tag: string,
    attrs: Record<string, string>,
    children: (VNode | string)[] = [],
    message?: Msg,
): VNode => (message === undefined ? { tag, attrs, children } : { tag, attrs, children, message });

/**
 * The view as a plain element tree. Without `messageText` no message is materialized (the live path);
 * with it (`program.values.host.Msg.toHost`) each action also gets `data-message`, its JSON text.
 */
export function toVirtual(view: ViewNode, messageText?: MessageText): VNode {
    let index = 0;
    const kids = (cells: LmList<ViewNode>): (VNode | string)[] => {
        const out: (VNode | string)[] = [];
        for (const child of LmList.iterate(cells)) out.push(walk(child));
        return out;
    };
    const attrs = (extra: Record<string, string>, msg: Msg): Record<string, string> => {
        const out: Record<string, string> = { ...extra, 'data-action': String(++index) };
        if (messageText !== undefined) out['data-message'] = jsonText(messageText(msg));
        return out;
    };
    const walk = (node: ViewNode): VNode => {
        switch (node.tag) {
            case 'Text':
                return el('span', {}, [node.items[0]]);
            case 'Column':
                return el('div', { class: 'tea-column' }, kids(node.items[0]));
            case 'Row':
                return el('div', { class: 'tea-row' }, kids(node.items[0]));
            case 'Button':
                return el('button', attrs({}, node.items[1]), [node.items[0]], node.items[1]);
            case 'Checkbox': {
                const input = attrs({ type: 'checkbox' }, node.items[2]);
                if (node.items[1]) input.checked = '';
                return el('label', {}, [el('input', input, [], node.items[2]), node.items[0]]);
            }
        }
    };
    return walk(view);
}

const escapeText = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text: string): string => escapeText(text).replace(/"/g, '&quot;');

const VOID = new Set(['input']);

/** Deterministic HTML: attributes in insertion order, text and attribute values escaped. */
export function toHtml(node: VNode | string): string {
    if (typeof node === 'string') return escapeText(node);
    const attrs = Object.entries(node.attrs)
        .map(([name, value]) =>
            value === '' && name === 'checked'
                ? ` ${name}`
                : ` ${name}="${escapeAttribute(value)}"`,
        )
        .join('');
    if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`;
    return `<${node.tag}${attrs}>${node.children.map(toHtml).join('')}</${node.tag}>`;
}

/** The element a click on action `index` (1-based) would hit, and the message it carries (as JSON text, when the tree has it). */
export function findAction(
    root: VNode,
    index: number,
): { element: VNode; message: string } | undefined {
    const search = (node: VNode | string): VNode | undefined => {
        if (typeof node === 'string') return undefined;
        if (node.attrs['data-action'] === String(index)) return node;
        for (const child of node.children) {
            const found = search(child);
            if (found) return found;
        }
        return undefined;
    };
    const element = search(root);
    return element === undefined
        ? undefined
        : { element, message: element.attrs['data-message'] ?? '' };
}
