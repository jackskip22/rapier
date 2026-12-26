#pragma once
#include <fcntl.h>
#include <gio/gio.h>

#include <unistd.h>

static inline void files_close(int *fd) {
    if (*fd >= 0) close(*fd);
}

#define auto_fd __attribute__((cleanup(files_close))) int
#define FILES_LIMIT (64 << 20)

GBytes *files_read(const char *path, char **version, GError **error);
char *files_version(const char *path);
gboolean files_same_words(const char *a, const char *b);
char *files_authority(const char *path);
gboolean files_write(const char *path, GBytes *bytes, const char *digest, gboolean fresh, char **version, GError **error);
gboolean files_same(const char *a, const char *b);
char *files_documents(void);
char *files_shown_folder(const char *folder);
char *files_shown_name(const char *path);
char *files_free_name(const char *folder, const char *name);
char *files_copy_name(const char *folder, const char *name);
char *files_place(const char *name);
char *files_random(void);
void files_clear_cache(void);
void files_error(GError **error, const char *what);
