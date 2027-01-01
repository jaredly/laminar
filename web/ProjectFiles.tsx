import { moduleDirectory } from '../src/module-path.ts';
import type { ProjectOverlay } from '../src/project-files.ts';

type Props = {
    appFiles: readonly string[];
    platform?: { root: string; name: string; files: readonly string[] };
    narrow: boolean;
    activePath: string;
    edits: ProjectOverlay;
    onOpen: (path: string) => void;
};

export function ProjectFiles({ appFiles, platform, narrow, activePath, edits, onOpen }: Props) {
    const entry = appFiles[0];
    const appRoot = moduleDirectory(entry);
    const file = (path: string, root: string) => {
        const label = path.startsWith(`${root}/`)
            ? path.slice(root.length + 1)
            : path.replace(/^\/playground\//, '');
        return (
            <li key={path}>
                <button
                    type="button"
                    aria-current={activePath === path ? 'true' : undefined}
                    onClick={() => onOpen(path)}
                >
                    <span>{label}</span>
                    {path === entry && <span className="project-entry-label">Entry</span>}
                    {Object.hasOwn(edits, path) && (
                        <span className="project-dirty" role="img" aria-label="Edited">
                            ●
                        </span>
                    )}
                </button>
            </li>
        );
    };
    const files = (
        <>
            <ul>{appFiles.map((path) => file(path, appRoot))}</ul>
            {platform && (
                <details className="project-platform" open>
                    <summary>Platform · {platform.name}</summary>
                    <ul>{platform.files.map((path) => file(path, platform.root))}</ul>
                </details>
            )}
        </>
    );
    return (
        <nav className="project-files" aria-label="Files in this project">
            {narrow ? (
                <details>
                    <summary>Files in this project</summary>
                    {files}
                </details>
            ) : (
                <>
                    <h3>Files in this project</h3>
                    {files}
                </>
            )}
        </nav>
    );
}
