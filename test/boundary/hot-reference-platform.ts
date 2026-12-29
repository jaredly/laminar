// The platform of `hot-reference.test.ts` (ABI 3), with a C and a Go host. The hosts keep values
// and functions of the program while versions of it replace each other. Each line of input is a
// command, whose answers are the same on both.

const MODULE = `type Desk = {}
impl Desk {
    type Banner = {title: String, lines: List(String)}
    // A function that no host sees, of a type that the application may use too.
    // The platform never calls the other one, so the record of its type says of no call how it is.
    type opaque Lock = {turn: (Int) ={![]}> Float, spare: (Bool) ={![]}> Int}
    // Gives a function of the host's that adds.
    hosted bonus :: (Int) => (Int) ={![]}> Int
    // Ends the call, unless the number is positive.
    hosted check :: (Int) => Int
    // Calls the function, names the banner after what it gives, and gives the old banner.
    hosted edit :: (mut ~Banner, (Int) ={![]}> Int) ={[Full(Int)], ![]}> Banner
    lock :: ((Int) ={![]}> Float) => Lock
    fn lock(turn) { Lock.{turn: turn, spare: fn (b) { if b { 1 } else { 0 } }} }
    turn :: (Lock, Int) => Float
    fn turn(lock, n) { lock.turn(n) }
}
`;

const CONTRACT = `platform "local:desk"
requires {
    type State
    init :: ((Int) ={![]}> Int) ={![]}> mut State
    step :: (mut ~State, String) ={![]}> String
    make :: (Int) ={![]}> (mut ~State) ={![]}> ()
    apply :: (mut ~State, (mut ~State) ={![]}> ()) ={![]}> String
    banner :: () ={![]}> Desk.Banner
    read :: (Desk.Banner) ={![]}> String
    pairs :: () ={![]}> (mut ~(String, Int)) ={![]}> ()
    lock :: () ={![]}> Desk.Lock
    edit :: () ={![]}> String
}
exposes [Desk]
`;

const ENTRY = `platformStart :: () ={![]}> mut State
fn platformStart() { init(Desk.bonus(5)) }
platformStep :: (mut ~State, String) ={![]}> String
fn platformStep(mut ~state, line) { step(~state, line) }
platformMake :: (Int) ={![]}> (mut ~State) ={![]}> ()
fn platformMake(n) { make(n) }
platformApply :: (mut ~State, (mut ~State) ={![]}> ()) ={![]}> String
fn platformApply(mut ~state, f) { apply(~state, f) }
platformBanner :: () ={![]}> Desk.Banner
fn platformBanner() { banner() }
platformRead :: (Desk.Banner) ={![]}> String
fn platformRead(b) { read(b) }
platformPairs :: () ={![]}> (mut ~(String, Int)) ={![]}> ()
fn platformPairs() { pairs() }
platformLock :: () ={![]}> Desk.Lock
fn platformLock() { lock() }
platformTurn :: (Desk.Lock, Int) ={![]}> Float
fn platformTurn(l, n) { Desk.turn(l, n) }
platformEdit :: () ={![]}> String
fn platformEdit() { edit() }

()
`;

const adapter = { abiVersion: 3, entryPolicy: 'repeatable' };
const MANIFEST = {
    schemaVersion: 2,
    id: 'local:desk',
    modules: ['Desk'],
    entries: [
        'Start',
        'Step',
        'Make',
        'Apply',
        'Banner',
        'Read',
        'Pairs',
        'Lock',
        'Turn',
        'Edit',
    ].map((name) => `platform${name}`),
    linkImports: ['Desk'],
    adapters: { 'c-native': adapter, 'go-native': adapter },
};

