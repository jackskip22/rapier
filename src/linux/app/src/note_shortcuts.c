#define _GNU_SOURCE

#include "note_shortcuts.h"
#include "app_env.h"
#include "buf.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static bool is_ascii_alnum(unsigned char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
}

static bool is_unicode_control(uint32_t cp) {
    return cp <= 0x1FU || (cp >= 0x7FU && cp <= 0x9FU);
}

static bool utf8_next_cp(const uint8_t *s, size_t len, size_t *pos, uint32_t *cp_out) {
    size_t i = *pos;
    if (i >= len) return false;
    uint8_t c = s[i];
    if (c < 0x80U) {
        *cp_out = c;
        *pos = i + 1;
        return true;
    }
    size_t need = 0;
    uint32_t cp = 0;
    uint32_t min_cp = 0;
    if ((c & 0xE0U) == 0xC0U) {
        need = 2;
        cp = c & 0x1FU;
        min_cp = 0x80U;
    } else if ((c & 0xF0U) == 0xE0U) {
        need = 3;
        cp = c & 0x0FU;
        min_cp = 0x800U;
    } else if ((c & 0xF8U) == 0xF0U) {
        need = 4;
        cp = c & 0x07U;
        min_cp = 0x10000U;
    } else {
        return false;
    }
    if (i + need > len) return false;
    for (size_t k = 1; k < need; k++) {
        if ((s[i + k] & 0xC0U) != 0x80U) return false;
        cp = (cp << 6) | (uint32_t)(s[i + k] & 0x3FU);
    }
    if (cp < min_cp || cp > 0x10FFFFU || (cp >= 0xD800U && cp <= 0xDFFFU)) return false;
    *cp_out = cp;
    *pos = i + need;
    return true;
}

bool note_shortcuts_valid_id(const char *id) {
    if (!id) return false;
    const char *colon = strchr(id, ':');
    if (!colon) return false;
    size_t ns_len = (size_t)(colon - id);
    if (ns_len == 0 || ns_len > 64) return false;
    if (!is_ascii_alnum((unsigned char)id[0])) return false;
    for (size_t i = 0; i < ns_len; i++) {
        unsigned char c = (unsigned char)id[i];
        if (!is_ascii_alnum(c) && c != '.' && c != '_' && c != '-') return false;
    }
    const char *counter = colon + 1;
    if (!counter[0] || counter[0] == '0') return false;
    uint64_t val = 0;
    for (size_t i = 0; counter[i]; i++) {
        unsigned char c = (unsigned char)counter[i];
        if (c < '0' || c > '9') return false;
        uint64_t d = (uint64_t)(c - '0');
        if (val > (9007199254740991ULL - d) / 10ULL) return false;
        val = val * 10ULL + d;
    }
    return true;
}

static bool valid_file(const char *file) {
    if (!file) return false;
    size_t len = strlen(file);
    if (len == 0 || len > 512) return false;
    if (strcmp(file, ".") == 0 || strcmp(file, "..") == 0) return false;
    size_t pos = 0;
    while (pos < len) {
        uint32_t cp = 0;
        if (!utf8_next_cp((const uint8_t *)file, len, &pos, &cp)) return false;
        if (is_unicode_control(cp)) return false;
        if (cp == '/' || cp == '\\' || cp == '<' || cp == '>' || cp == ':' ||
            cp == '"' || cp == '|' || cp == '?' || cp == '*') {
            return false;
        }
    }
    return true;
}

static const char *note_title(const char *file, size_t *out_len) {
    const char *dot = strrchr(file, '.');
    if (dot && dot > file) {
        const char *ext = dot + 1;
        if ((ext[0] == 'm' || ext[0] == 'M') &&
            (ext[1] == 'd' || ext[1] == 'D') &&
            ext[2] == '\0') {
            *out_len = (size_t)(dot - file);
            return file;
        }
    }
    *out_len = strlen(file);
    return file;
}

char *note_shortcuts_path(const char *data_dir, const char *id, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!note_shortcuts_valid_id(id)) {
        if (err_out) *err_out = rapier_strdup("invalid note identity");
        return NULL;
    }
    if (!data_dir) {
        if (err_out) *err_out = rapier_strdup("invalid note identity");
        return NULL;
    }
    char *apps = rapier_path_join(data_dir, "applications");
    char *leaf = rapier_fmt("rapier-note-%s.desktop", id);
    if (!apps || !leaf) {
        free(apps);
        free(leaf);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }
    char *full = rapier_path_join(apps, leaf);
    free(apps);
    free(leaf);
    if (!full && err_out) *err_out = rapier_strdup("out of memory");
    return full;
}

