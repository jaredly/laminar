/* C host for local:ratatui: a thin shim between Laminar's generated bindings and the C ABI of the
 * Rust library in host/rust.
 *
 * host_draw walks the widget tree once and replays it into the library in postorder. The bindings
 * lend the tree for the call and the library copies what it needs, so nothing here owns memory
 * except the short-lived arrays of sizes. */
#include "bindings.h"

#include <laminar_ratatui.h>
#include <stdio.h>
#include <stdlib.h>

/* Generated wire-record field names (hex of the UTF-8 field name). */
#define FIELD_bg f_6267
#define FIELD_bold f_626f6c64
#define FIELD_fg f_6667
#define FIELD_reversed f_7265766572736564
#define FIELD_child f_6368696c64
#define FIELD_size f_73697a65

/* The nested types have no readable aliases, so derive them from the widget instead of naming
 * them by fingerprint. Union members are cN by case order (alphabetical), as in bindings.h. */
typedef lm_draw_arg0 widget;
#define CASE_Block as.c1
#define CASE_Column as.c2
#define CASE_Gauge as.c3
#define CASE_Items as.c4
#define CASE_Row as.c5
#define CASE_Sparkline as.c6
#define CASE_Table as.c7
#define CASE_Text as.c8
typedef __typeof__(((widget *)0)->CASE_Text.v0) style;
typedef __typeof__(((style *)0)->FIELD_fg) color;
typedef __typeof__(((widget *)0)->CASE_Row.v0) cell_list;
typedef __typeof__(((widget *)0)->CASE_Items.v0) string_list;
typedef __typeof__(((widget *)0)->CASE_Table.v2) size_list;
typedef __typeof__(*((size_list *)0)->data) size;

typedef struct {
    rt_terminal *terminal;
    int interrupted;
} host_state;

static rt_str to_str(lm_view text) { return (rt_str){text.data, (size_t)text.length}; }

static rt_color to_color(color value) {
    /* Black, Blue, Cyan, Default, Gray, Green, Magenta, Red, Rgb, White, Yellow */
    static const uint8_t kinds[] = {RT_DEFAULT, RT_BLACK, RT_BLUE, RT_CYAN, RT_DEFAULT, RT_GRAY,
                                    RT_GREEN, RT_MAGENTA, RT_RED, RT_RGB, RT_WHITE, RT_YELLOW};
    rt_color out = {.kind = kinds[value.tag]};
    if (out.kind == RT_RGB) {
        out.r = value.as.c9.v0;
        out.g = value.as.c9.v1;
        out.b = value.as.c9.v2;
    }
    return out;
}

static rt_style to_style(style value) {
    return (rt_style){to_color(value.FIELD_fg), to_color(value.FIELD_bg), value.FIELD_bold,
                      value.FIELD_reversed};
}

static rt_size to_size(size value) {
    /* Fill, Length, Min, Percent; every case holds one uint32_t. */
    static const uint32_t kinds[] = {RT_FILL, RT_FILL, RT_LENGTH, RT_MIN, RT_PERCENT};
    return (rt_size){kinds[value.tag], value.as.c1.v0};
}

static rt_size *new_sizes(uint64_t count) {
    rt_size *sizes = calloc(count ? (size_t)count : 1, sizeof *sizes);
    if (!sizes) {
        fprintf(stderr, "fatal: out of memory\n");
        exit(71);
    }
    return sizes;
}

static void push_strings(rt_terminal *terminal, string_list items) {
    for (uint64_t i = 0; i < items.length; i++) rt_string(terminal, to_str(items.data[i]));
}

static void push_widget(rt_terminal *terminal, const widget *value);

static void push_cells(rt_terminal *terminal, int vertical, cell_list cells) {
    rt_size *sizes = new_sizes(cells.length);
    for (uint64_t i = 0; i < cells.length; i++) {
        push_widget(terminal, cells.data[i].FIELD_child);
        sizes[i] = to_size(cells.data[i].FIELD_size);
    }
    rt_split(terminal, vertical, sizes, (size_t)cells.length);
    free(sizes);
}

