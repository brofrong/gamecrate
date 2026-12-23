#pragma once
#include <stdbool.h>
#include <stdint.h>

#define PICTURE_LIGHTS 8
#define PICTURE_LOOP_MS 2000

struct rect {
  int x, y, width, height;
};

/* Кадр — неподвижная картинка плюс область `area`, где меняются огоньки. */
struct picture {
  struct rect area;
  /* Рамка каждого огонька внутри area. */
  struct rect light[PICTURE_LIGHTS];
  /* Точки area: погасшие, горящие и номер огонька (0 — ничья). */
  uint32_t *dark, *lit;
  uint8_t *owner;
};

/* Читает слои из каталога dir и заполняет ими экран width×height, как `swaybg -m fill`: пропорции
 * целы, лишнее обрезано. still — width×height точек XRGB, сюда пишется неподвижная картинка. */
bool picture_load(struct picture *picture, const char *dir, int width, int height, uint32_t *still);
void picture_free(struct picture *picture);

/* Яркость огоньков 0…255 в момент ms. */
void picture_levels(uint64_t ms, uint8_t levels[PICTURE_LIGHTS]);

/* Перерисовывает в pixels (точки area) огоньки, у которых яркость не равна drawn, и обновляет drawn. */
void picture_draw(const struct picture *picture, uint32_t *pixels, uint8_t drawn[PICTURE_LIGHTS],
                  const uint8_t levels[PICTURE_LIGHTS]);
