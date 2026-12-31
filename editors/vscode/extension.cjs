const { workspace } = require('vscode');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node.js');

/** @type {LanguageClient | undefined} */
let client;

/** @param {import('vscode').ExtensionContext} context */
async function activate(context) {
    const files = workspace.createFileSystemWatcher('**/{*.lm,laminar.lock.json,platform.json}');
    context.subscriptions.push(files);
    client = new LanguageClient(
        'laminar',
        'Laminar Language Server',
        {
            module: context.asAbsolutePath('dist/server/laminar-lsp'),
            transport: TransportKind.stdio,
        },
        {
            documentSelector: [{ scheme: 'file', language: 'laminar' }],
            synchronize: {
                configurationSection: 'laminar',
                fileEvents: files,
            },
        },
    );
    await client.start();
}

async function deactivate() {
    await client?.dispose();
}

module.exports = { activate, deactivate };
