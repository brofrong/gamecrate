/* cg-wallpaper <каталог слоёв> — обои «Игра загружается» с бегущим огоньком: фоновая поверхность
 * Wayland (wlr-layer-shell), не окно, без ввода и видеокарты.
 *
 * Огоньки живут на маленькой подповерхности: большая картинка отдаётся композитору один раз и
 * память за неё освобождается. Под игрой процесс спит в poll без таймаута, признаков два:
 *   - следующий кадр рисуется только после wl_surface.frame, а закрытой поверхности композитор его
 *     не шлёт. Но окно с альфа-каналом (так делают часть игр на OpenGL) закрытием не считается;
 *   - есть окно во весь экран (wlr-foreign-toplevel).
 *
 * Код 0 — композитор закрылся; иначе ошибка, и автостарт ставит вместо нас неподвижную картинку. */
#define _GNU_SOURCE
#include "picture.h"
#include "wlr-foreign-toplevel-client.h"
#include "wlr-layer-shell-client.h"
#include <errno.h>
#include <malloc.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>

#define FRAME_MS 50

struct buffer {
  struct wl_buffer *wl;
  uint32_t *pixels;
  size_t size;
  bool busy;
  /* Что нарисовано в этом буфере: у двух буферов оно разное. */
  uint8_t drawn[PICTURE_LIGHTS];
};

static struct wl_compositor *compositor;
static struct wl_subcompositor *subcompositor;
static struct wl_shm *shm;
static struct zwlr_layer_shell_v1 *layer_shell;

static struct wl_surface *background, *lights;
static struct wl_subsurface *lights_place;
static struct wl_callback *lights_frame;
static struct buffer still, frames[2];
static struct picture picture;
static uint8_t shown[PICTURE_LIGHTS];
static int screen_width, screen_height, wanted_width, wanted_height;
static bool frame_due;
/* Сколько сейчас окон во весь экран. */
static int covering;

static _Noreturn void fail(const char *what) {
  fprintf(stderr, "[cg-wallpaper] %s\n", what);
  exit(1);
}

static uint64_t now_ms(void) {
  struct timespec time;
  clock_gettime(CLOCK_MONOTONIC, &time);
  return (uint64_t)time.tv_sec * 1000 + time.tv_nsec / 1000000;
}

static void free_buffer(struct buffer *buffer) {
  if (!buffer->wl) return;
  wl_buffer_destroy(buffer->wl);
  munmap(buffer->pixels, buffer->size);
  memset(buffer, 0, sizeof *buffer);
}

static void on_release(void *data, struct wl_buffer *wl) {
  (void)wl;
  struct buffer *buffer = data;
  if (buffer == &still)
    free_buffer(buffer);
  else
    buffer->busy = false;
}
static const struct wl_buffer_listener buffer_listener = {.release = on_release};

static void create_buffer(struct buffer *buffer, int width, int height) {
  buffer->size = (size_t)width * height * 4;
  const int fd = memfd_create("cg-wallpaper", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, buffer->size) != 0) fail("no shared memory");
  buffer->pixels = mmap(NULL, buffer->size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (buffer->pixels == MAP_FAILED) fail("no shared memory");
  struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, buffer->size);
  buffer->wl = wl_shm_pool_create_buffer(pool, 0, width, height, width * 4, WL_SHM_FORMAT_XRGB8888);
  wl_shm_pool_destroy(pool);
  close(fd);
  wl_buffer_add_listener(buffer->wl, &buffer_listener, buffer);
}

static void on_frame(void *data, struct wl_callback *callback, uint32_t time) {
  (void)data;
  (void)time;
  wl_callback_destroy(callback);
  lights_frame = NULL;
  frame_due = true;
}
static const struct wl_callback_listener frame_listener = {.done = on_frame};

static struct buffer *free_frame(void) {
  for (int i = 0; i < 2; i++)
    if (!frames[i].busy) return &frames[i];
  return NULL;
}

static void draw_lights(struct buffer *buffer) {
  uint8_t levels[PICTURE_LIGHTS];
  picture_levels(now_ms(), levels);
  picture_draw(&picture, buffer->pixels, buffer->drawn, levels);
  wl_surface_attach(lights, buffer->wl, 0, 0);
  for (int i = 0; i < PICTURE_LIGHTS; i++) {
    if (levels[i] == shown[i]) continue;
    const struct rect *light = &picture.light[i];
    wl_surface_damage_buffer(lights, light->x, light->y, light->width, light->height);
  }
  memcpy(shown, levels, sizeof shown);
  frame_due = false;
  lights_frame = wl_surface_frame(lights);
  wl_callback_add_listener(lights_frame, &frame_listener, NULL);
  buffer->busy = true;
  wl_surface_commit(lights);
}

