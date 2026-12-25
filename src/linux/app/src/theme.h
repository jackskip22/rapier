#pragma once
#include <glib.h>

extern char *theme_colors;
extern char *theme_media;
extern gboolean theme_dark;

void theme_start(void (*changed)(void));
