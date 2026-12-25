#pragma once
#include "window.h"

gboolean outside_open(const char *address);
void outside_begin(Window *w, const char *id, const Json *args);
void outside_chunk(Window *w, const Json *frame);
void outside_end(Window *w, const char *id, const Json *args);
void outside_cancel(Window *w, const char *id, const Json *args);
void outside_free(Outside *outside);