/* Ввод проходит насквозь: курсор и клики — как на пустом столе. */
static void ignore_input(struct wl_surface *surface) {
  struct wl_region *empty = wl_compositor_create_region(compositor);
  wl_surface_set_input_region(surface, empty);
  wl_region_destroy(empty);
}

static void on_configure(void *data, struct zwlr_layer_surface_v1 *layer, uint32_t serial,
                         uint32_t width, uint32_t height) {
  (void)data;
  zwlr_layer_surface_v1_ack_configure(layer, serial);
  if (!width || !height) fail("the screen has no size");
  wanted_width = width;
  wanted_height = height;
}

/* Экран labwc стартует в 1280×720 и сразу получает размер сессии: всё строится заново. */
static void fit_screen(const char *dir) {
  screen_width = wanted_width;
  screen_height = wanted_height;
  if (lights) {
    if (lights_frame) wl_callback_destroy(lights_frame);
    wl_subsurface_destroy(lights_place);
    wl_surface_destroy(lights);
    for (int i = 0; i < 2; i++) free_buffer(&frames[i]);
    free_buffer(&still);
    picture_free(&picture);
    memset(shown, 0, sizeof shown);
  }

  create_buffer(&still, screen_width, screen_height);
  if (!picture_load(&picture, dir, screen_width, screen_height, still.pixels))
    fail("cannot draw the picture");
  const struct rect *area = &picture.area;
  for (int i = 0; i < 2; i++) {
    create_buffer(&frames[i], area->width, area->height);
    memcpy(frames[i].pixels, picture.dark, frames[i].size);
  }

  lights = wl_compositor_create_surface(compositor);
  ignore_input(lights);
  lights_place = wl_subcompositor_get_subsurface(subcompositor, lights, background);
  wl_subsurface_set_position(lights_place, area->x, area->y);
  wl_subsurface_set_desync(lights_place);
  wl_surface_damage_buffer(lights, 0, 0, area->width, area->height);
  draw_lights(&frames[0]);

  wl_surface_attach(background, still.wl, 0, 0);
  wl_surface_damage_buffer(background, 0, 0, screen_width, screen_height);
  wl_surface_commit(background);
}

static void on_closed(void *data, struct zwlr_layer_surface_v1 *layer) {
  (void)data;
  (void)layer;
  fail("the compositor closed the wallpaper");
}
static const struct zwlr_layer_surface_v1_listener layer_listener = {
    .configure = on_configure,
    .closed = on_closed,
};

struct window {
  bool covers;
};

static void set_covers(struct window *window, bool covers) {
  covering += covers - window->covers;
  window->covers = covers;
}

static void on_window_state(void *data, struct zwlr_foreign_toplevel_handle_v1 *handle,
                            struct wl_array *states) {
  (void)handle;
  bool full = false, minimized = false;
  uint32_t *state;
  wl_array_for_each(state, states) {
    full |= *state == ZWLR_FOREIGN_TOPLEVEL_HANDLE_V1_STATE_MAXIMIZED ||
            *state == ZWLR_FOREIGN_TOPLEVEL_HANDLE_V1_STATE_FULLSCREEN;
    minimized |= *state == ZWLR_FOREIGN_TOPLEVEL_HANDLE_V1_STATE_MINIMIZED;
  }
  set_covers(data, full && !minimized);
}

/* Приходит и тогда, когда окно лишь спрятали. */
static void on_window_closed(void *data, struct zwlr_foreign_toplevel_handle_v1 *handle) {
  set_covers(data, false);
  free(data);
  zwlr_foreign_toplevel_handle_v1_destroy(handle);
}

static void ignore_text(void *data, struct zwlr_foreign_toplevel_handle_v1 *handle,
                        const char *text) {
  (void)data;
  (void)handle;
  (void)text;
}
static void ignore_output(void *data, struct zwlr_foreign_toplevel_handle_v1 *handle,
                          struct wl_output *output) {
  (void)data;
  (void)handle;
  (void)output;
}
static void ignore_done(void *data, struct zwlr_foreign_toplevel_handle_v1 *handle) {
  (void)data;
  (void)handle;
}
static const struct zwlr_foreign_toplevel_handle_v1_listener window_listener = {
    .title = ignore_text,
    .app_id = ignore_text,
    .output_enter = ignore_output,
    .output_leave = ignore_output,
    .state = on_window_state,
    .done = ignore_done,
    .closed = on_window_closed,
};

