#ifndef RAPIER_THEME_H
#define RAPIER_THEME_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    char *mode;
    char *background;
    char *foreground;
    char *ink;
    char *accent;
    char *selection;
} ThemePalette;

typedef struct {
    bool present;
    uint64_t dev;
    uint64_t ino;
    uint64_t size;
    int64_t mtime_sec;
    int64_t mtime_nsec;
} ThemeFileStat;

typedef struct {
    ThemeFileStat items[4];
    size_t count;
} ThemeSignature;

void theme_palette_free(ThemePalette *p);
ThemePalette *theme_palette_clone(const ThemePalette *p);
bool theme_palette_equals(const ThemePalette *a, const ThemePalette *b);

ThemePalette *theme_palette(void);
char *theme_font(void);
char *theme_css(const ThemePalette *palette, const char *font);
ThemeSignature theme_signature(void);
bool theme_signature_equals(const ThemeSignature *a, const ThemeSignature *b);

#endif
