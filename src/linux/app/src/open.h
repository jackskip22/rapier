#pragma once
#include "window.h"

void open_next(Window *w);
void open_again(Window *w);
void open_drop(Window *w);
void open_message(Window *w, const Json *message);
gboolean open_waits(const Window *w);
gboolean open_holds(const Window *w, const char *path);
gboolean open_file(Window *w, const char *path, const char *purpose, GError **error);
void open_text(Window *w, GBytes *text, const char *folder);
void open_clear(Window *w, gint64 id);
