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
// `data-action` is the 1-based document-order index the terminal host's `click` command uses (a click
// resolves the message through the app, which holds the `Msg` value the program put in the view), and
// `data-message` is that message as JSON text, for inspection.
import { jsonText, type ViewNode } from './view.js';

export type VNode = {
    readonly tag: string;
    readonly attrs: Readonly<Record<string, string>>;
    readonly children: readonly (VNode | string)[];
};

const el = (
    tag: string,
    attrs: Record<string, string>,
    children: (VNode | string)[] = [],
): VNode => ({
    tag,
    attrs,
    children,
});

export function toVirtual(view: ViewNode): VNode {
    let index = 0;
    const walk = (node: ViewNode): VNode => {
        switch (node.tag) {
            case 'Text':
                return el('span', {}, [node.items[0]]);
            case 'Column':
                return el('div', { class: 'tea-column' }, node.items[0].map(walk));
            case 'Row':
                return el('div', { class: 'tea-row' }, node.items[0].map(walk));
            case 'Button':
                return el(
                    'button',
                    { 'data-action': String(++index), 'data-message': jsonText(node.items[1]) },
                    [node.items[0]],
                );
            case 'Checkbox': {
                const attrs: Record<string, string> = {
                    type: 'checkbox',
                    'data-action': String(++index),
                    'data-message': jsonText(node.items[2]),
                };
                if (node.items[1]) attrs.checked = '';
                return el('label', {}, [el('input', attrs), node.items[0]]);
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

/** The element a click on action `index` (1-based) would hit, and the message it carries (as JSON text). */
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
    return element === undefined ? undefined : { element, message: element.attrs['data-message']! };
}
