#include "json.h"
#include "buf.h"

#include <ctype.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define JSON_MAX_DEPTH 128

static JsonValue *alloc_val(JsonType t) {
    JsonValue *v = (JsonValue *)calloc(1, sizeof(JsonValue));
    if (v) v->type = t;
    return v;
}

JsonValue *json_new_null(void) { return alloc_val(JSON_NULL); }

JsonValue *json_new_bool(bool b) {
    JsonValue *v = alloc_val(JSON_BOOL);
    if (v) v->u.b = b;
    return v;
}

JsonValue *json_new_int(int64_t i) {
    JsonValue *v = alloc_val(JSON_INT);
    if (v) v->u.i = i;
    return v;
}

JsonValue *json_new_uint(uint64_t u) {
    if (u <= (uint64_t)INT64_MAX) return json_new_int((int64_t)u);
    JsonValue *v = alloc_val(JSON_UINT);
    if (v) v->u.u = u;
    return v;
}

JsonValue *json_new_double(double d) {
    if (!isfinite(d)) return json_new_null();
    JsonValue *v = alloc_val(JSON_DOUBLE);
    if (v) v->u.d = d;
    return v;
}

JsonValue *json_new_string_len(const char *s, size_t len) {
    JsonValue *v = alloc_val(JSON_STRING);
    if (!v) return NULL;
    char *p = (char *)malloc(len + 1);
    if (!p) {
        free(v);
        return NULL;
    }
    if (len > 0 && s) memcpy(p, s, len);
    p[len] = '\0';
    v->u.str.ptr = p;
    v->u.str.len = len;
    return v;
}

JsonValue *json_new_string(const char *s) {
    if (!s) s = "";
    return json_new_string_len(s, strlen(s));
}

JsonValue *json_new_array(void) { return alloc_val(JSON_ARRAY); }
JsonValue *json_new_object(void) { return alloc_val(JSON_OBJECT); }

void json_free(JsonValue *v) {
    if (!v) return;
    switch (v->type) {
        case JSON_STRING:
            free(v->u.str.ptr);
            break;
        case JSON_ARRAY:
            for (size_t i = 0; i < v->u.arr.len; i++) json_free(v->u.arr.items[i]);
            free(v->u.arr.items);
            break;
        case JSON_OBJECT:
            for (size_t i = 0; i < v->u.obj.len; i++) {
                free(v->u.obj.members[i].key);
                json_free(v->u.obj.members[i].value);
            }
            free(v->u.obj.members);
            break;
        default:
            break;
    }
    free(v);
}

JsonValue *json_clone(const JsonValue *v) {
    if (!v) return NULL;
    switch (v->type) {
        case JSON_NULL: return json_new_null();
        case JSON_BOOL: return json_new_bool(v->u.b);
        case JSON_INT: return json_new_int(v->u.i);
        case JSON_UINT: return json_new_uint(v->u.u);
        case JSON_DOUBLE: return json_new_double(v->u.d);
        case JSON_STRING: return json_new_string_len(v->u.str.ptr, v->u.str.len);
        case JSON_ARRAY: {
            JsonValue *a = json_new_array();
            if (!a) return NULL;
            for (size_t i = 0; i < v->u.arr.len; i++) {
                JsonValue *c = json_clone(v->u.arr.items[i]);
                if (!c || !json_array_push(a, c)) {
                    json_free(c);
                    json_free(a);
                    return NULL;
                }
            }
            return a;
        }
        case JSON_OBJECT: {
            JsonValue *o = json_new_object();
            if (!o) return NULL;
            for (size_t i = 0; i < v->u.obj.len; i++) {
                JsonValue *c = json_clone(v->u.obj.members[i].value);
                if (!c || !json_object_set_len(o, v->u.obj.members[i].key, v->u.obj.members[i].key_len, c)) {
                    json_free(c);
                    json_free(o);
                    return NULL;
                }
            }
            return o;
        }
    }
    return NULL;
}

