#pragma once
#include "window.h"

typedef enum { SHORTCUT_PIN, SHORTCUT_RENAME, SHORTCUT_REMOVE } ShortcutKind;

gboolean shortcut_valid(const char *note);
void shortcut_request(Window *w, const char *id, const Json *args, ShortcutKind kind);
