#pragma once
#include <glib.h>

char *recents_list(void);
gboolean recents_have(const char *path);
void recents_add(const char *path);
