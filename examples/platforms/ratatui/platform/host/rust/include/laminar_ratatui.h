/* C ABI of the laminar_ratatui static library. Keep in step with src/lib.rs.
 *
 * A frame is built in postorder on a stack inside the terminal. Leaf calls push one widget,
 * rt_block replaces the top widget, and rt_split replaces the top `count` widgets. rt_draw then
 * takes the one widget left. Nothing built here is owned by the caller, and every argument is
 * copied before the call returns. After an error or a Rust panic, building calls do nothing and
 * rt_draw reports the first problem. */
#ifndef LAMINAR_RATATUI_H
#define LAMINAR_RATATUI_H
#include <stddef.h>
#include <stdint.h>

typedef struct rt_terminal rt_terminal;
typedef struct { const uint8_t *data; size_t length; } rt_str;

enum { RT_DEFAULT, RT_BLACK, RT_RED, RT_GREEN, RT_YELLOW, RT_BLUE, RT_MAGENTA, RT_CYAN, RT_GRAY,
       RT_WHITE, RT_RGB };
typedef struct { uint8_t kind, r, g, b; } rt_color;
typedef struct { rt_color fg, bg; uint8_t bold, reversed; } rt_style;

enum { RT_LENGTH, RT_PERCENT, RT_MIN, RT_FILL };
typedef struct { uint32_t kind, value; } rt_size;

enum { RT_ERROR = -1, RT_KEY, RT_TICK, RT_RESIZE, RT_CLOSED, RT_INTERRUPTED };
/* `key` is valid until the next rt_next. */
typedef struct { rt_str key; uint32_t width, height; } rt_event;

/* Take over the terminal; or, when `headless` is not NULL ("80x24"), read scripted events from
 * stdin and print each frame as text. NULL on failure, after printing the reason to stderr. */
rt_terminal *rt_open(const char *headless);
/* Restore the terminal. */
void rt_close(rt_terminal *terminal);
int32_t rt_next(rt_terminal *terminal, uint32_t tick_ms, rt_event *out);
rt_str rt_error(const rt_terminal *terminal);

void rt_text(rt_terminal *terminal, rt_style style, rt_str text);
void rt_gauge(rt_terminal *terminal, rt_style style, double ratio, rt_str label);
void rt_sparkline(rt_terminal *terminal, rt_style style, const uint32_t *data, size_t count);
/* rt_string adds to a pending list, which rt_items or rt_table_row takes. */
void rt_string(rt_terminal *terminal, rt_str text);
void rt_items(rt_terminal *terminal, int64_t selected, rt_style selected_style);
/* The first pending row is the table's header. */
void rt_table_row(rt_terminal *terminal);
void rt_table(rt_terminal *terminal, const rt_size *columns, size_t count);
void rt_block(rt_terminal *terminal, rt_style style, rt_str title);
void rt_split(rt_terminal *terminal, int32_t vertical, const rt_size *sizes, size_t count);
/* 0 on success, -1 on failure. */
int32_t rt_draw(rt_terminal *terminal);

#endif
