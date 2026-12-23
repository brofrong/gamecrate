/* test <каталог слоёв> [<каталог кадров>] — в сборке образа, на тех же слоях, что идут в образ.
 * С каталогом кадров ещё и пишет туда один круг анимации (PNG) — посмотреть глазами. */
#include "picture.h"
#include <cairo.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define FRAME_MS 50

static int failed;

static void check(bool ok, const char *what) {
  if (ok) return;
  fprintf(stderr, "FAIL %s\n", what);
  failed = 1;
}

static void test_levels(void) {
  uint8_t before[PICTURE_LIGHTS], now[PICTURE_LIGHTS], later[PICTURE_LIGHTS];
  uint8_t peak[PICTURE_LIGHTS] = {0}, low[PICTURE_LIGHTS];
  int order_breaks = 0, leader_before = -1;
  memset(low, 255, sizeof low);
  picture_levels(0, before);
  /* Дальше одного круга: стык кругов — такой же кадр, как остальные. */
  for (uint64_t ms = 0; ms <= 3 * PICTURE_LOOP_MS; ms += 10) {
    picture_levels(ms, now);
    picture_levels(ms + PICTURE_LOOP_MS, later);
    check(memcmp(now, later, sizeof now) == 0, "the loop repeats exactly");
    int leader = 0;
    for (int i = 0; i < PICTURE_LIGHTS; i++) {
      check(abs(now[i] - before[i]) <= 32, "no light jumps between close moments");
      if (now[i] > peak[i]) peak[i] = now[i];
      if (now[i] < low[i]) low[i] = now[i];
      if (now[i] > now[leader]) leader = i;
    }
    check(now[leader] >= 200, "some light is always bright");
    if (leader_before >= 0 && leader != leader_before &&
        leader != (leader_before + 1) % PICTURE_LIGHTS)
      order_breaks++;
    leader_before = leader;
    memcpy(before, now, sizeof before);
  }
  check(order_breaks == 0, "the light runs around in one direction");
  for (int i = 0; i < PICTURE_LIGHTS; i++) {
    check(peak[i] >= 250, "every light reaches full brightness");
    check(low[i] == 0, "every light goes out");
  }
}

static void test_picture(const char *dir, int width, int height) {
  struct picture picture;
  uint32_t *still = calloc((size_t)width * height, 4);
  if (!picture_load(&picture, dir, width, height, still)) {
    check(false, "the layers load");
    return;
  }
  const struct rect area = picture.area;
  const size_t count = (size_t)area.width * area.height;
  check(area.x >= 0 && area.y >= 0 && area.x + area.width <= width &&
            area.y + area.height <= height,
        "the animated area is on the screen");
  check(count * 5 < (size_t)width * height, "the animated area is a small part of the screen");
  check((still[0] & 0xffffff) == 0x05060f, "the picture covers the corner");

  bool matches = true;
  for (int y = 0; y < area.height; y++)
    matches &= memcmp(&picture.dark[(size_t)y * area.width],
                      &still[(size_t)(area.y + y) * width + area.x], (size_t)area.width * 4) == 0;
  check(matches, "the area with no lights is the still picture");

  /* По шагам из разных моментов и сразу — один и тот же кадр. */
  uint32_t *steps = malloc(count * 4), *once = malloc(count * 4);
  uint8_t drawn[PICTURE_LIGHTS] = {0}, fresh[PICTURE_LIGHTS] = {0}, levels[PICTURE_LIGHTS];
  memcpy(steps, picture.dark, count * 4);
  memcpy(once, picture.dark, count * 4);
  for (int ms = 0; ms < 730; ms += FRAME_MS) {
    picture_levels(ms, levels);
    picture_draw(&picture, steps, drawn, levels);
  }
  picture_draw(&picture, once, fresh, levels);
  check(memcmp(steps, once, count * 4) == 0, "partial redraws leave no trails");
  check(memcmp(once, picture.dark, count * 4) != 0, "the lights are visible");

  memset(levels, 0, sizeof levels);
  picture_draw(&picture, steps, drawn, levels);
  check(memcmp(steps, picture.dark, count * 4) == 0, "switched off lights restore the picture");

  memset(levels, 255, sizeof levels);
  picture_draw(&picture, steps, drawn, levels);
  bool owned = true;
  for (size_t i = 0; i < count; i++)
    owned &= steps[i] == (picture.owner[i] ? picture.lit[i] : picture.dark[i]);
  check(owned, "only the lights change");

  free(steps);
  free(once);
  free(still);
  picture_free(&picture);
}

static void write_frames(const char *dir, const char *out) {
  const int width = 1920, height = 1080;
  struct picture picture;
  uint32_t *still = calloc((size_t)width * height, 4);
  if (!picture_load(&picture, dir, width, height, still)) return;
  uint32_t *pixels = malloc((size_t)picture.area.width * picture.area.height * 4);
  uint8_t drawn[PICTURE_LIGHTS] = {0}, levels[PICTURE_LIGHTS];
  memcpy(pixels, picture.dark, (size_t)picture.area.width * picture.area.height * 4);
  for (int frame = 0; frame * FRAME_MS < PICTURE_LOOP_MS; frame++) {
    picture_levels((uint64_t)frame * FRAME_MS, levels);
    picture_draw(&picture, pixels, drawn, levels);
    for (int y = 0; y < picture.area.height; y++)
      memcpy(&still[(size_t)(picture.area.y + y) * width + picture.area.x],
             &pixels[(size_t)y * picture.area.width], (size_t)picture.area.width * 4);
    char path[4096];
    snprintf(path, sizeof path, "%s/%03d.png", out, frame);
    cairo_surface_t *surface = cairo_image_surface_create_for_data(
        (unsigned char *)still, CAIRO_FORMAT_RGB24, width, height, width * 4);
    cairo_surface_write_to_png(surface, path);
    cairo_surface_destroy(surface);
  }
  free(pixels);
  free(still);
  picture_free(&picture);
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  test_levels();
  test_picture(argv[1], 1280, 720);
  test_picture(argv[1], 1920, 1080);
  test_picture(argv[1], 2560, 1440);
  /* Чужие пропорции: картинка обрезается, но область остаётся на экране. */
  test_picture(argv[1], 1920, 1200);
  struct picture picture;
  uint32_t pixel;
  check(!picture_load(&picture, "/nonexistent", 1, 1, &pixel), "missing layers are an error");
  if (argc > 2) write_frames(argv[1], argv[2]);
  if (!failed) puts("OK wallpaper");
  return failed;
}