static bool num_equals(const JsonValue *a, const JsonValue *b) {
    if (a->type == JSON_INT && b->type == JSON_INT) return a->u.i == b->u.i;
    if (a->type == JSON_UINT && b->type == JSON_UINT) return a->u.u == b->u.u;
    if (a->type == JSON_INT && b->type == JSON_UINT) return a->u.i >= 0 && (uint64_t)a->u.i == b->u.u;
    if (a->type == JSON_UINT && b->type == JSON_INT) return b->u.i >= 0 && a->u.u == (uint64_t)b->u.i;
    double da = 0.0, db = 0.0;
    if (!json_as_f64(a, &da) || !json_as_f64(b, &db)) return false;
    return da == db;
}

static bool is_num_type(JsonType t) {
    return t == JSON_INT || t == JSON_UINT || t == JSON_DOUBLE;
}

bool json_equals(const JsonValue *a, const JsonValue *b) {
    if (a == b) return true;
    if (!a || !b) return false;
    if (is_num_type(a->type) && is_num_type(b->type)) return num_equals(a, b);
    if (a->type != b->type) return false;
    switch (a->type) {
        case JSON_NULL: return true;
        case JSON_BOOL: return a->u.b == b->u.b;
        case JSON_STRING:
            return a->u.str.len == b->u.str.len &&
                   (a->u.str.len == 0 || memcmp(a->u.str.ptr, b->u.str.ptr, a->u.str.len) == 0);
        case JSON_ARRAY:
            if (a->u.arr.len != b->u.arr.len) return false;
            for (size_t i = 0; i < a->u.arr.len; i++) {
                if (!json_equals(a->u.arr.items[i], b->u.arr.items[i])) return false;
            }
            return true;
        case JSON_OBJECT:
            if (a->u.obj.len != b->u.obj.len) return false;
            for (size_t i = 0; i < a->u.obj.len; i++) {
                const JsonMember *ma = &a->u.obj.members[i];
                bool found = false;
                for (size_t j = 0; j < b->u.obj.len; j++) {
                    const JsonMember *mb = &b->u.obj.members[j];
                    if (ma->key_len == mb->key_len &&
                        (ma->key_len == 0 || memcmp(ma->key, mb->key, ma->key_len) == 0)) {
                        if (!json_equals(ma->value, mb->value)) return false;
                        found = true;
                        break;
                    }
                }
                if (!found) return false;
            }
            return true;
        default:
            return false;
    }
}

bool json_array_push(JsonValue *arr, JsonValue *item) {
    if (!arr || arr->type != JSON_ARRAY || !item) return false;
    if (arr->u.arr.len == arr->u.arr.cap) {
        size_t next = arr->u.arr.cap ? arr->u.arr.cap * 2 : 8;
        JsonValue **p = (JsonValue **)realloc(arr->u.arr.items, next * sizeof(JsonValue *));
        if (!p) return false;
        arr->u.arr.items = p;
        arr->u.arr.cap = next;
    }
    arr->u.arr.items[arr->u.arr.len++] = item;
    return true;
}

size_t json_array_len(const JsonValue *arr) {
    return (arr && arr->type == JSON_ARRAY) ? arr->u.arr.len : 0;
}

JsonValue *json_array_get(const JsonValue *arr, size_t idx) {
    if (!arr || arr->type != JSON_ARRAY || idx >= arr->u.arr.len) return NULL;
    return arr->u.arr.items[idx];
}

bool json_object_set_len(JsonValue *obj, const char *key, size_t key_len, JsonValue *val) {
    if (!obj || obj->type != JSON_OBJECT || !key || !val) return false;
    for (size_t i = 0; i < obj->u.obj.len; i++) {
        if (obj->u.obj.members[i].key_len == key_len &&
            (key_len == 0 || memcmp(obj->u.obj.members[i].key, key, key_len) == 0)) {
            json_free(obj->u.obj.members[i].value);
            obj->u.obj.members[i].value = val;
            return true;
        }
    }
    if (obj->u.obj.len == obj->u.obj.cap) {
        size_t next = obj->u.obj.cap ? obj->u.obj.cap * 2 : 8;
        JsonMember *p = (JsonMember *)realloc(obj->u.obj.members, next * sizeof(JsonMember));
        if (!p) return false;
        obj->u.obj.members = p;
        obj->u.obj.cap = next;
    }
    char *kcopy = (char *)malloc(key_len + 1);
    if (!kcopy) return false;
    if (key_len > 0) memcpy(kcopy, key, key_len);
    kcopy[key_len] = '\0';
    obj->u.obj.members[obj->u.obj.len].key = kcopy;
    obj->u.obj.members[obj->u.obj.len].key_len = key_len;
    obj->u.obj.members[obj->u.obj.len].value = val;
    obj->u.obj.len++;
    return true;
}

