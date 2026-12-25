#pragma once
#include <glib.h>

gboolean hosts_reach(const char *url, const char *storage);
gboolean hosts_sign_in(const char *url);
