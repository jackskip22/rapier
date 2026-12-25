#pragma once
#include <glib.h>

typedef enum { JSON_NULL, JSON_BOOL, JSON_NUMBER, JSON_STRING, JSON_ARRAY, JSON_OBJECT } JsonType;

typedef struct Json {
    JsonType type;
    char *name;
    char *string;
    double number;
    GPtrArray *items;
    const char *raw;
    gsize raw_length;
} Json;

Json *json_parse(const char *text, gsize length);
void json_free(Json *value);
G_DEFINE_AUTOPTR_CLEANUP_FUNC(Json, json_free)

const Json *json_get(const Json *value, const char *path);
const char *json_string(const Json *value, const char *path);
const char *json_text(const Json *value, const char *path);
gboolean json_true(const Json *value, const char *path);
gint64 json_int(const Json *value, const char *path, gint64 otherwise);
char *json_raw(const Json *value, const char *path, const char *otherwise);

char *json_quote(const char *text);
char *json_make(const char *format, ...);