bool json_object_set(JsonValue *obj, const char *key, JsonValue *val) {
    if (!key) return false;
    return json_object_set_len(obj, key, strlen(key), val);
}

bool json_object_set_null(JsonValue *obj, const char *key) {
    JsonValue *v = json_new_null();
    if (!v) return false;
    if (!json_object_set(obj, key, v)) { json_free(v); return false; }
    return true;
}

bool json_object_set_bool(JsonValue *obj, const char *key, bool b) {
    JsonValue *v = json_new_bool(b);
    if (!v) return false;
    if (!json_object_set(obj, key, v)) { json_free(v); return false; }
    return true;
}

bool json_object_set_int(JsonValue *obj, const char *key, int64_t i) {
    JsonValue *v = json_new_int(i);
    if (!v) return false;
    if (!json_object_set(obj, key, v)) { json_free(v); return false; }
    return true;
}

bool json_object_set_uint(JsonValue *obj, const char *key, uint64_t u) {
    JsonValue *v = json_new_uint(u);
    if (!v) return false;
    if (!json_object_set(obj, key, v)) { json_free(v); return false; }
    return true;
}

bool json_object_set_double(JsonValue *obj, const char *key, double d) {
    JsonValue *v = json_new_double(d);
    if (!v) return false;
    if (!json_object_set(obj, key, v)) { json_free(v); return false; }
    return true;
}

bool json_object_set_str(JsonValue *obj, const char *key, const char *s) {
    JsonValue *v = json_new_string(s ? s : "");
    if (!v) return false;
    if (!json_object_set(obj, key, v)) { json_free(v); return false; }
    return true;
}

bool json_object_remove(JsonValue *obj, const char *key) {
    if (!obj || obj->type != JSON_OBJECT || !key) return false;
    size_t klen = strlen(key);
    for (size_t i = 0; i < obj->u.obj.len; i++) {
        if (obj->u.obj.members[i].key_len == klen &&
            (klen == 0 || memcmp(obj->u.obj.members[i].key, key, klen) == 0)) {
            free(obj->u.obj.members[i].key);
            json_free(obj->u.obj.members[i].value);
            for (size_t j = i + 1; j < obj->u.obj.len; j++) {
                obj->u.obj.members[j - 1] = obj->u.obj.members[j];
            }
            obj->u.obj.len--;
            return true;
        }
    }
    return false;
}

JsonValue *json_get(const JsonValue *obj, const char *key) {
    if (!obj || obj->type != JSON_OBJECT || !key) return NULL;
    size_t klen = strlen(key);
    for (size_t i = 0; i < obj->u.obj.len; i++) {
        if (obj->u.obj.members[i].key_len == klen &&
            (klen == 0 || memcmp(obj->u.obj.members[i].key, key, klen) == 0)) {
            return obj->u.obj.members[i].value;
        }
    }
    return NULL;
}

const char *json_as_str(const JsonValue *v, size_t *len_out) {
    if (!v || v->type != JSON_STRING) return NULL;
    if (len_out) *len_out = v->u.str.len;
    return v->u.str.ptr;
}

const char *json_get_str(const JsonValue *obj, const char *key) {
    const JsonValue *v = json_get(obj, key);
    if (!v || v->type != JSON_STRING) return NULL;
    if (memchr(v->u.str.ptr, '\0', v->u.str.len) != NULL) return NULL;
    return v->u.str.ptr;
}

