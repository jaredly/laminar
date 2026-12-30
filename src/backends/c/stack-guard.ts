/**
 * The message for stack exhaustion in a compiled C program. A second translation unit beside the
 * program, so its POSIX headers take no names from the program's, linked only into executables
 * whose `main` is the program's own or the default platform's: a library or another host must not
 * take process-wide handlers.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stackExhaustionExitStatus, stackExhaustionMessage } from '@/src/resource-limits.ts';

/**
 * A fault is stack exhaustion only if its address is about the stack limit below where `main`
 * started; anything else dies as it would have. The distance may be short of the limit by the
 * arguments and environment (at most a quarter of it), which lie above `main`. Only the main
 * thread has a stack for the handler, and compiled programs recurse on no other.
 */
export const stackGuardSource = `#define _XOPEN_SOURCE 700
#define _DARWIN_C_SOURCE
#if defined(__unix__) || defined(__APPLE__)
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/resource.h>
#include <unistd.h>

static uintptr_t lm_stack_base;
static uintptr_t lm_stack_limit;
static _Alignas(16) unsigned char lm_signal_stack[65536];

static void lm_stack_fault(int number, siginfo_t *info, void *context) {
    (void)context;
    uintptr_t address = (uintptr_t)info->si_addr;
    uintptr_t depth = lm_stack_base - address;
    if (info->si_code > 0 && address < lm_stack_base &&
        depth >= lm_stack_limit - lm_stack_limit / 4 - 65536 && depth <= lm_stack_limit + 1048576) {
        static const char message[] = "${stackExhaustionMessage}\\n";
        ssize_t written = write(2, message, sizeof message - 1);
        (void)written;
        fflush(stdout);
        _exit(${stackExhaustionExitStatus});
    }
    /* Not ours: the fault happens again, or the signal is sent again, with no handler. */
    signal(number, SIG_DFL);
    if (info->si_code <= 0) raise(number);
}

/* Takes a signal only from nobody: a sanitizer or a debugger's runtime keeps its own handler. */
static void lm_take_signal(int number) {
    struct sigaction old, action = {0};
    if (sigaction(number, NULL, &old) != 0) return;
    if ((old.sa_flags & SA_SIGINFO) || old.sa_handler != SIG_DFL) return;
    action.sa_sigaction = lm_stack_fault;
    action.sa_flags = SA_SIGINFO | SA_ONSTACK;
    sigemptyset(&action.sa_mask);
    sigaction(number, &action, NULL);
}

__attribute__((constructor)) static void lm_watch_stack(void) {
    char here;
    struct rlimit limit;
    stack_t stack = {0};
    if (getrlimit(RLIMIT_STACK, &limit) != 0 || limit.rlim_cur == RLIM_INFINITY) return;
    lm_stack_base = (uintptr_t)&here;
    lm_stack_limit = (uintptr_t)limit.rlim_cur;
    stack.ss_sp = lm_signal_stack;
    stack.ss_size = sizeof lm_signal_stack;
    if (sigaltstack(&stack, NULL) != 0) return;
    lm_take_signal(SIGSEGV);
    lm_take_signal(SIGBUS);
}
#else
typedef int lm_no_stack_guard;
#endif
`;

const fileName = 'stack-guard.c';

/** What a build's cache key holds for the guard, which is not part of the program's source. */
export const stackGuardFingerprint = `stack-guard=${createHash('sha256').update(stackGuardSource).digest('hex')}`;

/** Writes the guard into a build's directory, returning the path to compile with the program. */
export function writeStackGuard(directory: string): string {
    const path = join(directory, fileName);
    writeFileSync(path, stackGuardSource);
    return path;
}
