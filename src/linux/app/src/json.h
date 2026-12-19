#ifndef RAPIER_JSON_H
#define RAPIER_JSON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum {
    JSON_NULL = 0,
    JSON_BOOL,
    JSON_INT,
    JSON_UINT,
    JSON_DOUBLE,
    JSON_STRING,
    JSON_ARRAY,
    JSON_OBJECT
} JsonType;

typedef struct JsonValue JsonValue;

typedef struct {
    char *key;
    size_t key_len;
    JsonValue *value;
} JsonMember;

struct JsonValue {
    JsonType type;
    union {
        bool b;
        int64_t i;
        uint64_t u;
        double d;
        struct {
            char *ptr;
            size_t len;
        } str;
        struct {
            JsonValue **items;
            size_t len;
            size_t cap;
        } arr;
        struct {
            JsonMember *members;
            size_t len;
            size_t cap;
        } obj;
    } u;
};

JsonValue *json_new_null(void);
JsonValue *json_new_bool(bool b);
JsonValue *json_new_int(int64_t i);
JsonValue *json_new_uint(uint64_t u);
JsonValue *json_new_double(double d);
JsonValue *json_new_string(const char *s);
JsonValue *json_new_string_len(const char *s, size_t len);
JsonValue *json_new_array(void);
JsonValue *json_new_object(void);

void json_free(JsonValue *v);
JsonValue *json_clone(const JsonValue *v);
bool json_equals(const JsonValue *a, const JsonValue *b);

bool json_array_push(JsonValue *arr, JsonValue *item);
size_t json_array_len(const JsonValue *arr);
JsonValue *json_array_get(const JsonValue *arr, size_t idx);

bool json_object_set_len(JsonValue *obj, const char *key, size_t key_len, JsonValue *val);
bool json_object_set(JsonValue *obj, const char *key, JsonValue *val);
bool json_object_set_null(JsonValue *obj, const char *key);
bool json_object_set_bool(JsonValue *obj, const char *key, bool b);
bool json_object_set_int(JsonValue *obj, const char *key, int64_t i);
bool json_object_set_uint(JsonValue *obj, const char *key, uint64_t u);
bool json_object_set_double(JsonValue *obj, const char *key, double d);
bool json_object_set_str(JsonValue *obj, const char *key, const char *s);
bool json_object_remove(JsonValue *obj, const char *key);

JsonValue *json_get(const JsonValue *obj, const char *key);
const char *json_as_str(const JsonValue *v, size_t *len_out);
const char *json_get_str(const JsonValue *obj, const char *key);
bool json_get_bool(const JsonValue *obj, const char *key, bool def_val);
bool json_as_i64(const JsonValue *v, int64_t *out);
bool json_as_u64(const JsonValue *v, uint64_t *out);
bool json_as_f64(const JsonValue *v, double *out);
int64_t json_get_i64(const JsonValue *obj, const char *key, int64_t def_val);
uint64_t json_get_u64(const JsonValue *obj, const char *key, uint64_t def_val);
bool json_is_null(const JsonValue *v);
bool json_is_object(const JsonValue *v);
bool json_is_array(const JsonValue *v);
bool json_is_string(const JsonValue *v);

JsonValue *json_parse(const char *data, size_t len, char **err_out);
JsonValue *json_parse_cstr(const char *s, char **err_out);
char *json_stringify(const JsonValue *v, size_t *out_len);

#endif