bool json_get_bool(const JsonValue *obj, const char *key, bool def_val) {
    const JsonValue *v = json_get(obj, key);
    if (!v || v->type != JSON_BOOL) return def_val;
    return v->u.b;
}

bool json_as_i64(const JsonValue *v, int64_t *out) {
    if (!v) return false;
    if (v->type == JSON_INT) {
        if (out) *out = v->u.i;
        return true;
    }
    if (v->type == JSON_UINT && v->u.u <= (uint64_t)INT64_MAX) {
        if (out) *out = (int64_t)v->u.u;
        return true;
    }
    if (v->type == JSON_DOUBLE && isfinite(v->u.d) &&
        v->u.d >= -9223372036854775808.0 && v->u.d < 9223372036854775808.0 &&
        floor(v->u.d) == v->u.d) {
        if (out) *out = (int64_t)v->u.d;
        return true;
    }
    return false;
}

bool json_as_u64(const JsonValue *v, uint64_t *out) {
    if (!v) return false;
    if (v->type == JSON_UINT) {
        if (out) *out = v->u.u;
        return true;
    }
    if (v->type == JSON_INT && v->u.i >= 0) {
        if (out) *out = (uint64_t)v->u.i;
        return true;
    }
    if (v->type == JSON_DOUBLE && isfinite(v->u.d) &&
        v->u.d >= 0.0 && v->u.d < 18446744073709551616.0 &&
        floor(v->u.d) == v->u.d) {
        if (out) *out = (uint64_t)v->u.d;
        return true;
    }
    return false;
}

bool json_as_f64(const JsonValue *v, double *out) {
    if (!v) return false;
    if (v->type == JSON_DOUBLE) { if (out) *out = v->u.d; return true; }
    if (v->type == JSON_INT) { if (out) *out = (double)v->u.i; return true; }
    if (v->type == JSON_UINT) { if (out) *out = (double)v->u.u; return true; }
    return false;
}

int64_t json_get_i64(const JsonValue *obj, const char *key, int64_t def_val) {
    int64_t val = def_val;
    if (json_as_i64(json_get(obj, key), &val)) return val;
    return def_val;
}

uint64_t json_get_u64(const JsonValue *obj, const char *key, uint64_t def_val) {
    uint64_t val = def_val;
    if (json_as_u64(json_get(obj, key), &val)) return val;
    return def_val;
}

bool json_is_null(const JsonValue *v) { return !v || v->type == JSON_NULL; }
bool json_is_object(const JsonValue *v) { return v && v->type == JSON_OBJECT; }
bool json_is_array(const JsonValue *v) { return v && v->type == JSON_ARRAY; }
bool json_is_string(const JsonValue *v) { return v && v->type == JSON_STRING; }

typedef struct {
    const uint8_t *src;
    size_t len;
    size_t pos;
    int depth;
    const char *err;
} Parser;

static void skip_ws(Parser *p) {
    while (p->pos < p->len) {
        uint8_t c = p->src[p->pos];
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') p->pos++;
        else break;
    }
}

