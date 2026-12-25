#include "json.h"
#include <math.h>
#include <string.h>

typedef struct {
    const char *at, *end;
    int depth;
} Reader;

void json_free(Json *value) {
    if (!value) return;
    g_free(value->name);
    g_free(value->string);
    if (value->items) g_ptr_array_unref(value->items);
    g_free(value);
}

static void skip_space(Reader *r) {
    while (r->at < r->end && strchr(" \t\r\n", *r->at) && *r->at) r->at++;
}

static gboolean take(Reader *r, char c) {
    skip_space(r);
    if (r->at == r->end || *r->at != c) return FALSE;
    r->at++;
    return TRUE;
}

static gboolean read_hex(Reader *r, gunichar *out) {
    if (r->end - r->at < 4) return FALSE;
    *out = 0;
    for (int i = 0; i < 4; i++) {
        int digit = g_ascii_xdigit_value(*r->at++);
        if (digit < 0) return FALSE;
        *out = *out * 16 + (gunichar)digit;
    }
    return TRUE;
}

static char *read_string(Reader *r) {
    const char *stop = r->at;
    while (stop < r->end && *stop != '"') stop += *stop == '\\' ? 2 : 1;
    if (stop >= r->end) return NULL;
    GString *out = g_string_sized_new((gsize)(stop - r->at));
    while (*r->at != '"') {
        const char *plain = r->at;
        while (*r->at != '"' && *r->at != '\\') r->at++;
        g_string_append_len(out, plain, r->at - plain);
        if (*r->at == '"') break;
        char c = r->at[1];
        r->at += 2;
        if (c == 'u') {
            gunichar unit, low;
            if (!read_hex(r, &unit)) goto bad;
            if (unit >= 0xD800 && unit < 0xDC00 && r->end - r->at >= 6 && r->at[0] == '\\' && r->at[1] == 'u') {
                Reader ahead = {r->at + 2, r->end, 0};
                if (read_hex(&ahead, &low) && low >= 0xDC00 && low < 0xE000) {
                    unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                    r->at = ahead.at;
                }
            }
            g_string_append_unichar(out, unit >= 0xD800 && unit < 0xE000 ? 0xFFFD : unit);
            continue;
        }
        const char *from = "\"\\/bfnrt", *found = c ? strchr(from, c) : NULL;
        if (!found) goto bad;
        g_string_append_c(out, "\"\\/\b\f\n\r\t"[found - from]);
    }
    r->at++;
    return g_string_free(out, FALSE);
bad:
    g_string_free(out, TRUE);
    return NULL;
}

static Json *read_value(Reader *r) {
    skip_space(r);
    if (r->at == r->end || r->depth > 100) return NULL;
    g_autoptr(Json) value = g_new0(Json, 1);
    value->raw = r->at;
    char c = *r->at;
    if (c == '{' || c == '[') {
        char close = c == '{' ? '}' : ']';
        value->type = c == '{' ? JSON_OBJECT : JSON_ARRAY;
        value->items = g_ptr_array_new_with_free_func((GDestroyNotify)json_free);
        r->at++;
        r->depth++;
        while (!take(r, close)) {
            g_autofree char *name = NULL;
            if (value->items->len && !take(r, ',')) return NULL;
            if (c == '{' && (!take(r, '"') || !(name = read_string(r)) || !take(r, ':'))) return NULL;
            Json *item = read_value(r);
            if (!item) return NULL;
            item->name = g_steal_pointer(&name);
            g_ptr_array_add(value->items, item);
        }
        r->depth--;
    } else if (c == '"') {
        r->at++;
        value->type = JSON_STRING;
        if (!(value->string = read_string(r))) return NULL;
    } else if (c == '-' || g_ascii_isdigit(c)) {
        const char *start = r->at;
        while (r->at < r->end && *r->at && strchr("+-.0123456789eE", *r->at)) r->at++;
        value->type = JSON_NUMBER;
        value->string = g_strndup(start, (gsize)(r->at - start));
        char *stop;
        value->number = g_ascii_strtod(value->string, &stop);
        if (*stop) return NULL;
    } else {
        static const char *const words[] = {"null", "false", "true"};
        int i = 0;
        while (i < 3 && !((gsize)(r->end - r->at) >= strlen(words[i]) && g_str_has_prefix(r->at, words[i]))) i++;
        if (i == 3) return NULL;
        r->at += strlen(words[i]);
        value->type = i ? JSON_BOOL : JSON_NULL;
        value->number = i == 2;
    }
    value->raw_length = (gsize)(r->at - value->raw);
    return g_steal_pointer(&value);
}