const C_HOST = String.raw`#include "./laminar_generated/bindings.h"
/* Only to see that nothing is left. */
#include "bindings_internal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef lm_Fn_ref_State_to_Unit Handler;

static lm_instance *instance;

static void must(lm_status status, lm_failure failure) {
    if (status == LM_STATUS_OK) return;
    printf("failed %s %s\n", failure.code, failure.message);
    fflush(stdout);
    exit(lm_destroy(instance) == LM_STATUS_OK ? 3 : 4);
}
static void begin(void) { if (lm_begin(instance) != LM_STATUS_OK) abort(); }
static void end(void) { if (lm_end(instance) != LM_STATUS_OK) abort(); }

static long adders = 0;
static lm_status add(void *context, int64_t n, lm_Fn_Int_to_Int_outcome *out) {
    out->as.ok.value = n + *(int64_t *)context;
    return LM_STATUS_OK;
}
static void forget(void *context) { adders--; free(context); }
static lm_status desk_bonus(void *context, int64_t by, lm_desk_bonus_outcome *out) {
    (void)context;
    int64_t *own = malloc(sizeof *own);
    if (!own) abort();
    *own = by;
    adders++;
    out->as.ok.value = lm_Fn_Int_to_Int_make(add, own, forget);
    return LM_STATUS_OK;
}
static lm_status desk_check(void *context, int64_t n, lm_desk_check_outcome *out) {
    (void)context;
    if (n <= 0) {
        out->as.failure = (lm_failure){"panic", "out of range"};
        return LM_STATUS_FATAL;
    }
    out->as.ok.value = n;
    return LM_STATUS_OK;
}

static lm_status desk_edit(void *context, lm_Desk_Banner *banner, lm_Fn_Int_to_Int f,
    lm_desk_edit_outcome *out) {
    (void)context;
    lm_Fn_Int_to_Int_outcome called;
    if (lm_Fn_Int_to_Int_call(instance, f, 1, &called) != LM_STATUS_OK) abort();
    int64_t n = called.as.ok.value;
    if (n > 50) {
        out->as.declared.error = lm_Union_Full_Int_make_Full(n);
        return LM_STATUS_DECLARED_ERROR;
    }
    char text[32];
    int length = snprintf(text, sizeof text, "%lld", (long long)n);
    out->as.ok.value = lm_Desk_Banner_share(*banner);
    lm_Desk_Banner next = lm_Desk_Banner_dup(*banner);
    lm_String *title = lm_Desk_Banner_at_title(&next);
    lm_String_drop(*title);
    *title = lm_String_make(text, (size_t)length);
    lm_Desk_Banner_drop(*banner);
    *banner = next;
    return LM_STATUS_OK;
}

/* Prints a text of the program's, and ends the hold on it. */
static void say(lm_String text) {
    printf("%.*s\n", (int)lm_String_length(text), lm_String_bytes(text));
    begin();
    lm_String_drop(text);
    end();
}
static lm_String text_of(const char *text) {
    begin();
    lm_String made = lm_String_make(text, strlen(text));
    end();
    return made;
}
static void step(lm_State *state, const char *text) {
    lm_String line = text_of(text);
    lm_platform_step_outcome out;
    must(platform_step(instance, state, line, &out), out.as.failure);
    say(out.as.ok.value);
    begin();
    lm_String_drop(line);
    end();
}
static void call(Handler f, lm_State *state) {
    lm_Fn_ref_State_to_Unit_outcome out;
    must(lm_Fn_ref_State_to_Unit_call(instance, f, state, &out), out.as.failure);
}

int main(void) {
    lm_host host = {.desk_bonus = desk_bonus, .desk_check = desk_check, .desk_edit = desk_edit};
    if (lm_create(&host, &instance, NULL) != LM_STATUS_OK) return 5;
    lm_platform_start_outcome started;
    must(platform_start(instance, &started), started.as.failure);
    lm_State state = started.as.ok.value;
    /* What the first version made, and is kept to the end. */
    lm_platform_banner_outcome kept;
    must(platform_banner(instance, &kept), kept.as.failure);
    lm_platform_pairs_outcome pairs;
    must(platform_pairs(instance, &pairs), pairs.as.failure);
    lm_platform_lock_outcome lock;
    must(platform_lock(instance, &lock), lock.as.failure);
    Handler handlers[32];
    int made = 0;
    char line[256];
    for (;;) {
        puts("?");
        fflush(stdout);
        if (!fgets(line, sizeof line, stdin)) return 6;
        line[strcspn(line, "\n")] = 0;
        char *rest = strchr(line, ' ');
        rest = rest ? rest + 1 : line + strlen(line);
        int n = atoi(rest);
        if (!line[0]) break;
        switch (line[0]) {
        case 's': step(&state, rest); break;
        case 'm': {
            lm_platform_make_outcome out;
            must(platform_make(instance, n, &out), out.as.failure);
            handlers[made++] = out.as.ok.value;
            printf("handler %d\n", made - 1);
            break;
        }
        case 'c': /* The host calls it, and one more hold on it. */
            call(handlers[n], &state);
            begin();
            Handler shared = lm_Fn_ref_State_to_Unit_share(handlers[n]);
            end();
            call(shared, &state);
            begin();
            lm_Fn_ref_State_to_Unit_drop(shared);
            end();
            step(&state, "called");
            break;
        case 'a': { /* The program calls it. */
            lm_platform_apply_outcome out;
            must(platform_apply(instance, &state, handlers[n], &out), out.as.failure);
            say(out.as.ok.value);
            break;
        }
        case 'b': { /* A constant of the first version, and one of this. */
            lm_platform_banner_outcome fresh;
            must(platform_banner(instance, &fresh), fresh.as.failure);
            begin();
            lm_Desk_Banner copy = lm_Desk_Banner_dup(kept.as.ok.value);
            lm_Desk_Banner both[] = {
                kept.as.ok.value, lm_Desk_Banner_share(kept.as.ok.value), copy, fresh.as.ok.value};
            end();
            for (int k = 0; k < 4; k++) {
                lm_platform_read_outcome out;
                must(platform_read(instance, both[k], &out), out.as.failure);
                say(out.as.ok.value);
            }
            begin();
            for (int k = 1; k < 4; k++) lm_Desk_Banner_drop(both[k]);
            end();
            break;
        }
        case 'p': {
            lm_Fn_ref_Tuple_String_Int_to_Unit_outcome out;
            begin();
            lm_Tuple_String_Int pair = {lm_String_make("p", 1), 1};
            end();
            must(lm_Fn_ref_Tuple_String_Int_to_Unit_call(instance, pairs.as.ok.value, &pair, &out),
                out.as.failure);
            printf("%lld ", (long long)pair.item1);
            say(pair.item0);
            break;
        }
        case 'e': {
            lm_platform_edit_outcome out;
            must(platform_edit(instance, &out), out.as.failure);
            say(out.as.ok.value);
            break;
        }
        case 'l': {
            lm_platform_turn_outcome out;
            must(platform_turn(instance, lock.as.ok.value, n, &out), out.as.failure);
            printf("%.2f\n", out.as.ok.value);
            break;
        }
        }
    }
    begin();
    lm_State_drop(state);
    lm_Desk_Banner_drop(kept.as.ok.value);
    lm_Fn_ref_Tuple_String_Int_to_Unit_drop(pairs.as.ok.value);
    lm_Desk_Lock_drop(lock.as.ok.value);
    for (int k = 0; k < made; k++) lm_Fn_ref_State_to_Unit_drop(handlers[k]);
    end();
    /* With the pool off, each value is an allocation of its own. */
    int clean = adders == 0 && (LM_POOLED || !instance->allocations);
    puts(clean ? "ended" : "left something");
    return lm_destroy(instance) == LM_STATUS_OK ? 0 : 7;
}
`;

