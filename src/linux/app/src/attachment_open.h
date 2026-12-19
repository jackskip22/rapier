#ifndef RAPIER_ATTACHMENT_OPEN_H
#define RAPIER_ATTACHMENT_OPEN_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define ATTACHMENT_LIMIT 300000000ULL
#define ATTACHMENT_CHUNK (128U * 1024U)
#define ATTACHMENT_TTL_SECS (24 * 60 * 60)

typedef struct {
    char *id;
    char *generation;
    int root_fd;
    int directory_fd;
    char *directory_name;
    char *name;
    int file_fd;
    uint64_t length;
    char digest[65];
    uint64_t received;
    uint64_t sequence;
    bool sealed;
    bool retained;
    char *guard_name;
    int guard_fd;
} AttachmentPending;

int attachment_private_directory(const char *path, char **err_out);
void attachment_clean_expired(int root_fd);

AttachmentPending *attachment_begin(const char *root_path, const char *id, const char *generation,
                                    const char *name, uint64_t length, const char *digest, char **err_out);
bool attachment_append(AttachmentPending *p, const char *id, uint64_t sequence,
                       const uint8_t *bytes, size_t bytes_len, uint64_t *received_out, char **err_out);
int attachment_seal(AttachmentPending *p, char **err_out);
void attachment_retain(AttachmentPending *p);
void attachment_preserve(AttachmentPending *p);
void attachment_free(AttachmentPending *p);

#endif
