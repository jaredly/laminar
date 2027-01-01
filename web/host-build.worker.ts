import ts from 'typescript-browser';
import { files, contract, requests } from 'virtual:playground-host-types';
import {
    gameHostPath,
    gameHostStatePath,
    type HostBuildReply,
    type HostBuildRequest,
    type HostDiagnostic,
} from './host-draft.ts';

const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.webworker.d.ts'],
    types: [],
    strict: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    noEmit: true,
    verbatimModuleSyntax: true,
};

function sourceDiagnostic(
    source: ts.SourceFile,
    from: number,
    length: number,
    message: string,
): HostDiagnostic {
    const location = source.getLineAndCharacterOfPosition(from);
    return {
        path: source.fileName,
        from,
        to: from + length,
        line: location.line + 1,
        column: location.character + 1,
        message,
    };
}

function diagnostic(error: ts.Diagnostic): HostDiagnostic {
    const message = ts.flattenDiagnosticMessageText(error.messageText, '\n');
    return error.file && error.start !== undefined
        ? sourceDiagnostic(error.file, error.start, error.length ?? 0, message)
        : { message };
}

function compile(source: string): { javascript: string } | HostBuildReply {
    const allFiles: Readonly<Record<string, string>> = { ...files, [gameHostPath]: source };
    const read = (path: string) => (Object.hasOwn(allFiles, path) ? allFiles[path] : undefined);
    const compilerHost: ts.CompilerHost = {
        getSourceFile(path, languageVersion) {
            const text = read(path);
            return text === undefined
                ? undefined
                : ts.createSourceFile(path, text, languageVersion);
        },
        getDefaultLibFileName: () => '/type-lib/lib.es2022.d.ts',
        getDefaultLibLocation: () => '/type-lib',
        writeFile: () => {},
        getCurrentDirectory: () => '/',
        getCanonicalFileName: (path) => path,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => '\n',
        fileExists: (path) => read(path) !== undefined,
        readFile: read,
        resolveModuleNames(names, containingFile) {
            return names.map((name) => {
                const path =
                    name === '@/src/browser-platform.ts'
                        ? contract
                        : name === '@/src/eval-tasks.ts' ||
                            (containingFile === contract && name === './eval-tasks.d.ts')
                          ? requests
                          : containingFile === gameHostPath && name === './state.ts'
                            ? gameHostStatePath
                            : undefined;
                return path === undefined ? undefined : { resolvedFileName: path };
            });
        },
    };
    const program = ts.createProgram([gameHostPath], compilerOptions, compilerHost);
    const diagnostics = ts.getPreEmitDiagnostics(program).map(diagnostic);
    const entry = program.getSourceFile(gameHostPath)!;
    function checkImports(node: ts.Node) {
        if (
            (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) ||
            (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) ||
            ts.isImportEqualsDeclaration(node) ||
            (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        ) {
            diagnostics.push(
                sourceDiagnostic(
                    entry,
                    node.getStart(entry),
                    node.getWidth(entry),
                    'The worker host can import supplied types with import type.',
                ),
            );
        }
        ts.forEachChild(node, checkImports);
    }
    checkImports(entry);
    if (diagnostics.length) return { diagnostics };
    return {
        javascript: ts.transpileModule(source, {
            compilerOptions: {
                target: compilerOptions.target,
                module: compilerOptions.module,
                verbatimModuleSyntax: true,
            },
            fileName: gameHostPath,
        }).outputText,
    };
}

self.onmessage = (event: MessageEvent<HostBuildRequest>) => {
    const { source, runner } = event.data;
    try {
        const result = compile(source);
        if ('javascript' in result) {
            runner.postMessage(result.javascript);
            self.postMessage({ diagnostics: [] } satisfies HostBuildReply);
        } else self.postMessage(result);
    } catch (error) {
        self.postMessage({ diagnostics: [{ message: String(error) }] } satisfies HostBuildReply);
    } finally {
        runner.close();
    }
};