/* Recursion is safe: the bindings refuse a tree more than 1000 levels deep. */
static void push_widget(rt_terminal *terminal, const widget *value) {
    switch (value->tag) {
    case LM_DRAW_ARG0_TAG_Text:
        rt_text(terminal, to_style(value->CASE_Text.v0), to_str(value->CASE_Text.v1));
        break;
    case LM_DRAW_ARG0_TAG_Items:
        push_strings(terminal, value->CASE_Items.v0);
        rt_items(terminal, value->CASE_Items.v1, to_style(value->CASE_Items.v2));
        break;
    case LM_DRAW_ARG0_TAG_Gauge:
        rt_gauge(terminal, to_style(value->CASE_Gauge.v0), value->CASE_Gauge.v1,
                 to_str(value->CASE_Gauge.v2));
        break;
    case LM_DRAW_ARG0_TAG_Sparkline:
        rt_sparkline(terminal, to_style(value->CASE_Sparkline.v0), value->CASE_Sparkline.v1.data,
                     (size_t)value->CASE_Sparkline.v1.length);
        break;
    case LM_DRAW_ARG0_TAG_Table: {
        push_strings(terminal, value->CASE_Table.v0);
        rt_table_row(terminal);
        for (uint64_t i = 0; i < value->CASE_Table.v1.length; i++) {
            push_strings(terminal, value->CASE_Table.v1.data[i]);
            rt_table_row(terminal);
        }
        size_list columns = value->CASE_Table.v2;
        rt_size *sizes = new_sizes(columns.length);
        for (uint64_t i = 0; i < columns.length; i++) sizes[i] = to_size(columns.data[i]);
        rt_table(terminal, sizes, (size_t)columns.length);
        free(sizes);
        break;
    }
    case LM_DRAW_ARG0_TAG_Block:
        push_widget(terminal, value->CASE_Block.v2);
        rt_block(terminal, to_style(value->CASE_Block.v0), to_str(value->CASE_Block.v1));
        break;
    case LM_DRAW_ARG0_TAG_Row:
        push_cells(terminal, 0, value->CASE_Row.v0);
        break;
    case LM_DRAW_ARG0_TAG_Column:
        push_cells(terminal, 1, value->CASE_Column.v0);
        break;
    }
}

static lm_status host_draw(void *context, const widget *root, lm_draw_outcome *out) {
    host_state *host = context;
    *out = (lm_draw_outcome){0};
    push_widget(host->terminal, root);
    if (rt_draw(host->terminal) != 0) {
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"host-fault", "ratatui could not draw the frame"};
    }
    return out->status;
}

static lm_status host_next(void *context, uint32_t tick_ms, lm_next_outcome *out) {
    host_state *host = context;
    *out = (lm_next_outcome){0};
    rt_event event;
    switch (rt_next(host->terminal, tick_ms, &event)) {
    case RT_KEY:
        /* The library keeps the key's bytes until the next call; the bindings copy them now. */
        out->as.ok.value = lm_next_result_Key((lm_view){event.key.data, event.key.length});
        break;
    case RT_TICK:
        out->as.ok.value = lm_next_result_Tick();
        break;
    case RT_RESIZE:
        out->as.ok.value = lm_next_result_Resize(event.width, event.height);
        break;
    case RT_INTERRUPTED:
        host->interrupted = 1;
        /* fall through */
    case RT_CLOSED:
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* Closed */
        break;
    default:
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"host-fault", "ratatui could not read an event"};
    }
    return out->status;
}

int main(void) {
    host_state state = {.terminal = rt_open(getenv("LAMINAR_TUI_HEADLESS"))};
    if (!state.terminal) return 70;
    lm_host host = {.context = &state, .host_draw = host_draw, .host_next = host_next};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) {
        rt_close(state.terminal);
        return 70;
    }
    lm_run_outcome out = {0};
    int ok = app_run(instance, &out) == LM_STATUS_OK;
    int code = ok ? (int)out.as.ok.value : 70;
    rt_str error = rt_error(state.terminal);
    /* The library's message, copied before closing, prints on the restored screen. */
    char detail[256];
    snprintf(detail, sizeof detail, "%.*s", (int)(error.length < 255 ? error.length : 255),
             (const char *)error.data);
    rt_close(state.terminal);
    if (!ok)
        fprintf(stderr, "fatal: %s (%s)\n",
                out.as.failure.message ? out.as.failure.message : "unknown failure", detail);
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) code = 70;
    return ok && state.interrupted ? 130 : code;
}