static char *desktop_value_len(const char *value, size_t len) {
    Buf b;
    buf_init(&b);
    for (size_t i = 0; i < len; i++) {
        char c = value[i];
        bool ok = true;
        if (c == '\\') ok = buf_push_str(&b, "\\\\");
        else if (c == '\n') ok = buf_push_str(&b, "\\n");
        else if (c == '\r') ok = buf_push_str(&b, "\\r");
        else if (c == '\t') ok = buf_push_str(&b, "\\t");
        else ok = buf_push_char(&b, c);
        if (!ok) {
            buf_free(&b);
            return NULL;
        }
    }
    return buf_detach(&b);
}

char *note_shortcuts_entry(const char *exe_path, const char *file, const char *id, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!note_shortcuts_valid_id(id) || !valid_file(file)) {
        if (err_out) *err_out = rapier_strdup("invalid note shortcut");
        return NULL;
    }
    if (!exe_path) {
        if (err_out) *err_out = rapier_strdup("invalid application path");
        return NULL;
    }
    size_t exe_len = strlen(exe_path);
    if (!rapier_utf8_valid((const uint8_t *)exe_path, exe_len, NULL, NULL)) {
        if (err_out) *err_out = rapier_strdup("the application path is not UTF-8");
        return NULL;
    }
    if (exe_path[0] != '/') {
        if (err_out) *err_out = rapier_strdup("invalid application path");
        return NULL;
    }
    size_t pos = 0;
    while (pos < exe_len) {
        uint32_t cp = 0;
        if (!utf8_next_cp((const uint8_t *)exe_path, exe_len, &pos, &cp) || is_unicode_control(cp)) {
            if (err_out) *err_out = rapier_strdup("invalid application path");
            return NULL;
        }
    }

    Buf quoted;
    buf_init(&quoted);
    for (size_t i = 0; i < exe_len; i++) {
        char c = exe_path[i];
        bool ok = true;
        if (c == '%') ok = buf_push_str(&quoted, "%%");
        else if (c == '\\') ok = buf_push_str(&quoted, "\\\\");
        else if (c == '"') ok = buf_push_str(&quoted, "\\\"");
        else if (c == '`') ok = buf_push_str(&quoted, "\\`");
        else if (c == '$') ok = buf_push_str(&quoted, "\\$");
        else ok = buf_push_char(&quoted, c);
        if (!ok) {
            buf_free(&quoted);
            if (err_out) *err_out = rapier_strdup("out of memory");
            return NULL;
        }
    }

    char *qstr = buf_detach(&quoted);
    char *exec_raw = qstr ? rapier_fmt("\"%s\" --note=%s", qstr, id) : NULL;
    free(qstr);
    if (!exec_raw) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }

    size_t title_len = 0;
    const char *tptr = note_title(file, &title_len);
    char *dv_name = desktop_value_len(tptr, title_len);
    char *dv_exec = desktop_value_len(exec_raw, strlen(exec_raw));
    free(exec_raw);

    if (!dv_name || !dv_exec) {
        free(dv_name);
        free(dv_exec);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }

    char *out = rapier_fmt(
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=%s\n"
        "Exec=%s\n"
        "Icon=rapier\n"
        "Terminal=false\n"
        "StartupWMClass=rapier\n",
        dv_name, dv_exec
    );
    free(dv_name);
    free(dv_exec);
    if (!out && err_out) *err_out = rapier_strdup("out of memory");
    return out;
}