const GO_HOST = String.raw`package main

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
	"strings"

	"desk/laminar_generated/bindings"
)

type host struct{ instance *bindings.Instance }

func (h *host) DeskBonus(by int64) bindings.LmDeskBonusOutcome {
	return bindings.LmDeskBonusOutcome{Value: bindings.Fn_Int_to_Int_make(h.instance,
		func(n int64) bindings.Fn_Int_to_Int_outcome {
			return bindings.Fn_Int_to_Int_outcome{Value: n + by}
		})}
}
func (h *host) DeskCheck(n int64) bindings.LmDeskCheckOutcome {
	if n <= 0 {
		return bindings.LmDeskCheckOutcome{Status: bindings.StatusFatal,
			Failure: &bindings.Fatal{Code: "panic", Message: "out of range"}}
	}
	return bindings.LmDeskCheckOutcome{Value: n}
}

func (h *host) DeskEdit(banner *bindings.Desk_Banner, f bindings.Fn_Int_to_Int) bindings.LmDeskEditOutcome {
	called := bindings.Fn_Int_to_Int_call(h.instance, f, 1)
	must(called.Failure)
	if called.Value > 50 {
		return bindings.LmDeskEditOutcome{Status: bindings.StatusDeclaredError,
			Error: bindings.Union_Full_Int_make_Full(called.Value)}
	}
	old := *banner
	*banner = bindings.Desk_Banner_dup(old)
	*bindings.Desk_Banner_at_title(banner) = strconv.FormatInt(called.Value, 10)
	return bindings.LmDeskEditOutcome{Value: old}
}

func must(failure *bindings.Fatal) {
	if failure != nil {
		fmt.Println("failed", failure.Code, failure.Message)
		os.Exit(3)
	}
}

func main() {
	h := &host{}
	instance, failure := bindings.New(h)
	must(failure)
	h.instance = instance
	started := instance.PlatformStart()
	must(started.Failure)
	state := started.Value
	kept, pairs, lock := instance.PlatformBanner(), instance.PlatformPairs(), instance.PlatformLock()
	must(kept.Failure)
	must(pairs.Failure)
	must(lock.Failure)
	handlers := []bindings.Fn_ref_State_to_Unit{}
	step := func(line string) {
		out := instance.PlatformStep(&state, line)
		must(out.Failure)
		fmt.Println(out.Value)
	}
	lines := bufio.NewScanner(os.Stdin)
	for {
		fmt.Println("?")
		if !lines.Scan() {
			os.Exit(6)
		}
		command, rest, _ := strings.Cut(lines.Text(), " ")
		n, _ := strconv.Atoi(rest)
		switch command {
		case "":
			fmt.Println("ended")
			must(instance.Destroy())
			return
		case "s":
			step(rest)
		case "m":
			out := instance.PlatformMake(int64(n))
			must(out.Failure)
			handlers = append(handlers, out.Value)
			fmt.Println("handler", len(handlers)-1)
		case "c":
			for range 2 {
				must(bindings.Fn_ref_State_to_Unit_call(instance, handlers[n], &state).Failure)
			}
			step("called")
		case "a":
			out := instance.PlatformApply(&state, handlers[n])
			must(out.Failure)
			fmt.Println(out.Value)
		case "b":
			fresh := instance.PlatformBanner()
			must(fresh.Failure)
			dup := bindings.Desk_Banner_dup(kept.Value)
			for _, banner := range []bindings.Desk_Banner{kept.Value, kept.Value, dup, fresh.Value} {
				out := instance.PlatformRead(banner)
				must(out.Failure)
				fmt.Println(out.Value)
			}
		case "p":
			pair := bindings.Tuple_String_Int_make("p", 1)
			must(bindings.Fn_ref_Tuple_String_Int_to_Unit_call(instance, pairs.Value, &pair).Failure)
			fmt.Println(pair.Item1, pair.Item0)
		case "e":
			out := instance.PlatformEdit()
			must(out.Failure)
			fmt.Println(out.Value)
		case "l":
			out := instance.PlatformTurn(lock.Value, int64(n))
			must(out.Failure)
			fmt.Printf("%.2f\n", out.Value)
		}
	}
}
`;

