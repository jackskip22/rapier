#ifndef RAPIER_PROFILE_H
#define RAPIER_PROFILE_H

#include <stdbool.h>

bool profile_release_foreign_lock(const char *profile_dir, bool *released_out, int *err_no_out);
bool profile_release_for_host(const char *profile_dir, const char *hostname, bool *released_out);

#endif
