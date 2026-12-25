#pragma once
#include "window.h"

gboolean sync_can(void);
void sync_begin(Window *w, const char *id, const Json *args);
void sync_write(Window *w, const char *id, const Json *args);
void sync_send(Window *w, const char *id, const Json *args);
void sync_read(Window *w, const char *id, const Json *args);
void sync_close(Window *w, const char *id, const Json *args);
void sync_authorize(Window *w, const char *id, const Json *args);