Json *json_parse(const char *text, gsize length) {
    Reader r = {text, text + length, 0};
    g_autoptr(Json) value = read_value(&r);
    skip_space(&r);
    return r.at == r.end ? g_steal_pointer(&value) : NULL;
}

const Json *json_get(const Json *value, const char *path) {
    while (value && path && *path) {
        gsize length = strcspn(path, ".");
        const Json *found = NULL;
        for (guint i = 0; value->type == JSON_OBJECT && i < value->items->len; i++) {
            const Json *item = value->items->pdata[i];
            if (strlen(item->name) == length && !strncmp(item->name, path, length)) found = item;
        }
        value = found;
        path += length + (path[length] == '.');
    }
    return value;
}

const char *json_string(const Json *value, const char *path) {
    value = json_get(value, path);
    return value && value->type == JSON_STRING ? value->string : NULL;
}

const char *json_text(const Json *value, const char *path) {
    const char *text = json_string(value, path);
    return text ? text : "";
}

gboolean json_true(const Json *value, const char *path) {
    value = json_get(value, path);
    return value && value->type == JSON_BOOL && value->number;
}

gint64 json_int(const Json *value, const char *path, gint64 otherwise) {
    value = json_get(value, path);
    if (!value || value->type != JSON_NUMBER || value->number != floor(value->number)) return otherwise;
    return fabs(value->number) <= 9007199254740991.0 ? (gint64)value->number : otherwise;
}

char *json_raw(const Json *value, const char *path, const char *otherwise) {
    value = json_get(value, path);
    return value ? g_strndup(value->raw, value->raw_length) : g_strdup(otherwise);
}

static void append_quoted(GString *out, const char *text) {
    g_string_append_c(out, '"');
    for (const char *plain = text;;) {
        gsize length = 0;
        while ((guchar)plain[length] >= 0x20 && plain[length] != '"' && plain[length] != '\\') length++;
        g_string_append_len(out, plain, (gssize)length);
        plain += length;
        if (!*plain) break;
        g_string_append_printf(out, "\\u%04x", (guint)(guchar)*plain++);
    }
    g_string_append_c(out, '"');
}

char *json_quote(const char *text) {
    GString *out = g_string_new(NULL);
    append_quoted(out, text);
    return g_string_free(out, FALSE);
}

char *json_make(const char *format, ...) {
    GString *out = g_string_new(NULL);
    va_list values;
    va_start(values, format);
    for (const char *f = format; *f; f++) {
        if (*f == '\'') g_string_append_c(out, '"');
        else if (*f != '%') g_string_append_c(out, *f);
        else switch (*++f) {
            case 's': {
                const char *text = va_arg(values, const char *);
                if (text) append_quoted(out, text);
                else g_string_append(out, "null");
                break;
            }
            case 'i': g_string_append_printf(out, "%" G_GINT64_FORMAT, va_arg(values, gint64)); break;
            case 'b': g_string_append(out, va_arg(values, gboolean) ? "true" : "false"); break;
            case 'j': g_string_append(out, va_arg(values, const char *)); break;
        }
    }
    va_end(values);
    return g_string_free(out, FALSE);
}
