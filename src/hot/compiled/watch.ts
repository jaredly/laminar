/** Watches the files a program was made of, by polling: an editor may replace a file, not write it. */
import { readFileSync, statSync } from 'node:fs';

/** What is known of a file: its stamp when it was last read, and its text then. */
type Seen = { stamp: string | undefined; text: string | undefined };

/** How long files must stay as they are to count as written. */
const settleMs = 40;
/** How long a file may be missing while an editor replaces it. */
const missingMs = 500;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function stampOf(path: string): string | undefined {
    try {
        const { mtimeMs, size, ino } = statSync(path);
        return `${mtimeMs} ${size} ${ino}`;
    } catch {
        return undefined;
    }
}

/** The text of a file, or nothing if it cannot be read. */
export function textOf(path: string): string | undefined {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return undefined;
    }
}

export class SourceWatch {
    private files = new Map<string, Seen>();

    /** `entry` is always watched, whatever `follow` is given. */
    constructor(
        private readonly entry: string,
        text: string,
    ) {
        this.files.set(entry, { stamp: undefined, text });
    }

    /**
     * Watches these files, and those already watched if `keep` is set. Each comes with the text
     * that was compiled, so that an edit made since then is noticed.
     */
    follow(sources: Iterable<readonly [path: string, text: string]>, keep = false): void {
        const next = new Map(keep ? this.files : []);
        for (const [path, text] of sources) {
            const seen = this.files.get(path);
            next.set(path, seen?.text === text ? seen : { stamp: undefined, text });
        }
        // The compiler sees the entry with the platform's text added, so its own text stays.
        next.set(this.entry, this.files.get(this.entry)!);
        this.files = next;
    }

    /**
     * The entry's text, if a file has another text than when this was last asked. A file that
     * was only touched does not count, and neither does an entry that is gone.
     */
    async edited(): Promise<string | undefined> {
        if (!this.stale(this.stamps())) return undefined;
        const stamps = await this.settled();
        if (stamps.get(this.entry) === undefined) return undefined;
        let changed = false;
        for (const [path, stamp] of stamps) {
            const seen = this.files.get(path)!;
            if (seen.stamp === stamp && stamp !== undefined) continue;
            const text = textOf(path);
            changed ||= text !== seen.text;
            this.files.set(path, { stamp, text });
        }
        return changed ? this.files.get(this.entry)!.text : undefined;
    }

    /** What identifies the text of all the files. */
    version(): string {
        return JSON.stringify([...this.files].map(([path, { text }]) => [path, text]).sort());
    }

    private stamps(): Map<string, string | undefined> {
        return new Map([...this.files.keys()].map((path) => [path, stampOf(path)]));
    }

    private stale(stamps: Map<string, string | undefined>): boolean {
        return [...stamps].some(([path, stamp]) => {
            const seen = this.files.get(path)!;
            return stamp === undefined ? seen.text !== undefined : stamp !== seen.stamp;
        });
    }

    /** Waits until no file changes, and gives files that are missing time to come back. */
    private async settled(): Promise<Map<string, string | undefined>> {
        const deadline = Date.now() + missingMs;
        for (let last = this.stamps(); ;) {
            await sleep(settleMs);
            const now = this.stamps();
            const same = [...now].every(([path, stamp]) => last.get(path) === stamp);
            const missing = [...now].some(
                ([path, stamp]) => stamp === undefined && this.files.get(path)!.text !== undefined,
            );
            if (Date.now() >= deadline || (same && !missing)) return now;
            last = now;
        }
    }
}
