/**
 * The agreed behavior of `borrows [...]` return clauses, one entry per case of
 * `docs/plans/return-borrow-annotations-plan.md` (see its Decisions section).
 *
 * `source` is written in the syntax the plan adds, which does not parse yet. `feature` is what it
 * has to do once stage 2 lands: print `output`, or be refused with `rejects`. `today` is what
 * `withoutBorrows(source)` does now, which shows that a fixture fails for the lack of the clause
 * and for no other reason.
 */
export type Outcome = { output: string } | { rejects: string };
export type ReturnBorrowFixture = {
    name: string;
    source: string;
    feature: Outcome;
    today: Outcome;
};

/** `source` as it is written without labels or `borrows`: every borrowed input is retained. */
export const withoutBorrows = (source: string): string =>
    source
        .split('\n')
        .map((line) => {
            if (!line.includes('::')) return line;
            const [name, type] = line.split('::') as [string, string];
            return `${name}::${type
                // A result that borrows nothing is `own`; with its inputs retained it is `mut`.
                .replace(/own (~\S+) borrows \[\]/g, 'mut $1')
                .replace(/ borrows \[[^\]]*\]/g, '')
                .replace(/\b[a-z]\w*: /g, '')}`;
        })
        .join('\n');

const lines = (...all: string[]) => all.map((line) => `${line}\n`).join('');

const prelude = `fn record(text) {try {print(text)} catch {IoError(_) -> ()}}
`;

/** Its input is only used to set the lens up. */
const open = `${prelude}open :: (db: mut ~Int) => own ~Int borrows []
fn open(mut ~db) ~{
    let n = dup(~db)
    record("open \${dup(~n)}")
    {
        lens stmt <- n + 100
        record("close \${dup(~stmt)}")
    }
}
`;

/** A lens of a part of its input. */
const second = (signature: string) => `${prelude}second :: ${signature}
fn second(mut ~(a, b)) ~b
`;

/** A computed lens whose cleanup writes its input. */
const tracked = (signature: string) => `${prelude}tracked :: ${signature}
fn tracked(mut ~log) ~{
    lens v <- 5
    record("cleanup")
    log := dup(~log) + v
}
`;

/** One input is read during setup, the other is written by the cleanup. */
const session = (signature: string) => `${prelude}session :: ${signature}
fn session(mut ~config, mut ~count) ~{
    let n = dup(~config)
    {
        lens v <- n
        record("session done")
        count := v
    }
}
`;

/** An owned lens goes through a producer that only reads its other input. */
const adopt = (signature: string) => `${prelude}made :: (Int) => own ~Int
fn made(n) ~{
    lens v <- n + 0
    record("made closed")
}
adopt :: ${signature}
fn adopt(own ~h, mut ~config) ~{
    record("config \${dup(~config)}")
    h
}
fn consume(own ~h) {record("consume \${dup(~h)}")}
`;

/** A computed argument, whose cleanup shows when the argument is restored. */
const logged = `${prelude}fn logged(name, mut ~x) ~{
    lens v <- x
    record("restore \${name} \${dup(~v)}")
    x := v
}
`;

const retype = `${logged}made :: (Int) => own ~Int
fn made(n) ~{
    lens v <- n + 0
    record("made closed")
}
retype :: (slot: mut Int/String) => own ~Int borrows []
fn retype(mut ~slot) ~{
    let n = dup(~slot)
    let _ = slot := "was \${n}"
    made(n)
}
`;

const inUse: Outcome = { rejects: 'use-while-borrowed' };

