#pragma once
#include "window.h"

void save_begin(Window *w, const char *id, const Json *args);
void save_chunk(Window *w, const Json *frame);
void save_end(Window *w, const char *id, const Json *args);
void save_cancel(Window *w, const char *id, const Json *args);
void save_choose(Window *w, const char *id, const Json *args);
void save_acknowledged(Window *w, const char *id, const Json *args);
void save_drop(Window *w);
char *save_start_folder(const Window *w, gboolean original);
void save_remember_folder(const char *path, gboolean is_folder);
void window_frame_answer(Window *w, const Json *frame, const char *result, const char *error, const char *refused);