/** The files of the platform's package. */
export const DESK: Readonly<Record<string, string>> = {
    'platform.lm': CONTRACT,
    'platform.json': JSON.stringify(MANIFEST),
    'Desk.lm': MODULE,
    'entry.lm': ENTRY,
    'host/c/main.c': C_HOST,
    'host/go/main.go': GO_HOST,
    'host/go/go.mod': 'module desk\n\ngo 1.24\n',
    'host/go/go.sum': '',
};

/** What an application does after its header, by the name of each part that a test changes. */
const parts = {
    /** What the functions and constants of this version say. */
    mark: 'A',
    by: '1',
    /** The names of the banner's lines, which come from a constant. */
    names: '["one"]',
    /** Another field of the state, with its type and its first value. */
    field: '',
    first: '',
    /** The function that a host keeps in an opaque type. */
    turn: 'fn (x) { 4.25 }',
    /** What the function that the host lends a pair does with it. */
    pair: `match ~p {
            (name, n) -> {
                name := "\${dup(~name)}A"
                n := n + 1
                ()
            }
        }`,
    /** More definitions, and what `step` calls of them. */
    more: '',
    use: '""',
};
export type Parts = Partial<typeof parts>;

/** An application whose state holds text, a list and a function of the host's. */
export const desk = (changed: Parts = {}): string => {
    const { mark, by, names, field, first, turn, pair, more, use } = { ...parts, ...changed };
    return `app { pf: platform "./desk" }

type State = {count: Int, log: List(String), bonus: (Int) ={![]}> Int${field}}

const names = ${names}

text :: (List(String)) => String
fn text(xs) { match xs { [] -> ""; [x, ...r] -> "\${x};\${text(r)}" } }
note :: (mut ~State, String) => ()
fn note(mut ~s, line) {
    s.log := ["${mark}\${line}", ...s.log]
    ()
}
${more}
init :: ((Int) ={![]}> Int) ={![]}> mut State
fn init(bonus) { dup(State.{count: 0, log: [], bonus: bonus${first}}) }
step :: (mut ~State, String) ={![]}> String
fn step(mut ~s, line) {
    s.count := s.count + ${by}
    if line == "fail" {
        s.count := dup(Desk.check(0))
        ()
    } else { () }
    if line == "bonus" {
        let bonus = dup(~s.bonus)
        s.count := dup(bonus(dup(~s.count)))
        ()
    } else { note(~s, line) }
    "${mark} \${dup(~s.count)} \${text(dup(~s.log))}\${${use}}"
}
// The function keeps a list, and calls a definition that an edit replaces.
make :: (Int) ={![]}> (mut ~State) ={![]}> ()
fn make(n) {
    let held = ["${mark}\${n}", "x"]
    fn (mut ~s) {
        s.count := s.count + Desk.check(n)
        note(~s, text(held))
    }
}
apply :: (mut ~State, (mut ~State) ={![]}> ()) ={![]}> String
fn apply(mut ~s, f) {
    f(~s)
    f(~s)
    "${mark} \${dup(~s.count)} \${text(dup(~s.log))}"
}
banner :: () ={![]}> Desk.Banner
fn banner() { Desk.Banner.{title: "${mark}", lines: names} }
read :: (Desk.Banner) ={![]}> String
fn read(b) { "${mark} reads \${b.title} \${text(b.lines)}" }
pairs :: () ={![]}> (mut ~(String, Int)) ={![]}> ()
fn pairs() {
    fn (mut ~p) {
        ${pair}
    }
}
lock :: () ={![]}> Desk.Lock
fn lock() { Desk.lock(${turn}) }
// The host calls a function of this version from an operation, and may throw.
edit :: () ={![]}> String
fn edit() {
    let mut b = dup(banner())
    try {
        let old = Desk.edit(~b, fn (x) { x + ${by} })
        "${mark} \${old.title} \${dup(~b.title)}"
    } catch { Full(n) -> "${mark} full \${n}" }
}
`;
};
