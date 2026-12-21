/* Stub C host for local:game-2d. Phase 3 replaces this with the SDL2 host. */
#include "bindings.h"
#include <stdio.h>

/* The generated Color wire record (fields r, g, b, a). */
typedef lm_t_05f1a770f2bf6b2a4e90b55c0894f72a74d37ea3e8e09f2f984dd326c3ba6cda lm_color;

/* Hosted Draw operations: no-ops that report the unit result. */
static lm_status host_draw_clear(void *context, const lm_color *a0, lm_draw_clear_outcome *out) {
    (void)context;
    (void)a0;
    *out = (lm_draw_clear_outcome){0};
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return LM_STATUS_OK;
}

static lm_status host_draw_rect(
    void *context,
    double a0,
    double a1,
    double a2,
    double a3,
    uint8_t a4,
    const lm_color *a5,
    lm_draw_rect_outcome *out
) {
    (void)context;
    (void)a0;
    (void)a1;
    (void)a2;
    (void)a3;
    (void)a4;
    (void)a5;
    *out = (lm_draw_rect_outcome){0};
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return LM_STATUS_OK;
}

static lm_status host_draw_circle(
    void *context,
    double a0,
    double a1,
    double a2,
    uint8_t a3,
    const lm_color *a4,
    lm_draw_circle_outcome *out
) {
    (void)context;
    (void)a0;
    (void)a1;
    (void)a2;
    (void)a3;
    (void)a4;
    *out = (lm_draw_circle_outcome){0};
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return LM_STATUS_OK;
}

static lm_status host_draw_line(
    void *context,
    double a0,
    double a1,
    double a2,
    double a3,
    double a4,
    const lm_color *a5,
    lm_draw_line_outcome *out
) {
    (void)context;
    (void)a0;
    (void)a1;
    (void)a2;
    (void)a3;
    (void)a4;
    (void)a5;
    *out = (lm_draw_line_outcome){0};
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return LM_STATUS_OK;
}

static lm_status host_draw_triangle(
    void *context,
    double a0,
    double a1,
    double a2,
    double a3,
    double a4,
    double a5,
    uint8_t a6,
    const lm_color *a7,
    lm_draw_triangle_outcome *out
) {
    (void)context;
    (void)a0;
    (void)a1;
    (void)a2;
    (void)a3;
    (void)a4;
    (void)a5;
    (void)a6;
    (void)a7;
    *out = (lm_draw_triangle_outcome){0};
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return LM_STATUS_OK;
}

static void release_owner(lm_owner owner) {
    if (owner.release != NULL) owner.release(owner.context);
}

static void print_failure(const lm_failure *failure) {
    const char *code = (failure != NULL && failure->code != NULL) ? failure->code : "unknown";
    const char *message =
        (failure != NULL && failure->message != NULL) ? failure->message : "unknown failure";
    fprintf(stderr, "fatal: %s: %s\n", code, message);
}

int main(void) {
    lm_host host = {0};
    host.context = NULL;
    host.host_draw_clear = host_draw_clear;
    host.host_draw_rect = host_draw_rect;
    host.host_draw_circle = host_draw_circle;
    host.host_draw_line = host_draw_line;
    host.host_draw_triangle = host_draw_triangle;

    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) {
        print_failure(&failure);
        return 70;
    }

    lm_config_outcome config_out = {0};
    if (app_config(instance, &config_out) != LM_STATUS_OK) {
        print_failure(&config_out.as.failure);
        release_owner(config_out.owner);
        (void)lm_destroy(instance);
        return 70;
    }
    release_owner(config_out.owner);

    lm_start_args start_args = {0};
    lm_start_outcome start_out = {0};
    if (app_start(instance, &start_args, &start_out) != LM_STATUS_OK) {
        print_failure(&start_out.as.failure);
        release_owner(start_out.owner);
        (void)lm_destroy(instance);
        return 70;
    }

    lm_step_args step_args = {0};
    step_args.a0 = start_out.as.ok.value.f_7374617465;
    release_owner(start_out.owner);

    lm_step_outcome step_out = {0};
    if (app_step(instance, &step_args, &step_out) != LM_STATUS_OK) {
        print_failure(&step_out.as.failure);
        release_owner(step_out.owner);
        (void)lm_destroy(instance);
        return 70;
    }
    release_owner(step_out.owner);

    (void)lm_destroy(instance);
    return 0;
}
