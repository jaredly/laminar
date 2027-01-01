import {
    CodeActionKind,
    CodeLensRefreshRequest,
    CompletionItemKind,
    DiagnosticSeverity,
    DocumentHighlightKind,
    ErrorCodes,
    DidChangeWorkspaceFoldersNotification,
    InlayHintKind,
    LSPErrorCodes,
    MarkupKind,
    MessageType,
    PositionEncodingKind,
    ResponseError,
    ShowMessageNotification,
    SymbolKind,
    TextDocumentSyncKind,
    type CancellationToken,
    type CodeAction,
    type CodeLens,
    type CompletionItem,
    type DocumentHighlight,
    type InlayHint,
    type PrepareRenameResult,
    type SemanticTokens,
    type SignatureHelp,
    type TextEdit,
    type WorkspaceEdit,
    type Connection,
    type Diagnostic,
    type DocumentSymbol,
    type Hover,
    type Location,
    type SymbolInformation,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { BoundaryProfile } from '../abi-profiles.ts';
import { structureKey } from '../keys.ts';
import { builtinInfoByTarget } from '../frontend/builtin-docs.ts';
import type { AnalysisUnit, DocumentAnalysis } from '../language-service/analyze.ts';
import { definitionTypes } from '../language-service/definition-types.ts';
import { documentSnapshot, type DocumentSnapshot } from '../language-service/documents.ts';
import type {
    InlayHintsConfiguration,
    WorkspaceConfiguration,
} from '../language-service/filesystem.ts';
import { formatDocument } from '../language-service/format.ts';
import { inlayHints, type InlayHintOptions } from '../language-service/inlay-hints.ts';
import {
    builtinAt,
    completionAt,
    prepareRename,
    referencesAt,
    renameAt,
    RenameError,
    signatureAt,
    symbolAt,
} from '../language-service/queries.ts';
import {
    semanticTokenModifiers,
    semanticTokenTypes,
    semanticTokens,
} from '../language-service/semantic-tokens.ts';
import type { Declaration } from '../language-service/source-index.ts';
import { documentStart, presentDiagnostics } from './diagnostics.ts';
import { encodeSemanticTokens } from './semantic-tokens.ts';

type OpenDocument = { text: TextDocument; snapshot: DocumentSnapshot };
type Analysis = { result: DocumentAnalysis; unit: AnalysisUnit };

/** What the shared server needs of its host: the file system behind the open documents. */
export type Workspace = {
    documentKey(uri: string): string | undefined;
    uriFor(path: string): string;
    workspaceRoot(uri: string, folders: readonly string[]): string | undefined;
    analyze(
        document: DocumentSnapshot,
        overlays: readonly DocumentSnapshot[],
        settings: WorkspaceConfiguration,
    ): DocumentAnalysis;
    /**
     * Fetch what the next analysis of an open document will read, for a host whose `analyze` is
     * synchronous but whose inputs are not. It must not reject.
     */
    prepare?(uri: string): Promise<void>;
    /** Invalidate cached discovery after watched file changes, if the host caches it. */
    invalidateFiles?(uris: readonly string[]): void;
    publishAnalysis?(analysis: DocumentAnalysis, unit: AnalysisUnit): void;
    logError(context: string, error: unknown): void;
};

const symbolKinds = {
    function: SymbolKind.Function,
    signature: SymbolKind.Function,
    type: SymbolKind.Struct,
    constant: SymbolKind.Constant,
    test: SymbolKind.Function,
    constructor: SymbolKind.Constructor,
} satisfies Record<Exclude<Declaration['kind'], 'binding'>, SymbolKind>;

const profiles: readonly BoundaryProfile[] = [
    'c-native',
    'c-android',
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
];

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function readInlayHints(value: unknown): false | InlayHintsConfiguration | undefined {
    if (value === false) return false;
    if (value === true) return {};
    if (!value || typeof value !== 'object') return undefined;
    const { bindings, parameters } = record(value);
    return {
        ...(typeof bindings === 'boolean' && { bindings }),
        ...(typeof parameters === 'boolean' && { parameters }),
    };
}

function readSettings(value: unknown): WorkspaceConfiguration {
    const { application, sourceRoot, profile, defaultPlatform, pure, inlayHints } = record(value);
    return {
        application: typeof application === 'string' ? application : undefined,
        sourceRoot: typeof sourceRoot === 'string' ? sourceRoot : undefined,
        profile: profiles.find((candidate) => candidate === profile),
        defaultPlatform: typeof defaultPlatform === 'boolean' ? defaultPlatform : undefined,
        pure: typeof pure === 'boolean' ? pure : undefined,
        inlayHints: readInlayHints(inlayHints),
    };
}

function diagnosticCode(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    if (value && typeof value === 'object' && 'value' in value) {
        const code = (value as { value: unknown }).value;
        if (typeof code === 'string') return code;
        if (typeof code === 'number') return String(code);
    }
    return undefined;
}

/** Clients may wrap the server's settings under a `laminar` key. */
function unwrapSettings(value: unknown): WorkspaceConfiguration {
    const outer = record(value);
    return readSettings(outer.laminar ?? value);
}

const definedSettings = (settings: WorkspaceConfiguration): WorkspaceConfiguration =>
    Object.fromEntries(
        Object.entries(settings).filter(([, value]) => value !== undefined),
    ) as WorkspaceConfiguration;

const snapshotOf = (document: TextDocument) =>
    documentSnapshot(document.uri, document.version, document.getText());

const yieldToClient = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const insertSignatureCommand = 'laminar.insertInferredSignature';

function hasNewDiagnostics(before: DocumentAnalysis, after: DocumentAnalysis): boolean {
    const counts = new Map<string, number>();
    const keyOf = ({ code, stage, message, primary }: DocumentAnalysis['diagnostics'][number]) =>
        structureKey([code, stage, message, primary?.sourceId]);
    for (const diagnostic of before.diagnostics) {
        const key = keyOf(diagnostic);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return after.diagnostics.some((diagnostic) => {
        const key = keyOf(diagnostic);
        const count = counts.get(key) ?? 0;
        counts.set(key, count - 1);
        return count === 0;
    });
}

export type LanguageServer = {
    /**
     * The text of a file that an open document's project loads but that is not itself open, such
     * as a bundled module a definition lands in; null if no open document's project has it.
     */
    documentContent(uri: string, token: CancellationToken): Promise<string | null>;
    /** Forget the documents and cancel the pending check, before dropping the connection. */
    stop(): void;
    invalidate(): void;
};

export function registerLanguageServer(
    connection: Connection,
    workspace: Workspace,
): LanguageServer {
    const documents = new Map<string, OpenDocument>();
    const analyses = new Map<string, Analysis | null>();
    const published = new Set<string>();
    const closed = new Set<string>();
    let folders: string[] = [];
    let settings: WorkspaceConfiguration = {};
    let revision = 0;
    let configurationRevision = 0;
    let configurationRequest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lifecycle: 'starting' | 'running' | 'stopped' = 'starting';
    let markdown = false;
    let hierarchicalSymbols = false;
    let relatedInformation = false;
    let pullConfiguration = false;
    let inlayHintRefresh = false;
    let codeLensRefresh = false;
    let canInsertSignature = false;
    let initialConfiguration: Promise<void> = Promise.resolve();
    let initialConfigurationPending = false;

    const uriFor = (unit: AnalysisUnit) => unit.document?.uri ?? workspace.uriFor(unit.path);

    const analyzeSnapshot = (document: DocumentSnapshot) =>
        workspace.analyze(
            document,
            [...documents.values()].map(({ snapshot }) =>
                snapshot.uri === document.uri ? document : snapshot,
            ),
            {
                ...settings,
                workspaceRoot: workspace.workspaceRoot(document.uri, folders),
                revision: configurationRevision,
            },
        );

    function analyze(key: string): Analysis | null {
        if (analyses.has(key)) return analyses.get(key)!;
        const document = documents.get(key)?.snapshot;
        if (!document) return null;
        let analysis: Analysis | null = null;
        try {
            const result = analyzeSnapshot(document);
            const unit = result.units.find((candidate) => candidate.document === document);
            if (!unit) throw new Error('Missing analysis unit for open document');
            analysis = { result, unit };
        } catch (error) {
            workspace.logError(document.uri, error);
        }
        analyses.set(key, analysis);
        return analysis;
    }

    function publish(uri: string, diagnostics: Diagnostic[], version?: number): void {
        void connection.sendDiagnostics({ uri, diagnostics, version });
    }

    async function checkOpenDocuments(generation: number): Promise<void> {
        await initialConfiguration;
        if (generation !== revision || lifecycle !== 'running') return;
        const reports = new Map<string, Map<string, Diagnostic>>();
        const discovered = new Set<string>();
        const versions = new Map<string, number>();
        const accepted: Analysis[] = [];
        const add = (uri: string, diagnostic: Diagnostic): void => {
            const report = reports.get(uri) ?? new Map<string, Diagnostic>();
            report.set(structureKey(diagnostic), diagnostic);
            reports.set(uri, report);
        };

        for (const [
            key,
            {
                snapshot: { uri, version },
            },
        ] of documents) {
            await yieldToClient();
            if (generation !== revision || lifecycle !== 'running') return;
            await workspace.prepare?.(uri);
            if (generation !== revision || lifecycle !== 'running') return;
            // Publish an empty report as well, so a fix clears the previous version.
            if (!reports.has(uri)) reports.set(uri, new Map());
            versions.set(uri, version);
            const analysis = analyze(key);
            if (!analysis) {
                add(uri, {
                    range: documentStart,
                    source: 'laminar',
                    code: 'internal-analysis-error',
                    severity: DiagnosticSeverity.Error,
                    message:
                        'Laminar could not analyze this document. See the language server log.',
                });
                continue;
            }
            accepted.push(analysis);
            for (const unit of analysis.result.units) {
                const dependency = workspace.documentKey(uriFor(unit));
                if (dependency) discovered.add(dependency);
            }
            for (const report of presentDiagnostics(analysis.result, uriFor, relatedInformation)) {
                const target = workspace.documentKey(report.uri);
                if (!target || !closed.has(target)) add(report.uri, report.diagnostic);
            }
        }

        await yieldToClient();
        if (generation !== revision || lifecycle !== 'running') return;
        for (const { result, unit } of accepted) workspace.publishAnalysis?.(result, unit);
        for (const [uri, report] of reports) {
            publish(uri, [...report.values()], versions.get(uri));
        }
        for (const uri of published) {
            if (!reports.has(uri)) publish(uri, []);
        }
        published.clear();
        for (const uri of reports.keys()) published.add(uri);
        // Keep closed imports clear for as long as another open file depends on them.
        for (const uri of closed) {
            if (!discovered.has(uri)) closed.delete(uri);
        }
        // An edit in an import can change a signature in another open editor.
        if (codeLensRefresh && documents.size > 0)
            void connection.sendRequest(CodeLensRefreshRequest.type).catch(() => {});
    }

    function invalidate(): void {
        revision++;
        analyses.clear();
        clearTimeout(timer);
        if (lifecycle !== 'running') return;
        const generation = revision;
        timer = setTimeout(() => void checkOpenDocuments(generation), 150);
    }

    function stop(): void {
        lifecycle = 'stopped';
        revision++;
        clearTimeout(timer);
        documents.clear();
        analyses.clear();
        published.clear();
        closed.clear();
    }

    async function query<T>(
        uri: string,
        token: CancellationToken,
        answer: (analysis: Analysis) => T | null,
    ): Promise<T | null> {
        if (lifecycle === 'starting')
            throw new ResponseError(ErrorCodes.ServerNotInitialized, 'Server has not initialized');
        if (lifecycle === 'stopped')
            throw new ResponseError(ErrorCodes.InvalidRequest, 'Server has shut down');
        const key = workspace.documentKey(uri);
        if (!key) return null;
        // Requests may arrive while the initial configuration pull is still in flight. Wait for it
        // so the request does not observe a configuration revision change mid-query.
        await initialConfiguration;
        if (lifecycle !== 'running')
            throw new ResponseError(ErrorCodes.InvalidRequest, 'Server has shut down');
        if (token.isCancellationRequested)
            throw new ResponseError(LSPErrorCodes.RequestCancelled, 'Request cancelled');
        const generation = revision;
        const isCurrent = () => {
            if (token.isCancellationRequested)
                throw new ResponseError(LSPErrorCodes.RequestCancelled, 'Request cancelled');
            if (generation !== revision)
                throw new ResponseError(LSPErrorCodes.ContentModified, 'Analysis inputs changed');
        };
        const open = documents.get(key);
        if (open && !analyses.has(key)) await workspace.prepare?.(open.snapshot.uri);
        await yieldToClient();
        isCurrent();
        const analysis = analyze(key);
        // Checking is synchronous. Let changes and cancellation queued during the check run
        // before using its result in a response.
        await yieldToClient();
        isCurrent();
        return analysis ? answer(analysis) : null;
    }

    let versionedEdits = false;

    connection.onInitialize((params) => {
        if (lifecycle !== 'starting')
            throw new ResponseError(ErrorCodes.InvalidRequest, 'Server has already initialized');
        lifecycle = 'running';
        settings = unwrapSettings(params.initializationOptions);
        folders =
            params.workspaceFolders?.map(({ uri }) => uri) ??
            (params.rootUri ? [params.rootUri] : []);
        const client = params.capabilities;
        versionedEdits = client.workspace?.workspaceEdit?.documentChanges ?? false;
        canInsertSignature = versionedEdits && (client.workspace?.applyEdit ?? false);
        const supportsFolders = client.workspace?.workspaceFolders ?? false;
        pullConfiguration = client.workspace?.configuration ?? false;
        inlayHintRefresh = client.workspace?.inlayHint?.refreshSupport ?? false;
        codeLensRefresh = client.workspace?.codeLens?.refreshSupport ?? false;
        markdown =
            client.textDocument?.hover?.contentFormat?.includes(MarkupKind.Markdown) ?? false;
        hierarchicalSymbols =
            client.textDocument?.documentSymbol?.hierarchicalDocumentSymbolSupport ?? false;
        relatedInformation = client.textDocument?.publishDiagnostics?.relatedInformation ?? false;
        return {
            serverInfo: { name: 'Laminar' },
            capabilities: {
                positionEncoding: PositionEncodingKind.UTF16,
                textDocumentSync: {
                    openClose: true,
                    change: TextDocumentSyncKind.Full,
                    save: { includeText: false },
                },
                documentSymbolProvider: true,
                hoverProvider: true,
                definitionProvider: true,
                completionProvider: { triggerCharacters: ['.'] },
                signatureHelpProvider: { triggerCharacters: ['(', ','] },
                referencesProvider: true,
                documentHighlightProvider: true,
                semanticTokensProvider: {
                    legend: {
                        tokenTypes: [...semanticTokenTypes],
                        tokenModifiers: [...semanticTokenModifiers],
                    },
                    full: true,
                },
                inlayHintProvider: true,
                codeLensProvider: {},
                ...(canInsertSignature && {
                    executeCommandProvider: { commands: [insertSignatureCommand] },
                }),
                codeActionProvider: true,
                documentFormattingProvider: true,
                ...(versionedEdits && {
                    renameProvider: client.textDocument?.rename?.prepareSupport
                        ? { prepareProvider: true }
                        : true,
                }),
                workspace: supportsFolders
                    ? { workspaceFolders: { supported: true, changeNotifications: true } }
                    : undefined,
            },
        };
    });

    connection.onNotification(DidChangeWorkspaceFoldersNotification.type, ({ event }) => {
        const removed = new Set(event.removed.map(({ uri }) => uri));
        folders = [
            ...folders.filter((uri) => !removed.has(uri)),
            ...event.added.map(({ uri }) => uri),
        ];
        configurationRevision++;
        invalidate();
    });
    function applySettings(next: WorkspaceConfiguration): void {
        settings = next;
        configurationRevision++;
        // An initial configuration request can race with the first queries and checks. Nothing has
        // been analyzed or published yet at that point, so the next check and any waiting query
        // will pick up the new settings without invalidating them.
        if (!initialConfigurationPending && (analyses.size > 0 || published.size > 0)) invalidate();
        if (inlayHintRefresh && lifecycle === 'running')
            void connection.languages.inlayHint.refresh().catch(() => {});
    }

    async function pullSettings(request: number): Promise<void> {
        if (!pullConfiguration || lifecycle !== 'running') return;
        try {
            const value = await connection.workspace.getConfiguration('laminar');
            if (lifecycle !== 'running' || request !== configurationRequest) return;
            if (value !== null && typeof value === 'object') applySettings(readSettings(value));
        } catch (error) {
            if (request === configurationRequest) workspace.logError('configuration', error);
        }
    }

    connection.onInitialized(() => {
        // Clients that support configuration requests provide settings by pull. Merge them over
        // initialization options so a workspace can override just the fields it changes. Bound the
        // wait so a client that advertised configuration but never answers cannot stall requests.
        if (!pullConfiguration) return;
        const request = ++configurationRequest;
        initialConfigurationPending = true;
        let finish!: () => void;
        initialConfiguration = new Promise<void>((resolve) => {
            finish = resolve;
        });
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            initialConfigurationPending = false;
            clearTimeout(deadline);
            finish();
        };
        const deadline = setTimeout(done, 500);
        connection.workspace.getConfiguration('laminar').then(
            (value) => {
                if (
                    !settled &&
                    lifecycle === 'running' &&
                    request === configurationRequest &&
                    value !== null &&
                    typeof value === 'object'
                ) {
                    const incoming = definedSettings(readSettings(value));
                    applySettings({ ...settings, ...incoming });
                }
                done();
            },
            (error) => {
                if (!settled && request === configurationRequest)
                    workspace.logError('configuration', error);
                done();
            },
        );
    });
    connection.onDidChangeConfiguration(({ settings: incoming }) => {
        const request = ++configurationRequest;
        if (incoming === null || incoming === undefined) {
            void pullSettings(request);
            return;
        }
        applySettings(unwrapSettings(incoming));
    });
    connection.onDidChangeWatchedFiles(({ changes }) => {
        workspace.invalidateFiles?.(changes.map(({ uri }) => uri));
        invalidate();
    });

    connection.onDidOpenTextDocument(({ textDocument: { uri, languageId, version, text } }) => {
        if (lifecycle !== 'running') return;
        const key = workspace.documentKey(uri);
        if (!key) return;
        const previous = documents.get(key);
        if (previous && previous.snapshot.version >= version) return;
        const document = TextDocument.create(uri, languageId, version, text);
        closed.delete(key);
        documents.set(key, { text: document, snapshot: snapshotOf(document) });
        invalidate();
    });
    connection.onDidChangeTextDocument(({ textDocument: { uri, version }, contentChanges }) => {
        const key = workspace.documentKey(uri);
        const open = key ? documents.get(key) : undefined;
        if (!open || version <= open.snapshot.version || contentChanges.length === 0) return;
        // A full-sync client sends complete text. Reject ranged edits so a malformed change
        // cannot silently corrupt the authoritative buffer text.
        if (contentChanges.some((change) => 'range' in change)) return;
        TextDocument.update(open.text, contentChanges, version);
        open.snapshot = snapshotOf(open.text);
        invalidate();
    });
    connection.onDidSaveTextDocument(({ textDocument }) => {
        const key = workspace.documentKey(textDocument.uri);
        if (key && documents.has(key)) invalidate();
    });
    connection.onDidCloseTextDocument(({ textDocument: { uri } }) => {
        const key = workspace.documentKey(uri);
        const open = key ? documents.get(key) : undefined;
        if (!key || !open) return;
        documents.delete(key);
        closed.add(key);
        published.delete(open.snapshot.uri);
        publish(open.snapshot.uri, [], open.snapshot.version);
        invalidate();
    });

    connection.onDocumentSymbol(({ textDocument }, token) =>
        query<DocumentSymbol[] | SymbolInformation[]>(
            textDocument.uri,
            token,
            ({ result, unit }) => {
                const symbols = result.declarations.flatMap((decl): DocumentSymbol[] =>
                    decl.sourceId === unit.id && decl.kind !== 'binding'
                        ? [
                              {
                                  name: decl.name,
                                  kind: symbolKinds[decl.kind],
                                  detail: decl.type,
                                  range: unit.lines.range(decl.span),
                                  selectionRange: unit.lines.range(decl.selection),
                              },
                          ]
                        : [],
                );
                if (hierarchicalSymbols) return symbols;
                return symbols.map(({ name, kind, selectionRange }) => ({
                    name,
                    kind,
                    location: { uri: uriFor(unit), range: selectionRange },
                }));
            },
        ),
    );

    connection.onHover(({ textDocument, position }, token) =>
        query<Hover>(textDocument.uri, token, ({ result, unit }) => {
            const offset = unit.lines.offsetAt(position);
            const symbol = symbolAt(result, unit.id, offset);
            const builtinFromSymbol = symbol?.occurrence
                ? builtinInfoByTarget(symbol.occurrence.target)
                : undefined;
            const fallback = symbol ? undefined : builtinAt(unit, offset);
            const builtin = builtinFromSymbol ?? fallback?.info;
            const documentation = symbol?.declaration?.documentation ?? builtin?.description;
            const type = symbol?.type ?? builtin?.signature;
            if ((!symbol && !builtin) || (!type && !documentation)) return null;
            const signature =
                type &&
                (symbol?.declaration
                    ? `${symbol.declaration.name} :: ${type}`
                    : builtin
                      ? builtin.kind === 'type'
                          ? type
                          : `${builtin.name} :: ${type}`
                      : type);
            const fence =
                signature &&
                '`'.repeat(
                    Math.max(2, ...[...signature.matchAll(/`+/g)].map(([run]) => run.length)) + 1,
                );
            const rendered =
                signature && markdown ? `${fence}laminar\n${signature}\n${fence}` : signature;
            const span =
                symbol?.occurrence?.span ??
                symbol?.selection ??
                symbol?.declaration?.selection ??
                fallback?.span;
            return {
                contents: {
                    kind: markdown ? MarkupKind.Markdown : MarkupKind.PlainText,
                    value: [rendered, documentation].filter(Boolean).join('\n\n'),
                },
                range: span && unit.lines.range(span),
            };
        }),
    );

    connection.onCodeLens(({ textDocument }, token) =>
        query<CodeLens[]>(textDocument.uri, token, ({ result, unit }) => {
            const lenses = definitionTypes(result, unit).map(({ offset, label, signature }) => {
                const position = unit.lines.positionAt(offset);
                const command =
                    canInsertSignature && signature && unit.document
                        ? {
                              command: insertSignatureCommand,
                              title: label,
                              arguments: [
                                  textDocument.uri,
                                  unit.document.version,
                                  offset,
                                  signature,
                              ],
                          }
                        : { command: '', title: label };
                return {
                    range: { start: position, end: position },
                    command,
                };
            });
            // A document that does not parse has no types to show, which is not to say that it
            // has none: answer with nothing, so a client can keep the rows it has.
            const unparsed = result.diagnostics.some(({ stage }) => stage === 'parse');
            return lenses.length === 0 && unparsed ? null : lenses;
        }),
    );

    connection.onExecuteCommand(async (params, token) => {
        if (!canInsertSignature || params.command !== insertSignatureCommand)
            throw new ResponseError(ErrorCodes.MethodNotFound, 'Unknown Laminar command');
        const [uri, version, offset, shownSignature]: unknown[] = params.arguments ?? [];
        if (
            typeof uri !== 'string' ||
            typeof version !== 'number' ||
            typeof offset !== 'number' ||
            typeof shownSignature !== 'string'
        )
            throw new ResponseError(
                ErrorCodes.InvalidParams,
                'Invalid signature command arguments',
            );

        const insertion = await query(uri, token, ({ result, unit }) => {
            if (unit.document?.version !== version) return null;
            const definition = definitionTypes(result, unit).find(
                (entry) => entry.offset === offset,
            );
            if (!definition?.signature || definition.signature !== shownSignature) return null;
            const at = definition.insertionOffset;
            const position = unit.lines.positionAt(at);
            const indent = unit.text.slice(
                unit.lines.offsetAt({ line: position.line, character: 0 }),
                at,
            );
            if (/[^\t ]/.test(indent)) return null;
            const eol = unit.text.match(/\r\n|\n|\r/)?.[0] ?? '\n';
            const newText = definition.signature + eol + indent;
            const preview = analyzeSnapshot(
                documentSnapshot(
                    uri,
                    version,
                    unit.text.slice(0, at) + newText + unit.text.slice(at),
                ),
            );
            if (
                hasNewDiagnostics(result, preview) ||
                !preview.declarations.some(
                    (decl) =>
                        decl.kind === 'signature' &&
                        decl.target === definition.id &&
                        decl.trust === 'checked',
                )
            )
                return null;
            return {
                edit: { range: { start: position, end: position }, newText },
                generation: revision,
            };
        });
        await yieldToClient();
        if (token.isCancellationRequested) return null;
        if (!insertion || insertion.generation !== revision) {
            // A notification: the server offers no actions, and not every client takes a request.
            void connection.sendNotification(ShowMessageNotification.type, {
                type: MessageType.Warning,
                message:
                    'Laminar could not insert this signature. It may have changed or may not be writable in source.',
            });
            return null;
        }
        const applied = await connection.workspace.applyEdit({
            label: 'Insert inferred signature',
            edit: {
                documentChanges: [{ textDocument: { uri, version }, edits: [insertion.edit] }],
            },
        });
        return applied.applied;
    });

    connection.onDefinition(({ textDocument, position }, token) =>
        query<Location>(textDocument.uri, token, ({ result, unit }) => {
            const symbol = symbolAt(result, unit.id, unit.lines.offsetAt(position));
            const target = symbol?.declaration;
            const source =
                target && result.units.find((candidate) => candidate.id === target.sourceId);
            return source && target
                ? { uri: uriFor(source), range: source.lines.range(target.selection) }
                : null;
        }),
    );

    connection.onCompletion(({ textDocument, position }, token) =>
        query<CompletionItem[]>(textDocument.uri, token, ({ result, unit }) =>
            completionAt(result, unit, unit.lines.offsetAt(position)).map((item) => ({
                label: item.name,
                kind:
                    item.symbolKind === 'function' || item.semanticType?.tag === 'fn'
                        ? CompletionItemKind.Function
                        : item.symbolKind === 'type'
                          ? CompletionItemKind.Struct
                          : undefined,
                detail: item.type,
                documentation: item.documentation,
                textEdit: { range: unit.lines.range(item.span), newText: item.name },
            })),
        ),
    );

    connection.onSignatureHelp(({ textDocument, position }, token) =>
        query<SignatureHelp>(textDocument.uri, token, ({ result, unit }) => {
            const signature = signatureAt(result, unit, unit.lines.offsetAt(position));
            return signature
                ? {
                      signatures: [
                          {
                              label: signature.label,
                              parameters: signature.parameters.map((label) => ({ label })),
                              documentation: signature.documentation,
                          },
                      ],
                      activeSignature: 0,
                      activeParameter: signature.activeParameter,
                  }
                : null;
        }),
    );

    connection.onReferences(({ textDocument, position, context }, token) =>
        query<Location[]>(textDocument.uri, token, ({ result, unit }) =>
            referencesAt(
                result,
                unit,
                unit.lines.offsetAt(position),
                context.includeDeclaration,
            ).map((span) => ({ uri: uriFor(unit), range: unit.lines.range(span) })),
        ),
    );

    connection.onDocumentHighlight(({ textDocument, position }, token) =>
        query<DocumentHighlight[]>(textDocument.uri, token, ({ result, unit }) =>
            referencesAt(result, unit, unit.lines.offsetAt(position), true).map((span) => ({
                range: unit.lines.range(span),
                kind: DocumentHighlightKind.Text,
            })),
        ),
    );

    connection.languages.semanticTokens.on(async ({ textDocument }, token) => {
        return (
            (await query<SemanticTokens>(textDocument.uri, token, ({ result, unit }) =>
                encodeSemanticTokens(semanticTokens(result, unit), unit),
            )) ?? { data: [] }
        );
    });

    connection.languages.inlayHint.on(({ textDocument, range }, token) =>
        query<InlayHint[]>(textDocument.uri, token, ({ result, unit }) => {
            const options: InlayHintOptions =
                settings.inlayHints === false ? false : (settings.inlayHints ?? {});
            const start = unit.lines.offsetAt(range.start);
            const end = unit.lines.offsetAt(range.end);
            return inlayHints(result, unit, options)
                .filter((hint) => hint.offset >= start && hint.offset <= end)
                .map((hint) => ({
                    position: unit.lines.positionAt(hint.offset),
                    label: hint.label,
                    kind: hint.kind === 'type' ? InlayHintKind.Type : InlayHintKind.Parameter,
                    ...(hint.paddingLeft !== undefined && { paddingLeft: hint.paddingLeft }),
                    ...(hint.paddingRight !== undefined && { paddingRight: hint.paddingRight }),
                }));
        }),
    );

    connection.onCodeAction(({ textDocument, range, context }, token) =>
        query<CodeAction[]>(textDocument.uri, token, ({ result, unit }) => {
            const only = context.only;
            if (only?.length && !only.includes(CodeActionKind.QuickFix)) return [];
            // Never compute edits from an analysis that no longer matches the open buffer.
            const key = workspace.documentKey(textDocument.uri);
            const current = key ? documents.get(key)?.snapshot : undefined;
            if (
                !unit.document ||
                !current ||
                current.version !== unit.document.version ||
                result.document.version !== unit.document.version
            )
                throw new ResponseError(LSPErrorCodes.ContentModified, 'Analysis inputs changed');
            const requestKey = workspace.documentKey(textDocument.uri) ?? textDocument.uri;
            const requestStart = unit.lines.offsetAt(range.start);
            const requestEnd = unit.lines.offsetAt(range.end);
            const units = new Map(result.units.map((one) => [one.id, one]));
            const root = units.get(result.rootId);
            const presented = presentDiagnostics(result, uriFor, relatedInformation);
            const contextCodes = new Set(
                (context.diagnostics ?? []).flatMap((diagnostic) => {
                    const code = diagnosticCode(diagnostic.code);
                    return code ? [code] : [];
                }),
            );
            const actions: CodeAction[] = [];
            result.diagnostics.forEach((compilerDiagnostic, index) => {
                if (!compilerDiagnostic.fixes?.length) return;
                const targetUnit = compilerDiagnostic.primary?.sourceId
                    ? units.get(compilerDiagnostic.primary.sourceId)
                    : root;
                if (!targetUnit) return;
                const targetUri = uriFor(targetUnit);
                const targetKey = workspace.documentKey(targetUri) ?? targetUri;
                if (targetKey !== requestKey) return;
                const span = compilerDiagnostic.primary?.span ?? { start: 0, end: 0 };
                if (span.start > requestEnd || span.end < requestStart) return;
                const lspDiagnostic = presented[index]?.diagnostic;
                if (!lspDiagnostic) return;
                for (const fix of compilerDiagnostic.fixes) {
                    if (
                        contextCodes.size &&
                        !contextCodes.has(fix.code) &&
                        !contextCodes.has(compilerDiagnostic.code)
                    )
                        continue;
                    const editsByUri = new Map<string, TextEdit[]>();
                    let invalid = false;
                    for (const change of fix.edits) {
                        const editUnit = change.sourceId ? units.get(change.sourceId) : targetUnit;
                        if (
                            !editUnit ||
                            change.span.start < 0 ||
                            change.span.end < change.span.start ||
                            change.span.end > editUnit.text.length
                        ) {
                            invalid = true;
                            break;
                        }
                        const uri = uriFor(editUnit);
                        const edits = editsByUri.get(uri) ?? [];
                        edits.push({
                            range: editUnit.lines.range(change.span),
                            newText: change.text,
                        });
                        editsByUri.set(uri, edits);
                    }
                    if (invalid || editsByUri.size === 0) continue;
                    for (const edits of editsByUri.values())
                        edits.sort(
                            (left, right) =>
                                left.range.start.line - right.range.start.line ||
                                left.range.start.character - right.range.start.character,
                        );
                    const edit: WorkspaceEdit = versionedEdits
                        ? {
                              documentChanges: [...editsByUri].map(([uri, edits]) => {
                                  const documentKey = workspace.documentKey(uri);
                                  const version = documentKey
                                      ? (documents.get(documentKey)?.snapshot.version ?? null)
                                      : null;
                                  return { textDocument: { uri, version }, edits };
                              }),
                          }
                        : { changes: Object.fromEntries(editsByUri) };
                    actions.push({
                        title: fix.title,
                        kind: CodeActionKind.QuickFix,
                        diagnostics: [lspDiagnostic],
                        edit,
                    });
                }
            });
            return actions;
        }),
    );

    connection.onDocumentFormatting(({ textDocument }, token) =>
        query<TextEdit[] | null>(textDocument.uri, token, ({ unit }) => {
            const source = unit.document?.text ?? unit.text;
            const formatted = formatDocument(source);
            if (formatted === null || formatted === source) return null;
            return [
                {
                    range: {
                        start: { line: 0, character: 0 },
                        end: unit.lines.positionAt(source.length),
                    },
                    newText: formatted,
                },
            ];
        }),
    );

    function renameRequest<T>(operation: () => T): T {
        try {
            return operation();
        } catch (error) {
            if (error instanceof RenameError)
                throw new ResponseError(ErrorCodes.InvalidParams, error.message);
            throw error;
        }
    }

    connection.onPrepareRename(({ textDocument, position }, token) =>
        query<PrepareRenameResult>(textDocument.uri, token, ({ result, unit }) =>
            renameRequest(() => {
                if (!versionedEdits || !unit.document) return null;
                const rename = prepareRename(result, unit, unit.lines.offsetAt(position));
                return {
                    range: unit.lines.range(rename.span),
                    placeholder: rename.declaration.name,
                };
            }),
        ),
    );

    connection.onRenameRequest(({ textDocument, position, newName }, token) =>
        query<WorkspaceEdit>(textDocument.uri, token, ({ result, unit }) =>
            renameRequest(() => {
                if (!versionedEdits || !unit.document) return null;
                const { uri, version } = unit.document;
                const edits = renameAt(
                    result,
                    unit,
                    unit.lines.offsetAt(position),
                    newName,
                    version,
                ).map(({ span, newText }) => ({ range: unit.lines.range(span), newText }));
                return { documentChanges: [{ textDocument: { uri, version }, edits }] };
            }),
        ),
    );

    connection.onShutdown(stop);
    connection.onExit(stop);

    return {
        async documentContent(uri, token) {
            const target = workspace.documentKey(uri);
            if (!target) return null;
            for (const { snapshot } of [...documents.values()]) {
                const text = await query(snapshot.uri, token, ({ result }) => {
                    const unit = result.units.find(
                        (one) => !one.document && workspace.documentKey(uriFor(one)) === target,
                    );
                    return unit?.text ?? null;
                });
                if (text !== null) return text;
            }
            return null;
        },
        stop,
        invalidate,
    };
}
