import {
    CompletionItemKind,
    DiagnosticSeverity,
    DocumentHighlightKind,
    ErrorCodes,
    DidChangeWorkspaceFoldersNotification,
    LSPErrorCodes,
    MarkupKind,
    PositionEncodingKind,
    ResponseError,
    SymbolKind,
    TextDocumentSyncKind,
    type CancellationToken,
    type CompletionItem,
    type DocumentHighlight,
    type PrepareRenameResult,
    type SignatureHelp,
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
import type { AnalysisUnit, DocumentAnalysis } from '../language-service/analyze.ts';
import { documentSnapshot, type DocumentSnapshot } from '../language-service/documents.ts';
import type { WorkspaceConfiguration } from '../language-service/filesystem.ts';
import {
    completionAt,
    prepareRename,
    referencesAt,
    renameAt,
    RenameError,
    signatureAt,
    symbolAt,
} from '../language-service/queries.ts';
import type { Declaration } from '../language-service/source-index.ts';
import { documentStart, presentDiagnostics } from './diagnostics.ts';

type OpenDocument = { text: TextDocument; snapshot: DocumentSnapshot };
type Analysis = { result: DocumentAnalysis; unit: AnalysisUnit };

type Workspace = {
    documentKey(uri: string): string | undefined;
    uriFor(path: string): string;
    workspaceRoot(uri: string, folders: readonly string[]): string | undefined;
    analyze(
        document: DocumentSnapshot,
        overlays: readonly DocumentSnapshot[],
        settings: WorkspaceConfiguration,
    ): DocumentAnalysis;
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
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
];

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function readSettings(value: unknown): WorkspaceConfiguration {
    const { application, sourceRoot, profile, defaultPlatform } = record(value);
    return {
        application: typeof application === 'string' ? application : undefined,
        sourceRoot: typeof sourceRoot === 'string' ? sourceRoot : undefined,
        profile: profiles.find((candidate) => candidate === profile),
        defaultPlatform: typeof defaultPlatform === 'boolean' ? defaultPlatform : undefined,
    };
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

export function registerLanguageServer(connection: Connection, workspace: Workspace): void {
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
    let initialConfiguration: Promise<void> = Promise.resolve();
    let initialConfigurationPending = false;

    const uriFor = (unit: AnalysisUnit) => unit.document?.uri ?? workspace.uriFor(unit.path);

    function analyze(key: string): Analysis | null {
        if (analyses.has(key)) return analyses.get(key)!;
        const document = documents.get(key)?.snapshot;
        if (!document) return null;
        let analysis: Analysis | null = null;
        try {
            const result = workspace.analyze(
                document,
                [...documents.values()].map(({ snapshot }) => snapshot),
                {
                    ...settings,
                    workspaceRoot: workspace.workspaceRoot(document.uri, folders),
                    revision: configurationRevision,
                },
            );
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
        const supportsFolders = client.workspace?.workspaceFolders ?? false;
        pullConfiguration = client.workspace?.configuration ?? false;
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
    connection.onDidChangeWatchedFiles(invalidate);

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
            const symbol = symbolAt(result, unit.id, unit.lines.offsetAt(position));
            const documentation = symbol?.declaration?.documentation;
            const type = symbol?.type;
            if (!symbol || (!type && !documentation)) return null;
            const signature =
                type && (symbol.declaration ? `${symbol.declaration.name} :: ${type}` : type);
            const fence =
                signature &&
                '`'.repeat(
                    Math.max(2, ...[...signature.matchAll(/`+/g)].map(([run]) => run.length)) + 1,
                );
            const rendered =
                signature && markdown ? `${fence}laminar\n${signature}\n${fence}` : signature;
            const span =
                symbol.occurrence?.span ?? symbol.selection ?? symbol.declaration?.selection;
            return {
                contents: {
                    kind: markdown ? MarkupKind.Markdown : MarkupKind.PlainText,
                    value: [rendered, documentation].filter(Boolean).join('\n\n'),
                },
                range: span && unit.lines.range(span),
            };
        }),
    );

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
                kind: item.semanticType?.tag === 'fn' ? CompletionItemKind.Function : undefined,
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
}