export const returnBorrowFixtures: ReturnBorrowFixture[] = [
    {
        name: 'an independent resource lens leaves its input free',
        source: `${open}{
    let mut db = 1
    {
        let a = ~open(~db)
        db := 2
        let b = ~open(~db)
        db := 3
        record("db \${dup(~db)} a \${dup(~a)} b \${dup(~b)}")
    }
}
`,
        feature: {
            output: lines('open 1', 'open 2', 'db 3 a 101 b 102', 'close 102', 'close 101'),
        },
        today: inUse,
    },
    {
        name: 'a true projection keeps its input',
        source: `${second('(pair: mut ~(Int, Int)) => mut ~Int borrows [pair]')}{
    let mut p = (1, 2)
    {
        let m = ~second(~p)
        m := 7
        ()
    }
    record("p \${dup(~p)}")
}
`,
        feature: { output: lines('p (1, 7)') },
        today: { output: lines('p (1, 7)') },
    },
    {
        name: 'a true projection blocks its input while it lives',
        source: `${second('(pair: mut ~(Int, Int)) => mut ~Int borrows [pair]')}{
    let mut p = (1, 2)
    let m = ~second(~p)
    record("\${dup(~p)} \${dup(~m)}")
}
`,
        feature: inUse,
        today: inUse,
    },
    {
        name: 'a projection cannot claim to borrow nothing',
        source: `${second('(pair: mut ~(Int, Int)) => own ~Int borrows []')}0
`,
        feature: { rejects: 'unlisted-borrow' },
        today: { output: '' },
    },
    {
        name: 'a cleanup that captures an input keeps it',
        source: `${tracked('(log: mut ~Int) => mut ~Int borrows [log]')}{
    let mut log = 0
    {
        let t = ~tracked(~log)
        record("held \${dup(~t)}")
    }
    record("log \${dup(~log)}")
}
`,
        feature: { output: lines('held 5', 'cleanup', 'log 5') },
        today: { output: lines('held 5', 'cleanup', 'log 5') },
    },
    {
        name: 'a cleanup that captures an input cannot claim to borrow nothing',
        source: `${tracked('(log: mut ~Int) => own ~Int borrows []')}0
`,
        feature: { rejects: 'unlisted-borrow' },
        today: { output: '' },
    },
    {
        name: 'a cleanup inside a tuple of lenses is not hidden',
        source: `${prelude}both :: (log: mut ~Int, other: mut ~Int) => mut ~(Int, Int) borrows [other]
fn both(mut ~log, mut ~other) ~(
    {
        lens v <- 5
        log := v
    },
    other,
)
0
`,
        feature: { rejects: 'unlisted-borrow' },
        today: { output: '' },
    },
    {
        name: 'of two inputs only the retained one stays borrowed',
        source: `${session('(config: mut ~Int, count: mut ~Int) => mut ~Int borrows [count]')}{
    let mut config = 1
    let mut count = 0
    {
        let s = ~session(~config, ~count)
        config := 2
        record("config \${dup(~config)} s \${dup(~s)}")
    }
    record("count \${dup(~count)}")
}
`,
        feature: { output: lines('config 2 s 1', 'session done', 'count 1') },
        today: inUse,
    },
    {
        name: 'of two inputs the retained one is blocked',
        source: `${session('(config: mut ~Int, count: mut ~Int) => mut ~Int borrows [count]')}{
    let mut config = 1
    let mut count = 0
    let s = ~session(~config, ~count)
    record("\${dup(~count)} \${dup(~s)}")
}
`,
        feature: inUse,
        today: inUse,
    },
    {
        name: 'an owned lens moves through and stays movable',
        source: `${adopt('(handle: own ~Int, config: mut ~Int) => own ~Int borrows []')}{
    let mut config = 1
    {
        let h = ~made(7)
        let s = ~adopt(~h, ~config)
        config := 2
        consume(~s)
        record("after \${dup(~config)}")
    }
}
`,
        feature: {
            output: lines('config 1', 'consume 7', 'made closed', 'after 2'),
        },
        today: inUse,
    },
    {
        name: 'a moved owned parameter cannot be listed',
        source: `${adopt('(handle: own ~Int, config: mut ~Int) => mut ~Int borrows [handle]')}0
`,
        feature: { rejects: 'invalid-borrows' },
        today: { output: '' },
    },
    {
        name: 'an indirect call releases as its type says',
        source: `${open}use :: ((mut ~Int) => own ~Int borrows [], mut ~Int) => ()
fn use(make, mut ~db) {
    let s = ~make(~db)
    db := 9
    record("db \${dup(~db)} s \${dup(~s)}")
}
{
    let mut db = 1
    use(open, ~db)
}
`,
        feature: { output: lines('open 1', 'db 9 s 101', 'close 101') },
        today: inUse,
    },
    {
        name: 'a function with another contract does not fit a callback',
        source: `${open}use :: ((mut ~Int) => mut ~Int, mut ~Int) => ()
fn use(make, mut ~db) {
    let s = ~make(~db)
    record("s \${dup(~s)}")
}
{
    let mut db = 1
    use(open, ~db)
}
`,
        feature: { rejects: 'borrow-contract-mismatch' },
        today: { output: lines('open 1', 's 101', 'close 101') },
    },
    {
        name: 'a wrapper restates the retaining contract',
        source: `${open}held :: (mut ~Int) => mut ~Int
fn held(mut ~db) ~open(~db)
use :: ((mut ~Int) => mut ~Int, mut ~Int) => ()
fn use(make, mut ~db) {
    let s = ~make(~db)
    record("s \${dup(~s)}")
}
{
    let mut db = 1
    use(held, ~db)
}
`,
        feature: { output: lines('open 1', 's 101', 'close 101') },
        today: { output: lines('open 1', 's 101', 'close 101') },
    },
    {
        name: 'a computed argument that changes type is restored at return',
        source: `${retype}{
    let mut d = 1
    {
        let s = ~retype(~logged("d", ~d))
        record("d \${dup(~d)} s \${dup(~s)}")
    }
}
`,
        feature: { output: lines('restore d was 1', 'd was 1 s 1', 'made closed') },
        today: inUse,
    },
    {
        name: 'released and retained computed arguments end at their own times',
        source: `${logged}mix :: (a: mut ~Int, b: mut ~Int, c: mut ~Int) => mut ~Int borrows [b]
fn mix(mut ~a, mut ~b, mut ~c) ~b
{
    let mut a = 1
    let mut b = 2
    let mut c = 3
    {
        let m = ~mix(~logged("a", ~a), ~logged("b", ~b), ~logged("c", ~c))
        record("held \${dup(~m)}")
    }
    record("done")
}
`,
        feature: {
            output: lines('restore c 3', 'restore a 1', 'held 2', 'restore b 2', 'done'),
        },
        today: {
            output: lines('held 2', 'restore c 3', 'restore b 2', 'restore a 1', 'done'),
        },
    },
];
