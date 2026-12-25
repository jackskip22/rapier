#pragma once
#include <glib.h>

gboolean install_app(GError **error);
void install_remove(void);
void install_window_icon(void);
gboolean install_entry(const char *path, const char *name, const char *option, GError **error);
