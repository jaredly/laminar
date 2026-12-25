/**
 * The allocator behind a platform's instances, written into the generated host bindings.
 *
 * Most values a program makes are a few words long and die young, so an instance keeps the
 * small blocks it has freed, by size, and hands them out again. New ones are cut from chunks.
 * A chunk is a tracked allocation (`lm_runtime_alloc`), so destroying an instance frees every
 * block, wherever a failed entry left it. A larger block is a tracked allocation of its own.
 *
 * The pool takes no lock and a block does not say whose it is. Laminar values are made and
 * dropped only while an entry of their instance runs: `lm_enter` admits one entry at a time,
 * and the entry makes its instance current on its thread until it ends. Constants are built
 * when no instance is current, and never come here.
 *
 * A block starts with a word whose low byte is its size in words, or zero if it is not from
 * the pool. The rest of that word is the caller's, and must be zero again when it is freed.
 *
 * Freed blocks are kept for their size until the instance is destroyed. Under AddressSanitizer
 * the pool is off, so that it sees every value as an allocation of its own. Defining
 * `LM_POOLED` as 1 or 0 decides it instead.
 */

/** The largest pooled block, in 8-byte words with its header. */
const poolWords = 16;

/** What an instance holds. */
export const poolTypes: readonly string[] = [
    '#ifndef LM_POOLED',
    '#if defined(__SANITIZE_ADDRESS__)',
    '#define LM_POOLED 0',
    '#elif defined(__has_feature)',
    '#if __has_feature(address_sanitizer)',
    '#define LM_POOLED 0',
    '#endif',
    '#endif',
    '#endif',
    '#ifndef LM_POOLED',
    '#define LM_POOLED 1',
    '#endif',
    `enum { LM_POOL_WORDS = ${poolWords} };`,
    'typedef struct lm_free_block { struct lm_free_block *next; } lm_free_block;',
    'typedef struct {',
    '    /* Freed blocks, by their size in words. */',
    '    lm_free_block *freed[LM_POOL_WORDS + 1];',
    '    /* What is left of the newest chunk. */',
    '    char *at;',
    '    size_t left;',
    '    size_t chunk;',
    '} lm_pool;',
    '',
];

/** Inline, as most calls ask for a size known when the program is compiled. */
export const poolFunctions: readonly string[] = [
    'void *lm_pool_grow(lm_pool *pool, size_t size);',
    'static inline void *lm_block_new(size_t size) {',
    '    lm_instance *instance = lm_current_instance;',
    '    uint64_t *block;',
    '    if (LM_POOLED && size <= LM_POOL_WORDS * sizeof *block && instance) {',
    '        size_t words = (size + sizeof *block - 1) / sizeof *block;',
    '        lm_pool *pool = &instance->pool;',
    '        lm_free_block *freed = pool->freed[words];',
    '        size = words * sizeof *block;',
    '        if (freed) {',
    '            pool->freed[words] = freed->next;',
    '            block = (void *)freed;',
    '        } else if (size <= pool->left) {',
    '            block = (void *)pool->at;',
    '            pool->at += size;',
    '            pool->left -= size;',
    '        } else block = lm_pool_grow(pool, size);',
    '        if (block) *block = words;',
    '        return block;',
    '    }',
    '    block = lm_runtime_alloc(size);',
    '    if (block) *block = 0;',
    '    return block;',
    '}',
    'static inline void lm_block_free(uint64_t *block) {',
    '    uint64_t words = *block;',
    '    if (!words) {',
    '        lm_runtime_free(block);',
    '        return;',
    '    }',
    '    lm_pool *pool = &lm_current_instance->pool;',
    '    lm_free_block *freed = (void *)block;',
    '    freed->next = pool->freed[words];',
    '    pool->freed[words] = freed;',
    '}',
];

/** Starts a chunk, and cuts the first block from it. What was left of the last one is lost. */
export const poolGrow: readonly string[] = [
    'void *lm_pool_grow(lm_pool *pool, size_t size) {',
    '    /* Chunks double, so a small program stays small. */',
    '    size_t chunk = pool->chunk ? pool->chunk : 4096;',
    '    char *block = lm_runtime_alloc(chunk);',
    '    if (!block) return NULL;',
    '    pool->chunk = chunk < 1048576 ? chunk * 2 : chunk;',
    '    pool->at = block + size;',
    '    pool->left = chunk - size;',
    '    return block;',
    '}',
];
