import React from 'react';
import type { MemoryFiles } from './demo-io-host.ts';

const imageTypes: Record<string, string> = {
    bmp: 'image/bmp',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
};
const previewLimit = 64 * 1024;

const imageType = (path: string) => imageTypes[path.split('.').pop()?.toLowerCase() ?? ''];

const size = (bytes: number) =>
    bytes < 1024
        ? `${bytes} B`
        : bytes < 1024 * 1024
          ? `${(bytes / 1024).toFixed(1)} KB`
          : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Text for a file that is not an image: UTF-8 when it decodes cleanly, else a hex dump. */
function textPreview(bytes: Uint8Array): string {
    const head = bytes.subarray(0, previewLimit);
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(head);
    } catch {
        const rows: string[] = [];
        for (let at = 0; at < head.length; at += 16) {
            const row = Array.from(head.subarray(at, at + 16), (b) =>
                b.toString(16).padStart(2, '0'),
            );
            rows.push(`${at.toString(16).padStart(8, '0')}  ${row.join(' ')}`);
        }
        text = rows.join('\n');
    }
    return bytes.length > previewLimit
        ? `${text}\n… ${size(bytes.length - previewLimit)} more`
        : text;
}

/** The programs' in-memory filesystem: what they wrote, with image and text previews. */
export function FilesPanel({
    files,
    hidden,
    onWrite,
}: {
    files: MemoryFiles;
    hidden: boolean;
    onWrite: () => void;
}) {
    const snapshot = React.useSyncExternalStore(files.subscribe, files.getSnapshot);
    const [chosen, setChosen] = React.useState<string>();
    const seen = React.useRef<ReadonlyMap<string, Uint8Array>>(new Map());

    // Show whatever a program just wrote, so a rendered image appears without a click.
    React.useEffect(() => {
        let written: string | undefined;
        for (const [path, bytes] of snapshot) if (seen.current.get(path) !== bytes) written = path;
        seen.current = snapshot;
        if (written !== undefined) {
            setChosen(written);
            onWrite();
        }
    }, [snapshot, onWrite]);

    const paths = [...snapshot.keys()].sort();
    const current = chosen !== undefined && snapshot.has(chosen) ? chosen : paths[0];
    const bytes = current === undefined ? undefined : snapshot.get(current);
    const type = current === undefined ? undefined : imageType(current);

    const [url, setUrl] = React.useState<string>();
    React.useEffect(() => {
        if (!bytes || !type) return setUrl(undefined);
        const made = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
        setUrl(made);
        return () => URL.revokeObjectURL(made);
    }, [bytes, type]);

    const download = () => {
        if (!bytes || current === undefined) return;
        const link = document.createElement('a');
        const made = URL.createObjectURL(new Blob([bytes as BlobPart]));
        link.href = made;
        link.download = current.split('/').pop() || 'file';
        link.click();
        URL.revokeObjectURL(made);
    };

    return (
        <section className="files-panel" aria-label="Files" hidden={hidden}>
            {bytes && current !== undefined ? (
                <>
                    <div className="files-heading">
                        <select
                            aria-label="Preview file"
                            value={current}
                            onChange={(event) => setChosen(event.target.value)}
                        >
                            {paths.map((path) => (
                                <option key={path} value={path}>
                                    {path} · {size(snapshot.get(path)!.length)}
                                </option>
                            ))}
                        </select>
                        <button onClick={download}>Download</button>
                        <button
                            aria-label={`Delete ${current}`}
                            onClick={() => files.delete(current)}
                        >
                            Delete
                        </button>
                        {paths.length > 1 && (
                            <button onClick={() => files.clear()}>Clear all</button>
                        )}
                    </div>
                    <div className="file-preview">
                        {type ? (
                            url && <img src={url} alt={`Contents of ${current}`} />
                        ) : (
                            <pre>{textPreview(bytes)}</pre>
                        )}
                    </div>
                </>
            ) : (
                <div className="files-empty">
                    Files a program writes with <code>File.writeBytes</code> appear here.
                </div>
            )}
        </section>
    );
}
