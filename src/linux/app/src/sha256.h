#ifndef RAPIER_SHA256_H
#define RAPIER_SHA256_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    uint32_t state[8];
    uint64_t bitcount;
    uint8_t buffer[64];
    size_t buffer_len;
} Sha256Ctx;

void sha256_init(Sha256Ctx *ctx);
void sha256_update(Sha256Ctx *ctx, const void *data, size_t len);
void sha256_final(Sha256Ctx *ctx, uint8_t out[32]);
void sha256_bytes(const void *data, size_t len, uint8_t out[32]);
void sha256_hex(const void *data, size_t len, char out_hex[65]);
void hex_encode_bytes(const uint8_t *bytes, size_t len, char *out_hex);
bool is_lower_hex64(const char *s);

char *base64_encode(const uint8_t *data, size_t len, size_t *out_len);
bool base64_decode_strict(const char *text, size_t text_len, uint8_t **out_data, size_t *out_len);

#endif
