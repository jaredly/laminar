import { isSuppliedImport } from '../src/module-graph.ts';
import { importFilename, ModuleHostError, moduleDirectory } from '../src/module-path.ts';

/** Follow ordinary imports using the entry directory as the root of every bare import. */
export function exampleImportClosure(
    entry: string,
    importsOf: (path: string) => readonly string[] | undefined,
) {
    const sourceRoot = moduleDirectory(entry);
    const seen = new Set<string>();
    const files = new Set<string>();
    const missing = new Set<string>();
    const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        const imports = importsOf(file);
        if (!imports) {
            missing.add(file);
            return;
        }
        files.add(file);
        for (const specifier of imports) {
            if (isSuppliedImport(specifier)) continue;
            let dependency: string;
            try {
                dependency = importFilename(specifier, file, sourceRoot);
            } catch (error) {
                // Platform-qualified imports come from the package inventory.
                // The compiler diagnoses malformed imports when it checks the source.
                if (error instanceof ModuleHostError) continue;
                throw error;
            }
            visit(dependency);
        }
    };
    visit(entry);
    files.delete(entry);
    return { peers: [...files].sort(), missing: [...missing].sort() };
}
