#ifndef RAPIER_FOLDER_H
#define RAPIER_FOLDER_H

#include "json.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define FOLDER_MAX_PINS 256
#define FOLDER_MAX_CURSORS 4
#define FOLDER_MAX_ANCHORS 1024
#define FOLDER_MAX_READS 8
#define FOLDER_MAX_WRITES 4
#define FOLDER_MAX_CHUNK 65536
#define FOLDER_MAX_WRITE_CHUNK 8192
#define FOLDER_MAX_WRITE_BYTES (64ULL * 1024ULL * 1024ULL)
#define FOLDER_MAX_REQUEST 16384

typedef struct Broker Broker;

Broker *broker_open(const char *root_path, char **err_code_out);
const char *broker_root_path(const Broker *b);
JsonValue *broker_dispatch(Broker *b, const char *method, const JsonValue *args, char **err_code_out);
void broker_close(Broker *b);
void broker_free(Broker *b);

#endif
