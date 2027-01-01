/**
 * The HTML of the server's Markdown. It renders doc comments, so it is sanitized, and its
 * `laminar` code blocks get the editor's lexical colors.
 */
import DOMPurify from 'dompurify';
import { highlightSource } from '../../src/highlight.ts';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Laminar code as HTML with the `syntax-*` classes of editor.css. */
export function highlightedHTML(code: string): string {
    let html = '';
    let end = 0;
    for (const span of highlightSource(code).spans) {
        html += escape(code.slice(end, span.start));
        html += `<span class="syntax-${span.role}">${escape(code.slice(span.start, span.end))}</span>`;
        end = span.end;
    }
    return html + escape(code.slice(end));
}

/** Needs a DOM. */
export function renderDocumentation(html: string): string {
    const fragment = DOMPurify.sanitize(html, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { html: true },
        // Nothing that fetches, restyles the page or takes input.
        FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'],
        FORBID_ATTR: ['style'],
    }) as DocumentFragment;
    for (const code of fragment.querySelectorAll('code.language-laminar'))
        code.innerHTML = highlightedHTML(code.textContent ?? '');
    for (const link of fragment.querySelectorAll('a[href]')) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noreferrer');
    }
    const holder = document.createElement('div');
    holder.append(fragment);
    return holder.innerHTML;
}