static void on_window(void *data, struct zwlr_foreign_toplevel_manager_v1 *manager,
                      struct zwlr_foreign_toplevel_handle_v1 *handle) {
  (void)data;
  (void)manager;
  struct window *window = calloc(1, sizeof *window);
  if (!window) fail("no memory");
  zwlr_foreign_toplevel_handle_v1_add_listener(handle, &window_listener, window);
}
static void on_windows_finished(void *data, struct zwlr_foreign_toplevel_manager_v1 *manager) {
  (void)data;
  (void)manager;
}
static const struct zwlr_foreign_toplevel_manager_v1_listener windows_listener = {
    .toplevel = on_window,
    .finished = on_windows_finished,
};

static void on_global(void *data, struct wl_registry *registry, uint32_t name,
                      const char *interface, uint32_t version) {
  (void)data;
  if (strcmp(interface, wl_compositor_interface.name) == 0 && version >= 4)
    compositor = wl_registry_bind(registry, name, &wl_compositor_interface, 4);
  else if (strcmp(interface, wl_subcompositor_interface.name) == 0)
    subcompositor = wl_registry_bind(registry, name, &wl_subcompositor_interface, 1);
  else if (strcmp(interface, wl_shm_interface.name) == 0)
    shm = wl_registry_bind(registry, name, &wl_shm_interface, 1);
  else if (strcmp(interface, zwlr_layer_shell_v1_interface.name) == 0)
    layer_shell = wl_registry_bind(registry, name, &zwlr_layer_shell_v1_interface, 1);
  else if (strcmp(interface, zwlr_foreign_toplevel_manager_v1_interface.name) == 0 && version >= 2)
    zwlr_foreign_toplevel_manager_v1_add_listener(
        wl_registry_bind(registry, name, &zwlr_foreign_toplevel_manager_v1_interface, 2),
        &windows_listener, NULL);
}
static void on_global_remove(void *data, struct wl_registry *registry, uint32_t name) {
  (void)data;
  (void)registry;
  (void)name;
}
static const struct wl_registry_listener registry_listener = {
    .global = on_global,
    .global_remove = on_global_remove,
};

/* Ждёт события не дольше timeout_ms (-1 — сколько угодно). false — композитора больше нет. */
static bool wait_events(struct wl_display *display, int timeout_ms) {
  while (wl_display_prepare_read(display) != 0)
    if (wl_display_dispatch_pending(display) < 0) return false;
  if (wl_display_flush(display) < 0 && errno != EAGAIN) {
    wl_display_cancel_read(display);
    return false;
  }
  struct pollfd fd = {.fd = wl_display_get_fd(display), .events = POLLIN};
  if (poll(&fd, 1, timeout_ms) > 0) {
    if (wl_display_read_events(display) < 0) return false;
  } else {
    wl_display_cancel_read(display);
  }
  return wl_display_dispatch_pending(display) >= 0;
}

int main(int argc, char **argv) {
  if (argc != 2) fail("usage: cg-wallpaper <layers directory>");
  /* Временные слои по 8 МБ должны возвращаться системе: сам glibc со второй загрузки держит их в куче. */
  mallopt(M_MMAP_THRESHOLD, 256 * 1024);
  struct wl_display *display = wl_display_connect(NULL);
  if (!display) fail("no Wayland display");
  wl_registry_add_listener(wl_display_get_registry(display), &registry_listener, NULL);
  if (wl_display_roundtrip(display) < 0) fail("the compositor did not answer");
  if (!compositor || !subcompositor || !shm || !layer_shell) fail("the compositor has no layer-shell");

  background = wl_compositor_create_surface(compositor);
  ignore_input(background);
  struct zwlr_layer_surface_v1 *layer = zwlr_layer_shell_v1_get_layer_surface(
      layer_shell, background, NULL, ZWLR_LAYER_SHELL_V1_LAYER_BACKGROUND, "wallpaper");
  zwlr_layer_surface_v1_set_anchor(
      layer, ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM |
                 ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT | ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT);
  zwlr_layer_surface_v1_set_exclusive_zone(layer, -1);
  zwlr_layer_surface_v1_add_listener(layer, &layer_listener, NULL);
  wl_surface_commit(background);

  uint64_t next = 0;
  for (;;) {
    if (wanted_width != screen_width || wanted_height != screen_height) fit_screen(argv[1]);
    int timeout = -1;
    struct buffer *buffer = free_frame();
    if (frame_due && buffer && !covering) {
      const uint64_t now = now_ms();
      if (now >= next) {
        draw_lights(buffer);
        next = now + FRAME_MS;
      } else {
        timeout = (int)(next - now);
      }
    }
    if (!wait_events(display, timeout)) {
      if (wl_display_get_error(display) == EPROTO) fail("Wayland protocol error");
      return 0;
    }
  }
}