static int hex_digit(uint8_t c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool parse_u16_hex(Parser *p, uint16_t *out) {
    if (p->pos + 4 > p->len) return false;
    uint16_t val = 0;
    for (int i = 0; i < 4; i++) {
        int d = hex_digit(p->src[p->pos++]);
        if (d < 0) return false;
        val = (uint16_t)((val << 4) | (uint16_t)d);
    }
    *out = val;
    return true;
}

static bool append_utf8_cp(Buf *b, uint32_t cp) {
    uint8_t tmp[4];
    if (cp <= 0x7F) {
        tmp[0] = (uint8_t)cp;
        return buf_push_bytes(b, tmp, 1);
    } else if (cp <= 0x7FF) {
        tmp[0] = (uint8_t)(0xC0 | (cp >> 6));
        tmp[1] = (uint8_t)(0x80 | (cp & 0x3F));
        return buf_push_bytes(b, tmp, 2);
    } else if (cp <= 0xFFFF) {
        if (cp >= 0xD800 && cp <= 0xDFFF) return false;
        tmp[0] = (uint8_t)(0xE0 | (cp >> 12));
        tmp[1] = (uint8_t)(0x80 | ((cp >> 6) & 0x3F));
        tmp[2] = (uint8_t)(0x80 | (cp & 0x3F));
        return buf_push_bytes(b, tmp, 3);
    } else if (cp <= 0x10FFFF) {
        tmp[0] = (uint8_t)(0xF0 | (cp >> 18));
        tmp[1] = (uint8_t)(0x80 | ((cp >> 12) & 0x3F));
        tmp[2] = (uint8_t)(0x80 | ((cp >> 6) & 0x3F));
        tmp[3] = (uint8_t)(0x80 | (cp & 0x3F));
        return buf_push_bytes(b, tmp, 4);
    }
    return false;
}

static bool parse_raw_string(Parser *p, char **out_ptr, size_t *out_len) {
    if (p->pos >= p->len || p->src[p->pos] != '"') {
        p->err = "expected string";
        return false;
    }
    p->pos++;
    Buf b;
    buf_init(&b);
    while (p->pos < p->len) {
        uint8_t c = p->src[p->pos++];
        if (c == '"') {
            *out_len = b.len;
            *out_ptr = buf_detach(&b);
            return *out_ptr != NULL;
        }
        if (c < 0x20) {
            p->err = "control character in string";
            buf_free(&b);
            return false;
        }
        if (c == '\\') {
            if (p->pos >= p->len) {
                p->err = "unterminated escape";
                buf_free(&b);
                return false;
            }
            uint8_t esc = p->src[p->pos++];
            switch (esc) {
                case '"': if (!buf_push_char(&b, '"')) { buf_free(&b); return false; } break;
                case '\\': if (!buf_push_char(&b, '\\')) { buf_free(&b); return false; } break;
                case '/': if (!buf_push_char(&b, '/')) { buf_free(&b); return false; } break;
                case 'b': if (!buf_push_char(&b, '\b')) { buf_free(&b); return false; } break;
                case 'f': if (!buf_push_char(&b, '\f')) { buf_free(&b); return false; } break;
                case 'n': if (!buf_push_char(&b, '\n')) { buf_free(&b); return false; } break;
                case 'r': if (!buf_push_char(&b, '\r')) { buf_free(&b); return false; } break;
                case 't': if (!buf_push_char(&b, '\t')) { buf_free(&b); return false; } break;
                case 'u': {
                    uint16_t u1 = 0;
                    if (!parse_u16_hex(p, &u1)) {
                        p->err = "invalid unicode escape";
                        buf_free(&b);
                        return false;
                    }
                    uint32_t cp = u1;
                    if (u1 >= 0xD800 && u1 <= 0xDBFF) {
                        if (p->pos + 2 > p->len || p->src[p->pos] != '\\' || p->src[p->pos + 1] != 'u') {
                            p->err = "unpaired high surrogate";
                            buf_free(&b);
                            return false;
                        }
                        p->pos += 2;
                        uint16_t u2 = 0;
                        if (!parse_u16_hex(p, &u2) || u2 < 0xDC00 || u2 > 0xDFFF) {
                            p->err = "invalid low surrogate";
                            buf_free(&b);
                            return false;
                        }
                        cp = 0x10000u + (((uint32_t)(u1 - 0xD800u) << 10) | (uint32_t)(u2 - 0xDC00u));
                    } else if (u1 >= 0xDC00 && u1 <= 0xDFFF) {
                        p->err = "unpaired low surrogate";
                        buf_free(&b);
                        return false;
                    }
                    if (!append_utf8_cp(&b, cp)) {
                        buf_free(&b);
                        return false;
                    }
                    break;
                }
                default:
                    p->err = "invalid escape character";
                    buf_free(&b);
                    return false;
            }
        } else if (c < 0x80) {
            if (!buf_push_char(&b, (char)c)) { buf_free(&b); return false; }
        } else {
            size_t need = 0;
            if ((c & 0xE0) == 0xC0) need = 2;
            else if ((c & 0xF0) == 0xE0) need = 3;
            else if ((c & 0xF8) == 0xF0) need = 4;
            else {
                p->err = "invalid UTF-8 in string";
                buf_free(&b);
                return false;
            }
            if (p->pos - 1 + need > p->len) {
                p->err = "truncated UTF-8 in string";
                buf_free(&b);
                return false;
            }
            if (!rapier_utf8_valid(p->src + p->pos - 1, need, NULL, NULL)) {
                p->err = "invalid UTF-8 sequence";
                buf_free(&b);
                return false;
            }
            if (!buf_push_bytes(&b, p->src + p->pos - 1, need)) {
                buf_free(&b);
                return false;
            }
            p->pos += (need - 1);
        }
    }
    p->err = "unterminated string";
    buf_free(&b);
    return false;
}

static JsonValue *parse_value(Parser *p);

static JsonValue *parse_number(Parser *p) {
    size_t start = p->pos;
    bool neg = false;
    if (p->pos < p->len && p->src[p->pos] == '-') {
        neg = true;
        p->pos++;
    }
    if (p->pos >= p->len) {
        p->err = "invalid number";
        return NULL;
    }
    if (p->src[p->pos] == '0') {
        p->pos++;
        if (p->pos < p->len && p->src[p->pos] >= '0' && p->src[p->pos] <= '9') {
            p->err = "leading zero in number";
            return NULL;
        }
    } else if (p->src[p->pos] >= '1' && p->src[p->pos] <= '9') {
        while (p->pos < p->len && p->src[p->pos] >= '0' && p->src[p->pos] <= '9') p->pos++;
    } else {
        p->err = "expected digit";
        return NULL;
    }
    bool is_float = false;
    if (p->pos < p->len && p->src[p->pos] == '.') {
        is_float = true;
        p->pos++;
        if (p->pos >= p->len || p->src[p->pos] < '0' || p->src[p->pos] > '9') {
            p->err = "expected digit after decimal";
            return NULL;
        }
        while (p->pos < p->len && p->src[p->pos] >= '0' && p->src[p->pos] <= '9') p->pos++;
    }
    if (p->pos < p->len && (p->src[p->pos] == 'e' || p->src[p->pos] == 'E')) {
        is_float = true;
        p->pos++;
        if (p->pos < p->len && (p->src[p->pos] == '+' || p->src[p->pos] == '-')) p->pos++;
        if (p->pos >= p->len || p->src[p->pos] < '0' || p->src[p->pos] > '9') {
            p->err = "expected digit in exponent";
            return NULL;
        }
        while (p->pos < p->len && p->src[p->pos] >= '0' && p->src[p->pos] <= '9') p->pos++;
    }
    size_t nlen = p->pos - start;
    char stack_buf[128];
    char *num_str = (nlen < sizeof(stack_buf)) ? stack_buf : (char *)malloc(nlen + 1);
    if (!num_str) return NULL;
    memcpy(num_str, p->src + start, nlen);
    num_str[nlen] = '\0';

    JsonValue *res = NULL;
    if (!is_float) {
        if (neg) {
            if (nlen == 2 && num_str[1] == '0') {
                res = json_new_int(0);
            } else {
                errno = 0;
                char *endp = NULL;
                long long iv = strtoll(num_str, &endp, 10);
                if (errno == 0 && endp == num_str + nlen) {
                    res = json_new_int((int64_t)iv);
                } else {
                    is_float = true;
                }
            }
        } else {
            errno = 0;
            char *endp = NULL;
            unsigned long long uv = strtoull(num_str, &endp, 10);
            if (errno == 0 && endp == num_str + nlen) {
                res = json_new_uint((uint64_t)uv);
            } else {
                is_float = true;
            }
        }
    }
    if (is_float && !res) {
        errno = 0;
        char *endp = NULL;
        double dv = strtod(num_str, &endp);
        if (endp != num_str + nlen || !isfinite(dv)) {
            if (num_str != stack_buf) free(num_str);
            p->err = "number out of range";
            return NULL;
        }
        res = json_new_double(dv);
    }
    if (num_str != stack_buf) free(num_str);
    return res;
}

static JsonValue *parse_array(Parser *p) {
    if (p->depth >= JSON_MAX_DEPTH) {
        p->err = "maximum nesting depth exceeded";
        return NULL;
    }
    p->depth++;
    p->pos++;
    JsonValue *arr = json_new_array();
    if (!arr) { p->depth--; return NULL; }
    skip_ws(p);
    if (p->pos < p->len && p->src[p->pos] == ']') {
        p->pos++;
        p->depth--;
        return arr;
    }
    for (;;) {
        skip_ws(p);
        JsonValue *item = parse_value(p);
        if (!item || !json_array_push(arr, item)) {
            json_free(item);
            json_free(arr);
            p->depth--;
            return NULL;
        }
        skip_ws(p);
        if (p->pos >= p->len) {
            p->err = "unterminated array";
            json_free(arr);
            p->depth--;
            return NULL;
        }
        if (p->src[p->pos] == ']') {
            p->pos++;
            p->depth--;
            return arr;
        }
        if (p->src[p->pos] != ',') {
            p->err = "expected ',' or ']'";
            json_free(arr);
            p->depth--;
            return NULL;
        }
        p->pos++;
    }
}

static JsonValue *parse_object(Parser *p) {
    if (p->depth >= JSON_MAX_DEPTH) {
        p->err = "maximum nesting depth exceeded";
        return NULL;
    }
    p->depth++;
    p->pos++;
    JsonValue *obj = json_new_object();
    if (!obj) { p->depth--; return NULL; }
    skip_ws(p);
    if (p->pos < p->len && p->src[p->pos] == '}') {
        p->pos++;
        p->depth--;
        return obj;
    }
    for (;;) {
        skip_ws(p);
        char *key = NULL;
        size_t key_len = 0;
        if (!parse_raw_string(p, &key, &key_len)) {
            json_free(obj);
            p->depth--;
            return NULL;
        }
        skip_ws(p);
        if (p->pos >= p->len || p->src[p->pos] != ':') {
            free(key);
            json_free(obj);
            p->err = "expected ':'";
            p->depth--;
            return NULL;
        }
        p->pos++;
        skip_ws(p);
        JsonValue *val = parse_value(p);
        if (!val || !json_object_set_len(obj, key, key_len, val)) {
            free(key);
            json_free(val);
            json_free(obj);
            p->depth--;
            return NULL;
        }
        free(key);
        skip_ws(p);
        if (p->pos >= p->len) {
            p->err = "unterminated object";
            json_free(obj);
            p->depth--;
            return NULL;
        }
        if (p->src[p->pos] == '}') {
            p->pos++;
            p->depth--;
            return obj;
        }
        if (p->src[p->pos] != ',') {
            p->err = "expected ',' or '}'";
            json_free(obj);
            p->depth--;
            return NULL;
        }
        p->pos++;
    }
}

static JsonValue *parse_value(Parser *p) {
    skip_ws(p);
    if (p->pos >= p->len) {
        p->err = "unexpected end of JSON";
        return NULL;
    }
    uint8_t c = p->src[p->pos];
    if (c == 'n') {
        if (p->pos + 4 <= p->len && memcmp(p->src + p->pos, "null", 4) == 0) {
            p->pos += 4;
            return json_new_null();
        }
        p->err = "invalid literal";
        return NULL;
    }
    if (c == 't') {
        if (p->pos + 4 <= p->len && memcmp(p->src + p->pos, "true", 4) == 0) {
            p->pos += 4;
            return json_new_bool(true);
        }
        p->err = "invalid literal";
        return NULL;
    }
    if (c == 'f') {
        if (p->pos + 5 <= p->len && memcmp(p->src + p->pos, "false", 5) == 0) {
            p->pos += 5;
            return json_new_bool(false);
        }
        p->err = "invalid literal";
        return NULL;
    }
    if (c == '"') {
        char *s = NULL;
        size_t slen = 0;
        if (!parse_raw_string(p, &s, &slen)) return NULL;
        JsonValue *v = alloc_val(JSON_STRING);
        if (!v) { free(s); return NULL; }
        v->u.str.ptr = s;
        v->u.str.len = slen;
        return v;
    }
    if (c == '[') return parse_array(p);
    if (c == '{') return parse_object(p);
    if (c == '-' || (c >= '0' && c <= '9')) return parse_number(p);
    p->err = "unexpected character";
    return NULL;
}

JsonValue *json_parse(const char *data, size_t len, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!data) {
        if (err_out) *err_out = rapier_strdup("null input");
        return NULL;
    }
    Parser p = {(const uint8_t *)data, len, 0, 0, NULL};
    JsonValue *v = parse_value(&p);
    if (!v) {
        if (err_out) *err_out = rapier_strdup(p.err ? p.err : "parse error");
        return NULL;
    }
    skip_ws(&p);
    if (p.pos != p.len) {
        json_free(v);
        if (err_out) *err_out = rapier_strdup("trailing characters after JSON value");
        return NULL;
    }
    return v;
}

