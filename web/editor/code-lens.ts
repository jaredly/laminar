/**
 * The server's CodeLens rows: each declaration's inferred type above its line, which a click
 * writes into the source. The server asks for a refetch after every check, which is the only time
 * the rows are requested. Until it answers, the rows move with the text.
 */
import { LSPPlugin, type LSPClient, type LSPClientExtension } from '@codemirror/lsp-client';
import {
    MapMode,
    RangeSet,
    StateEffect,
    StateField,
    type Range,
    type Text,
} from '@codemirror/state';
import {
    Decoration,
    EditorView,
    ViewPlugin,
    WidgetType,
    type DecorationSet,
} from '@codemirror/view';
import type * as lsp from 'vscode-languageserver-protocol';

/** One lens: where its declaration starts, and what clicking it runs, if anything. */
export type Lens = { pos: number; title: string; command?: lsp.Command };

export const setLenses = StateEffect.define<readonly Lens[]>();

type Drawn = { lenses: readonly Lens[]; decorations: DecorationSet };

/** The lenses of the declarations on the line starting at `from`. */
const onLine = (doc: Text, lenses: readonly Lens[], from: number) =>
    lenses.filter((lens) => doc.lineAt(lens.pos).from === from);

class LensRow extends WidgetType {
    constructor(
        private readonly indent: string,
        private readonly lenses: readonly Lens[],
    ) {
        super();
    }

    /** What is drawn; commands are looked up at the click, so a new version redraws nothing. */
    private get key(): string {
        return JSON.stringify([
            this.indent,
            this.lenses.map(({ title, command }) => [title, command !== undefined]),
        ]);
    }

    override eq(other: LensRow): boolean {
        return other.key === this.key;
    }

    override get estimatedHeight(): number {
        return 18;
    }

    override toDOM(view: EditorView): HTMLElement {
        const row = document.createElement('div');
        row.className = 'cm-code-lens';
        const indent = row.appendChild(document.createElement('span'));
        indent.className = 'cm-code-lens-indent';
        indent.textContent = this.indent;
        this.lenses.forEach(({ title, command }, index) => {
            const label = row.appendChild(document.createElement(command ? 'button' : 'span'));
            label.className = command ? 'cm-code-lens-action' : 'cm-code-lens-label';
            label.textContent = title;
            label.title = command ? `Insert this signature: ${title}` : title;
            if (!command) return;
            (label as HTMLButtonElement).type = 'button';
            // The caret stays where it is.
            label.onmousedown = (event) => event.preventDefault();
            label.onclick = () => {
                const { doc } = view.state;
                const lens = onLine(doc, view.state.field(codeLensRows).lenses, view.posAtDOM(row))[
                    index
                ];
                // Where Mod-Z takes the insertion back.
                view.focus();
                if (lens?.command) void execute(view, lens.command);
            };
        });
        return row;
    }
}

function draw(doc: Text, lenses: readonly Lens[]): Drawn {
    const rows: Range<Decoration>[] = [];
    for (const from of new Set(lenses.map((lens) => doc.lineAt(lens.pos).from))) {
        const indent = /^\s*/.exec(doc.lineAt(from).text)![0];
        const widget = new LensRow(indent, onLine(doc, lenses, from));
        rows.push(Decoration.widget({ widget, block: true, side: -1 }).range(from));
    }
    return { lenses, decorations: RangeSet.of(rows, true) };
}

export const codeLensRows = StateField.define<Drawn>({
    create: (state) => draw(state.doc, []),
    update(value, transaction) {
        let { lenses } = value;
        if (transaction.docChanged) {
            lenses = lenses.flatMap((lens) => {
                // With the declaration's first character, which a deletion takes the lens with.
                const pos = transaction.changes.mapPos(lens.pos, 1, MapMode.TrackAfter);
                return pos === null ? [] : [{ ...lens, pos }];
            });
        }
        for (const effect of transaction.effects) if (effect.is(setLenses)) lenses = effect.value;
        return lenses === value.lenses ? value : draw(transaction.newDoc, lenses);
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

export const codeLensPlugin = ViewPlugin.fromClass(
    class {
        latest = 0;

        constructor(readonly view: EditorView) {}

        refresh(): void {
            const plugin = LSPPlugin.get(this.view);
            if (!plugin) return;
            const { client, uri } = plugin;
            const request = ++this.latest;
            void client
                .withMapping(async (mapping) => {
                    const answer = await client.request<lsp.CodeLensParams, lsp.CodeLens[] | null>(
                        'textDocument/codeLens',
                        { textDocument: { uri } },
                    );
                    // No answer is a document that does not parse: keep what there is.
                    if (!answer || request !== this.latest || LSPPlugin.get(this.view) !== plugin)
                        return;
                    const lenses = answer.flatMap(({ range, command }) =>
                        command
                            ? [
                                  {
                                      pos: mapping.mapPosition(uri, range.start, 1),
                                      title: command.title,
                                      command: command.command ? command : undefined,
                                  },
                              ]
                            : [],
                    );
                    this.view.dispatch({ effects: setLenses.of(lenses) });
                })
                // The text changed under the request; the check of the new text asks again.
                .catch(() => {});
        }

        destroy(): void {
            this.latest++;
        }
    },
);

async function execute(view: EditorView, { command, arguments: args }: lsp.Command): Promise<void> {
    const plugin = LSPPlugin.get(view);
    if (!plugin) return;
    // The server must know of any edit since the lens, to refuse it.
    plugin.client.sync();
    try {
        await plugin.client.request<lsp.ExecuteCommandParams, unknown>('workspace/executeCommand', {
            command,
            arguments: args,
        });
    } catch (error) {
        if (LSPPlugin.get(view) === plugin)
            plugin.reportError('Could not insert the signature', error);
    }
}

/** Refetch the rows of every open document. */
export function refreshCodeLenses(client: Pick<LSPClient, 'workspace'>): void {
    for (const file of client.workspace.files) file.getView()?.plugin(codeLensPlugin)?.refresh();
}

export function codeLenses(): LSPClientExtension {
    return {
        clientCapabilities: { workspace: { codeLens: { refreshSupport: true } } },
        editorExtension: [codeLensRows, codeLensPlugin],
    };
}
