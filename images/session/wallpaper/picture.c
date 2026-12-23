#include "picture.h"
#include <cairo.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Как в apps/web/scripts/session-wallpaper.ts. */
#define MAP_STEP 24
/* Сколько контейнеров накрывает хвост за бегущим огоньком. */
#define TAIL 4.5

static bool paint_layer(const char *dir, const char *name, int width, int height,
                        cairo_filter_t filter, uint32_t *pixels) {
  char path[4096];
  snprintf(path, sizeof path, "%s/%s", dir, name);
  cairo_surface_t *image = cairo_image_surface_create_from_png(path);
  if (cairo_surface_status(image) != CAIRO_STATUS_SUCCESS) {
    fprintf(stderr, "[cg-wallpaper] %s: %s\n", path,
            cairo_status_to_string(cairo_surface_status(image)));
    cairo_surface_destroy(image);
    return false;
  }
  const double image_width = cairo_image_surface_get_width(image);
  const double image_height = cairo_image_surface_get_height(image);
  const double scale = fmax(width / image_width, height / image_height);

  cairo_surface_t *screen = cairo_image_surface_create_for_data(
      (unsigned char *)pixels, CAIRO_FORMAT_RGB24, width, height, width * 4);
  cairo_t *cairo = cairo_create(screen);
  cairo_translate(cairo, (width - image_width * scale) / 2, (height - image_height * scale) / 2);
  cairo_scale(cairo, scale, scale);
  cairo_set_source_surface(cairo, image, 0, 0);
  cairo_pattern_set_filter(cairo_get_source(cairo), filter);
  /* Без этого крайние точки смешиваются с прозрачным и темнеют. */
  cairo_pattern_set_extend(cairo_get_source(cairo), CAIRO_EXTEND_PAD);
  cairo_set_operator(cairo, CAIRO_OPERATOR_SOURCE);
  cairo_paint(cairo);
  const bool ok = cairo_status(cairo) == CAIRO_STATUS_SUCCESS;
  cairo_destroy(cairo);
  cairo_surface_destroy(screen);
  cairo_surface_destroy(image);
  return ok;
}

static int light_at(const uint32_t *map, size_t i) {
  const int light = ((map[i] & 0xff) + MAP_STEP / 2) / MAP_STEP;
  return light <= PICTURE_LIGHTS ? light : 0;
}

static void include(struct rect *rect, int x, int y) {
  if (rect->width == 0) {
    *rect = (struct rect){x, y, 1, 1};
    return;
  }
  const int right = fmax(rect->x + rect->width, x + 1);
  const int bottom = fmax(rect->y + rect->height, y + 1);
  rect->x = fmin(rect->x, x);
  rect->y = fmin(rect->y, y);
  rect->width = right - rect->x;
  rect->height = bottom - rect->y;
}

bool picture_load(struct picture *picture, const char *dir, int width, int height,
                  uint32_t *still) {
  memset(picture, 0, sizeof *picture);
  const size_t screen = (size_t)width * height;
  uint32_t *lit = malloc(screen * 4), *map = malloc(screen * 4);
  bool ok = lit && map &&
            paint_layer(dir, "wallpaper.png", width, height, CAIRO_FILTER_GOOD, still) &&
            paint_layer(dir, "wallpaper-lit.png", width, height, CAIRO_FILTER_GOOD, lit) &&
            paint_layer(dir, "wallpaper-map.png", width, height, CAIRO_FILTER_NEAREST, map);
  struct rect *area = &picture->area;
  if (ok) {
    for (int y = 0; y < height; y++)
      for (int x = 0; x < width; x++)
        if (light_at(map, (size_t)y * width + x)) include(area, x, y);
    const size_t count = (size_t)area->width * area->height;
    picture->dark = malloc(count * 4);
    picture->lit = malloc(count * 4);
    picture->owner = malloc(count);
    ok = count > 0 && picture->dark && picture->lit && picture->owner;
  }
  for (int y = 0; ok && y < area->height; y++) {
    for (int x = 0; x < area->width; x++) {
      const size_t from = (size_t)(area->y + y) * width + area->x + x;
      const size_t to = (size_t)y * area->width + x;
      const int light = light_at(map, from);
      picture->dark[to] = still[from];
      picture->lit[to] = lit[from];
      picture->owner[to] = light;
      if (light) include(&picture->light[light - 1], x, y);
    }
  }
  free(lit);
  free(map);
  if (!ok) picture_free(picture);
  return ok;
}

void picture_free(struct picture *picture) {
  free(picture->dark);
  free(picture->lit);
  free(picture->owner);
  memset(picture, 0, sizeof *picture);
}

void picture_levels(uint64_t ms, uint8_t levels[PICTURE_LIGHTS]) {
  const double head = (double)(ms % PICTURE_LOOP_MS) / PICTURE_LOOP_MS * PICTURE_LIGHTS;
  for (int i = 0; i < PICTURE_LIGHTS; i++) {
    /* Сколько контейнеров огонёк прошёл после этого. */
    const double passed = fmod(head - i + PICTURE_LIGHTS, PICTURE_LIGHTS);
    double level = 0;
    if (passed > PICTURE_LIGHTS - 1) {
      const double rise = passed - (PICTURE_LIGHTS - 1);
      level = rise * rise * (3 - 2 * rise);
    } else if (passed < TAIL) {
      const double left = 1 - passed / TAIL;
      level = left * left * (3 - 2 * left);
    }
    levels[i] = (uint8_t)lround(level * 255);
  }
}

/* Красный и синий — одним умножением: между ними есть место для старших разрядов. */
static uint32_t mix(uint32_t dark, uint32_t lit, uint32_t level) {
  const uint32_t to = level + (level >> 7), from = 256 - to;
  const uint32_t red_blue = ((dark & 0xff00ff) * from + (lit & 0xff00ff) * to) >> 8 & 0xff00ff;
  const uint32_t green = ((dark & 0x00ff00) * from + (lit & 0x00ff00) * to) >> 8 & 0x00ff00;
  return 0xff000000 | red_blue | green;
}

void picture_draw(const struct picture *picture, uint32_t *pixels, uint8_t drawn[PICTURE_LIGHTS],
                  const uint8_t levels[PICTURE_LIGHTS]) {
  for (int i = 0; i < PICTURE_LIGHTS; i++) {
    if (drawn[i] == levels[i]) continue;
    const struct rect *light = &picture->light[i];
    for (int y = light->y; y < light->y + light->height; y++) {
      const size_t row = (size_t)y * picture->area.width;
      for (size_t at = row + light->x; at < row + light->x + light->width; at++)
        if (picture->owner[at] == i + 1)
          pixels[at] = mix(picture->dark[at], picture->lit[at], levels[i]);
    }
    drawn[i] = levels[i];
  }
}
