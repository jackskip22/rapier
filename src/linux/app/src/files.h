#ifndef RAPIER_FILES_H
#define RAPIER_FILES_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

#define RAPIER_MAX_DOCUMENT (64ULL * 1024ULL * 1024ULL)

bool files_is_local_fs_magic(int64_t f_type);

typedef ssize_t (*FilesReadFn)(void *ctx, uint8_t *buf, size_t len, char **err_out);

bool files_read_document_cb(FilesReadFn fn, void *ctx, uint8_t **out_data, size_t *out_len, char **err_out);
bool files_read_document_fd(int fd, uint8_t **out_data, size_t *out_len, char **err_out);

void files_sha256(const uint8_t *data, size_t len, char out_hex[65]);
char *files_normalize(const char *path);

bool files_read_snapshot(const char *path, uint8_t **out_data, size_t *out_len, char **out_generation, char **err_out);
char *files_generation_of(const char *path);
char *files_authority_for(const char *path);

bool files_write_verified(const char *path, const uint8_t *data, size_t len, const char *digest,
                          const char *recovery_dir, char **out_generation, int *err_no_out, char **err_out);
bool files_write_new_copy(const char *path, const uint8_t *data, size_t len, const char *digest,
                          char **out_generation, int *err_no_out, char **err_out);

char *files_documents_dir(void);
char *files_shown(const char *folder);
char *files_unused_name(const char *folder, const char *name);

#endif