static bool write_all_fd(int fd, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t done = 0;
    while (done < len) {
        ssize_t n = write(fd, p + done, len - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        done += (size_t)n;
    }
    return true;
}

bool note_shortcuts_write(const char *data_dir, const char *exe_path, const char *file,
                          const char *id, bool existing_only, bool *written_out, char **err_out) {
    if (written_out) *written_out = false;
    if (err_out) *err_out = NULL;

    char *target = note_shortcuts_path(data_dir, id, err_out);
    if (!target) return false;

    char *text = note_shortcuts_entry(exe_path, file, id, err_out);
    if (!text) {
        free(target);
        return false;
    }

    if (existing_only) {
        struct stat st;
        if (stat(target, &st) != 0) {
            if (errno == ENOENT) {
                free(target);
                free(text);
                return true;
            }
            int e = errno;
            free(target);
            free(text);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
    }

    char *directory = rapier_path_join(data_dir, "applications");
    if (!directory) {
        free(target);
        free(text);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    if (!rapier_mkdir_p(directory, 0777)) {
        int e = errno ? errno : EIO;
        free(directory);
        free(target);
        free(text);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    char hex[25];
    rapier_random_hex(12, hex);
    char *stage_leaf = rapier_fmt(".rapier-note-%s.new", hex);
    char *stage = stage_leaf ? rapier_path_join(directory, stage_leaf) : NULL;
    free(stage_leaf);
    if (!stage) {
        free(directory);
        free(target);
        free(text);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    int saved_err = 0;
    bool ok = false;
    int fd = open(stage, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0) {
        saved_err = errno;
    } else {
        if (!write_all_fd(fd, text, strlen(text)) || fsync(fd) != 0) {
            saved_err = errno;
            close(fd);
        } else {
            close(fd);
            if (rename(stage, target) != 0) {
                saved_err = errno;
            } else {
                int dfd = open(directory, O_RDONLY | O_CLOEXEC);
                if (dfd < 0) {
                    saved_err = errno;
                } else {
                    if (fsync(dfd) != 0) {
                        saved_err = errno;
                    } else {
                        ok = true;
                    }
                    close(dfd);
                }
            }
        }
    }

    if (!ok) {
        unlink(stage);
        if (err_out) *err_out = rapier_strdup(strerror(saved_err ? saved_err : EIO));
    } else {
        if (written_out) *written_out = true;
    }

    free(stage);
    free(directory);
    free(target);
    free(text);
    return ok;
}

void note_shortcuts_uninstall(const char *data_dir) {
    if (!data_dir) return;
    char *apps = rapier_path_join(data_dir, "applications");
    if (!apps) return;
    DIR *dir = opendir(apps);
    if (!dir) {
        free(apps);
        return;
    }
    const char *prefix = "rapier-note-";
    const char *suffix = ".desktop";
    size_t plen = strlen(prefix);
    size_t slen = strlen(suffix);

    struct dirent *de;
    while ((de = readdir(dir)) != NULL) {
        const char *name = de->d_name;
        size_t nlen = strlen(name);
        if (nlen <= plen + slen) continue;
        if (strncmp(name, prefix, plen) != 0) continue;
        if (strcmp(name + nlen - slen, suffix) != 0) continue;
        char *id = rapier_strndup(name + plen, nlen - plen - slen);
        if (!id) continue;
        if (note_shortcuts_valid_id(id)) {
            char *full = rapier_path_join(apps, name);
            if (full) {
                unlink(full);
                free(full);
            }
        }
        free(id);
    }
    closedir(dir);
    free(apps);
}

JsonValue *note_shortcuts_call(const char *operation, const JsonValue *args, char **err_out) {
    if (err_out) *err_out = NULL;
    const JsonValue *id_val = json_get(args, "id");
    size_t id_len = 0;
    const char *id = json_as_str(id_val, &id_len);
    if (!id) {
        if (err_out) *err_out = rapier_strdup("missing note identity");
        return NULL;
    }
    if (strlen(id) != id_len) {
        if (err_out) *err_out = rapier_strdup("invalid note identity");
        return NULL;
    }

    char *data = rapier_data_dir();
    if (!data) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }

    if (operation && strcmp(operation, "notes.gone") == 0) {
        char *target = note_shortcuts_path(data, id, err_out);
        free(data);
        if (!target) return NULL;
        if (unlink(target) != 0 && errno != ENOENT) {
            int e = errno;
            free(target);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return NULL;
        }
        free(target);
        return json_new_object();
    }

    const JsonValue *file_val = json_get(args, "file");
    size_t file_len = 0;
    const char *file = json_as_str(file_val, &file_len);
    if (!file) {
        free(data);
        if (err_out) *err_out = rapier_strdup("missing note name");
        return NULL;
    }
    if (strlen(file) != file_len) {
        free(data);
        if (err_out) *err_out = rapier_strdup("invalid note shortcut");
        return NULL;
    }

    char *exe = rapier_current_exe();
    if (!exe) {
        int e = errno ? errno : ENOENT;
        free(data);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return NULL;
    }

    bool existing_only = (operation && strcmp(operation, "notes.opened") == 0);
    bool requested = false;
    bool ok = note_shortcuts_write(data, exe, file, id, existing_only, &requested, err_out);
    free(exe);
    free(data);
    if (!ok) return NULL;

    JsonValue *res = json_new_object();
    if (!res) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }
    if (!json_object_set_bool(res, "requested", requested)) {
        json_free(res);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }
    return res;
}