JsonValue *json_parse_cstr(const char *s, char **err_out) {
    if (!s) {
        if (err_out) *err_out = rapier_strdup("null input");
        return NULL;
    }
    return json_parse(s, strlen(s), err_out);
}

static bool write_escaped_str(Buf *b, const char *s, size_t len) {
    if (!buf_push_char(b, '"')) return false;
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        switch (c) {
            case '"': if (!buf_push_str(b, "\\\"")) return false; break;
            case '\\': if (!buf_push_str(b, "\\\\")) return false; break;
            case '\b': if (!buf_push_str(b, "\\b")) return false; break;
            case '\f': if (!buf_push_str(b, "\\f")) return false; break;
            case '\n': if (!buf_push_str(b, "\\n")) return false; break;
            case '\r': if (!buf_push_str(b, "\\r")) return false; break;
            case '\t': if (!buf_push_str(b, "\\t")) return false; break;
            default:
                if (c < 0x20) {
                    if (!buf_printf(b, "\\u%04x", (unsigned int)c)) return false;
                } else {
                    if (!buf_push_char(b, (char)c)) return false;
                }
                break;
        }
    }
    return buf_push_char(b, '"');
}

static bool serialize_val(Buf *b, const JsonValue *v) {
    if (!v) return buf_push_str(b, "null");
    switch (v->type) {
        case JSON_NULL:
            return buf_push_str(b, "null");
        case JSON_BOOL:
            return buf_push_str(b, v->u.b ? "true" : "false");
        case JSON_INT:
            return buf_printf(b, "%lld", (long long)v->u.i);
        case JSON_UINT:
            return buf_printf(b, "%llu", (unsigned long long)v->u.u);
        case JSON_DOUBLE: {
            if (!isfinite(v->u.d)) return buf_push_str(b, "null");
            double d = (v->u.d == 0.0) ? 0.0 : v->u.d;
            char tmp[64];
            snprintf(tmp, sizeof(tmp), "%.17g", d);
            return buf_push_str(b, tmp);
        }
        case JSON_STRING:
            return write_escaped_str(b, v->u.str.ptr, v->u.str.len);
        case JSON_ARRAY:
            if (!buf_push_char(b, '[')) return false;
            for (size_t i = 0; i < v->u.arr.len; i++) {
                if (i > 0 && !buf_push_char(b, ',')) return false;
                if (!serialize_val(b, v->u.arr.items[i])) return false;
            }
            return buf_push_char(b, ']');
        case JSON_OBJECT:
            if (!buf_push_char(b, '{')) return false;
            for (size_t i = 0; i < v->u.obj.len; i++) {
                if (i > 0 && !buf_push_char(b, ',')) return false;
                if (!write_escaped_str(b, v->u.obj.members[i].key, v->u.obj.members[i].key_len)) return false;
                if (!buf_push_char(b, ':')) return false;
                if (!serialize_val(b, v->u.obj.members[i].value)) return false;
            }
            return buf_push_char(b, '}');
    }
    return false;
}

char *json_stringify(const JsonValue *v, size_t *out_len) {
    Buf b;
    buf_init(&b);
    if (!serialize_val(&b, v)) {
        buf_free(&b);
        return NULL;
    }
    if (out_len) *out_len = b.len;
    return buf_detach(&b);
}
