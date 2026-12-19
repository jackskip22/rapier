#define _GNU_SOURCE

#include "host.h"
#include "app_env.h"
#include "attachment_open.h"
#include "buf.h"
#include "files.h"
#include "folder.h"
#include "json.h"
#include "note_shortcuts.h"
#include "payload.h"
#include "portal.h"
#include "profile.h"
#include "sha256.h"
#include "theme.h"
#include "wm.h"

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define HOST_CHUNK (128U * 1024U)
#define HOST_MAX_MESSAGE (512U * 1024U)
#define HOST_RECENTS_CAP 24U
#define HOST_LAUNCH_WAIT_MS 15000LL
#define HOST_PAGE_WAIT_MS 60000LL
#define HOST_ATTACHMENT_OPEN_QUALIFIED false

static const char *const READ_ONLY_FOLDER = "the folder is read-only";

static const char *const BINARY_EXTS[14] = {
    ".docx", ".pdf", ".textpack", ".zip", ".ora", ".heic", ".heif",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".jxl"
};

static const char *const CAPABILITY_NAMES[15] = {
    "documentPicker",
    "saveAs",
    "saveInPlace",
    "artifactExport",
    "openedFileBinding",
    "currentDocumentRead",
    "fileDetach",
    "externalOpen",
    "windowDocumentState",
    "resources",
    "originalFolder",
    "exclusiveNewDestination",
    "newWindow",
    "chooseSave",
    "recents"
};

static const char *const ADAPTER =
    "(() => {\n"
    "  const send = globalThis.__rapierLinux;\n"
    "  try { delete globalThis.__rapierLinux; } catch (_) {}\n"
    "  if (location.origin !== 'https://rapier.local' || location.pathname !== '/rapier.html' || window.top !== window || typeof send !== 'function') return;\n"
    "  Object.defineProperty(window, '__RAPIER_NATIVE_PLATFORM_ID', { value: 'linux', configurable: false });\n"
    "  Object.defineProperty(window, '__RAPIER_NATIVE_WINDOW', { value: __RAPIER_SLOT__, configurable: false });\n"
    "  let uncheckpointed = false, closingAllowed = false;\n"
    "  globalThis.__rapierLinuxAllowClose = () => { closingAllowed = true; uncheckpointed = false; };\n"
    "  window.addEventListener('input', () => { uncheckpointed = true; }, true);\n"
    "  window.addEventListener('keydown', event => {\n"
    "    if (!event.ctrlKey && !event.metaKey && !event.altKey && String(event.key || '').length === 1) uncheckpointed = true;\n"
    "  }, true);\n"
    "  window.addEventListener('beforeunload', event => {\n"
    "    if (!closingAllowed && uncheckpointed) {\n"
    "      send(JSON.stringify({ channel: 'host', payload: JSON.stringify({ id: 'closing', operation: 'window.closing', arguments: {} }) }));\n"
    "      event.preventDefault();\n"
    "      event.returnValue = '';\n"
    "    }\n"
    "  });\n"
    "  const make = channel => ({ onmessage: null, postMessage(value) {\n"
    "    const text = String(value == null ? '' : value);\n"
    "    if (channel === 'host') {\n"
    "      try {\n"
    "        const parsed = JSON.parse(text);\n"
    "        if (parsed.operation === 'document.dirty' && parsed.arguments?.dirty === false) uncheckpointed = false;\n"
    "        else if (parsed.operation === 'window.checkpointCompleted' && parsed.arguments?.kept === true) uncheckpointed = false;\n"
    "      } catch (_) {}\n"
    "    }\n"
    "    send(JSON.stringify({ channel, payload: text }));\n"
    "  } });\n"
    "  const host = make('host'), intake = make('intake');\n"
    "  const watchView = () => {\n"
    "    const body = document.body;\n"
    "    if (!body) return false;\n"
    "    let last = null;\n"
    "    const publish = () => {\n"
    "      const open = body.classList.contains('rapier-notes-open') || body.classList.contains('rapier-draw-open');\n"
    "      if (open === last) return;\n"
    "      last = open;\n"
    "      send(JSON.stringify({ channel: 'host', payload: JSON.stringify({ id: 'view', operation: 'window.view', arguments: { open } }) }));\n"
    "    };\n"
    "    new MutationObserver(publish).observe(body, { attributes: true, attributeFilter: ['class'] });\n"
    "    publish();\n"
    "    return true;\n"
    "  };\n"
    "  if (!watchView()) document.addEventListener('DOMContentLoaded', watchView, { once: true });\n"
    "  window.addEventListener('keydown', event => {\n"
    "    if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && String(event.key || '').toLowerCase() === 'q' && !event.defaultPrevented) {\n"
    "      event.preventDefault();\n"
    "      host.postMessage(JSON.stringify({ id: 'quit', operation: 'app.quit', arguments: {} }));\n"
    "    }\n"
    "  });\n"
    "  window.addEventListener('keydown', event => {\n"
    "    const key = String(event.key || '').toLowerCase(), mod = event.ctrlKey || event.metaKey;\n"
    "    if (event.defaultPrevented) return;\n"
    "    if (key === 'f12' || (mod && !event.altKey && ((!event.shiftKey && (key === 'u' || key === 'j' || key === 'p')) || (event.shiftKey && (key === 'i' || key === 'j' || key === 'c' || key === 'delete' || key === 't'))))) event.preventDefault();\n"
    "  });\n"
    "  Object.defineProperty(window, 'RapierHost', { value: host, configurable: false });\n"
    "  Object.defineProperty(window, 'RapierIntake', { value: intake, configurable: false });\n"
    "  const theme = new CSSStyleSheet();\n"
    "  document.adoptedStyleSheets = [...document.adoptedStyleSheets, theme];\n"
    "  Object.defineProperty(window, '__rapierLinuxTheme', { configurable: false, value: css => theme.replaceSync(String(css)) });\n"
    "  let searchTitle = null;\n"
    "  const titled = new MutationObserver(() => {\n"
    "    const element = document.querySelector('head > title');\n"
    "    if (!element) return;\n"
    "    titled.disconnect();\n"
    "    searchTitle = element.textContent;\n"
    "    document.title = 'Rapier';\n"
    "  });\n"
    "  titled.observe(document, { childList: true, subtree: true });\n"
    "  let folder = '', added = '', shownName = '', realName = '';\n"
    "  const label = () => {\n"
    "    let title = document.title;\n"
    "    if (added && title.endsWith(added)) title = title.slice(0, -added.length);\n"
    "    added = folder && title.startsWith('Rapier \xE2\x80\x94 ') ? ' (' + folder + ')' : '';\n"
    "    const named = realName && shownName && realName !== shownName && title.startsWith('Rapier \xE2\x80\x94 ' + shownName) ? 'Rapier \xE2\x80\x94 ' + realName + title.slice(('Rapier \xE2\x80\x94 ' + shownName).length) : title;\n"
    "    if (document.title !== named + added) document.title = named + added;\n"
    "  };\n"
    "  new MutationObserver(label).observe(document, { childList: true, subtree: true, characterData: true });\n"
    "  Object.defineProperty(window, '__rapierLinuxFolder', { configurable: false, value: (value, shown, real) => { folder = String(value || ''); shownName = String(shown || ''); realName = String(real || ''); label(); } });\n"
    "  addEventListener('DOMContentLoaded', () => { titled.disconnect(); if (searchTitle !== null && document.title === searchTitle) document.title = 'Rapier'; }, { once: true });\n"
    "  const fit = () => {\n"
    "    if (screen.availWidth > 0 && screen.availHeight > 0)\n"
    "      send(JSON.stringify({ channel: 'window', payload: JSON.stringify({ outerWidth, outerHeight,\n"
    "        left: screen.availLeft || 0, top: screen.availTop || 0, width: screen.availWidth, height: screen.availHeight }) }));\n"
    "  };\n"
    "  addEventListener('load', () => { fit(); setTimeout(fit, 1000); }, { once: true });\n"
    "  Object.defineProperty(window, '__rapierLinuxDeliver', { configurable: false, value: value => {\n"
    "    const target = value && value.channel === 'host' ? host : value && value.channel === 'intake' ? intake : null;\n"
    "    if (target && typeof target.onmessage === 'function') target.onmessage({ data: String(value.payload == null ? '' : value.payload) });\n"
    "  } });\n"
    "})();";

void quit_checkpoints_init(QuitCheckpoints *q) {
    if (!q) return;
    memset(q, 0, sizeof(*q));
}

void quit_checkpoints_cancel(QuitCheckpoints *q) {
    if (!q) return;
    for (size_t i = 0; i < q->pending_len; i++) {
        free(q->pending[i].session);
        q->pending[i].session = NULL;
    }
    q->pending_len = 0;
    q->has_pending = false;
}

void quit_checkpoints_free(QuitCheckpoints *q) {
    if (!q) return;
    quit_checkpoints_cancel(q);
    free(q->pending);
    q->pending = NULL;
    q->pending_cap = 0;
}

uint64_t quit_checkpoints_begin(QuitCheckpoints *q, const QuitOwner *owners, size_t owners_len) {
    if (!q) return 0;
    quit_checkpoints_cancel(q);
    q->sequence = (q->sequence % 9007199254740991ULL) + 1ULL;
    q->has_pending = true;
    for (size_t i = 0; i < owners_len; i++) {
        const char *sess = owners[i].session ? owners[i].session : "";
        bool replaced = false;
        for (size_t j = 0; j < q->pending_len; j++) {
            if (strcmp(q->pending[j].session, sess) == 0) {
                q->pending[j].context = owners[i].context;
                replaced = true;
                break;
            }
        }
        if (replaced) continue;
        if (q->pending_len == q->pending_cap) {
            size_t next = q->pending_cap ? q->pending_cap * 2 : 8;
            QuitOwner *arr = (QuitOwner *)realloc(q->pending, next * sizeof(QuitOwner));
            if (!arr) continue;
            q->pending = arr;
            q->pending_cap = next;
        }
        q->pending[q->pending_len].session = rapier_strdup(sess);
        q->pending[q->pending_len].context = owners[i].context;
        q->pending_len++;
    }
    return q->sequence;
}

static bool quit_checkpoints_remove(QuitCheckpoints *q, const char *session) {
    if (!q || !q->has_pending) return false;
    for (size_t i = 0; i < q->pending_len; i++) {
        if (strcmp(q->pending[i].session, session) == 0) {
            free(q->pending[i].session);
            memmove(&q->pending[i], &q->pending[i + 1], (q->pending_len - i - 1) * sizeof(QuitOwner));
            q->pending_len--;
            break;
        }
    }
    return q->pending_len == 0;
}

bool quit_checkpoints_ready(const QuitCheckpoints *q, uint64_t sequence) {
    if (!q) return false;
    return sequence == q->sequence && q->has_pending && q->pending_len == 0;
}

bool quit_checkpoints_complete(QuitCheckpoints *q, uint64_t sequence, const char *session,
                               bool has_context, int64_t context, bool kept) {
    if (!q || !session || sequence != q->sequence || !q->has_pending || !has_context) {
        return false;
    }
    size_t found = SIZE_MAX;
    for (size_t i = 0; i < q->pending_len; i++) {
        if (strcmp(q->pending[i].session, session) == 0) {
            found = i;
            break;
        }
    }
    if (found == SIZE_MAX || q->pending[found].context != context) {
        return false;
    }
    if (!kept) {
        quit_checkpoints_cancel(q);
        return false;
    }
    free(q->pending[found].session);
    q->pending[found] = q->pending[q->pending_len - 1];
    q->pending_len--;
    return q->pending_len == 0;
}

static bool quit_checkpoints_contains_session(const QuitCheckpoints *q, const char *session) {
    if (!q || !q->has_pending || !session) return false;
    for (size_t i = 0; i < q->pending_len; i++) {
        if (strcmp(q->pending[i].session, session) == 0) return true;
    }
    return false;
}

uint32_t host_starting_slot(const char *path, const KeptSlot *kept, size_t kept_len) {
    if (!path) return kept_len > 0 ? kept[0].slot : 1;
    char *norm_path = files_normalize(path);
    for (size_t i = 0; i < kept_len; i++) {
        if (kept[i].path && kept[i].path[0] != '\0') {
            char *norm_held = files_normalize(kept[i].path);
            bool eq = (norm_path && norm_held && strcmp(norm_path, norm_held) == 0);
            free(norm_held);
            if (eq) {
                free(norm_path);
                return kept[i].slot;
            }
        }
    }
    free(norm_path);
    for (uint32_t slot = 1; slot < UINT32_MAX; slot++) {
        bool used = false;
        for (size_t i = 0; i < kept_len; i++) {
            if (kept[i].slot == slot) {
                used = true;
                break;
            }
        }
        if (!used) return slot;
    }
    return 1;
}

static bool slot_in_list(uint32_t slot, const uint32_t *list, size_t len) {
    for (size_t i = 0; i < len; i++) {
        if (list[i] == slot) return true;
    }
    return false;
}

uint32_t host_next_slot(const char *path, const uint32_t *open_slots, size_t open_len,
                        HostKeptLookupFn kept_fn, void *userdata) {
    uint32_t max_open = 1;
    for (size_t i = 0; i < open_len; i++) {
        if (open_slots[i] > max_open) max_open = open_slots[i];
    }
    uint32_t past = (max_open <= UINT32_MAX - 256U) ? (max_open + 256U) : UINT32_MAX;
    if (path && kept_fn) {
        char *norm_path = files_normalize(path);
        for (uint32_t n = 1; n < past; n++) {
            if (slot_in_list(n, open_slots, open_len)) continue;
            char *held = kept_fn(n, userdata);
            if (held) {
                bool eq = false;
                if (held[0] != '\0') {
                    char *norm_held = files_normalize(held);
                    eq = (norm_path && norm_held && strcmp(norm_path, norm_held) == 0);
                    free(norm_held);
                }
                free(held);
                if (eq) {
                    free(norm_path);
                    return n;
                }
            }
        }
        free(norm_path);
    }
    for (uint32_t n = 2; n < UINT32_MAX; n++) {
        if (slot_in_list(n, open_slots, open_len)) continue;
        char *held = kept_fn ? kept_fn(n, userdata) : NULL;
        if (!held) return n;
        free(held);
    }
    return 2;
}

static bool ends_with_ascii_ci(const char *s, const char *suffix) {
    size_t slen = strlen(s);
    size_t xlen = strlen(suffix);
    if (slen < xlen) return false;
    const char *tail = s + (slen - xlen);
    for (size_t i = 0; i < xlen; i++) {
        if (tolower((unsigned char)tail[i]) != tolower((unsigned char)suffix[i])) {
            return false;
        }
    }
    return true;
}

static bool path_exists_any(const char *folder, const char *candidate) {
    char *joined = rapier_path_join(folder ? folder : "", candidate);
    if (!joined) return false;
    struct stat st;
    bool ex = (stat(joined, &st) == 0);
    free(joined);
    return ex;
}

char *host_free_copy_name(const char *folder, const char *name) {
    const char *safe_name = name ? name : "";
    size_t nlen = strlen(safe_name);
    size_t split = nlen;
    if (ends_with_ascii_ci(safe_name, ".rapier.html")) {
        split = nlen - 12;
    } else {
        const char *dot = strrchr(safe_name, '.');
        if (dot) split = (size_t)(dot - safe_name);
    }
    if (split < 7 || memcmp(safe_name + split - 7, " (copy)", 7) != 0) {
        return rapier_strdup(safe_name);
    }
    size_t base_len = split - 7;
    const char *ext = safe_name + split;
    if (!path_exists_any(folder, safe_name)) {
        return rapier_strdup(safe_name);
    }
    for (int n = 2; n < 1000; n++) {
        char *cand = rapier_fmt("%.*s (copy %d)%s", (int)base_len, safe_name, n, ext);
        if (!cand) break;
        if (!path_exists_any(folder, cand)) {
            return cand;
        }
        free(cand);
    }
    return rapier_strdup(safe_name);
}

HostPlace host_goes_to(HostHolding window, HostRoute route) {
    (void)route;
    if (window.file || window.imported || window.unsaved ||
        window.given_text || window.opening || window.others_waiting || window.view_open) {
        return HOST_PLACE_OWN_WINDOW;
    }
    return HOST_PLACE_THIS_WINDOW;
}

static int64_t now_monotonic_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}

static void sleep_ms(int ms) {
    if (ms <= 0) return;
    struct timespec req;
    req.tv_sec = ms / 1000;
    req.tv_nsec = (long)(ms % 1000) * 1000000L;
    while (nanosleep(&req, &req) != 0 && errno == EINTR) {}
}

static const char *temp_dir_cstr(void) {
    const char *t = getenv("TMPDIR");
    return (t && t[0]) ? t : "/tmp";
}

static bool write_all_fd(int fd, const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, p + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        off += (size_t)n;
    }
    return true;
}

static bool write_file_atomic_mode(const char *path, const void *data, size_t len, const char *tmp_suffix, mode_t mode) {
    char *staged = rapier_fmt("%s%s", path, tmp_suffix);
    if (!staged) return false;
    int fd = open(staged, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
    if (fd < 0) {
        free(staged);
        return false;
    }
    bool ok = write_all_fd(fd, data, len);
    close(fd);
    if (!ok) {
        unlink(staged);
        free(staged);
        return false;
    }
    if (rename(staged, path) != 0) {
        unlink(staged);
        free(staged);
        return false;
    }
    free(staged);
    return true;
}

static char *path_basename_alloc(const char *path) {
    if (!path || !path[0]) return rapier_strdup("");
    size_t len = strlen(path);
    while (len > 0 && path[len - 1] == '/') len--;
    if (len == 0) return rapier_strdup("");
    size_t start = len;
    while (start > 0 && path[start - 1] != '/') start--;
    size_t blen = len - start;
    if ((blen == 1 && path[start] == '.') || (blen == 2 && path[start] == '.' && path[start + 1] == '.')) {
        return rapier_strdup("");
    }
    return rapier_strndup(path + start, blen);
}

static char *path_parent_alloc(const char *path) {
    if (!path || !path[0]) return NULL;
    size_t len = strlen(path);
    while (len > 1 && path[len - 1] == '/') len--;
    if (len == 1 && path[0] == '/') return NULL;
    size_t slash = len;
    while (slash > 0 && path[slash - 1] != '/') slash--;
    if (slash == 0) return rapier_strdup("");
    while (slash > 1 && path[slash - 1] == '/') slash--;
    return rapier_strndup(path, slash);
}

static size_t decode_utf8_cp(const uint8_t *s, size_t len, uint32_t *cp_out) {
    if (len == 0) {
        *cp_out = 0;
        return 0;
    }
    uint8_t c = s[0];
    if (c < 0x80) {
        *cp_out = c;
        return 1;
    }
    size_t need = 0;
    uint32_t cp = 0;
    uint32_t min_cp = 0;
    if ((c & 0xE0) == 0xC0) {
        need = 2;
        cp = c & 0x1F;
        min_cp = 0x80;
    } else if ((c & 0xF0) == 0xE0) {
        need = 3;
        cp = c & 0x0F;
        min_cp = 0x800;
    } else if ((c & 0xF8) == 0xF0) {
        need = 4;
        cp = c & 0x07;
        min_cp = 0x10000;
    } else {
        *cp_out = 0xFFFD;
        return 1;
    }
    if (need > len) {
        *cp_out = 0xFFFD;
        return 1;
    }
    for (size_t k = 1; k < need; k++) {
        if ((s[k] & 0xC0) != 0x80) {
            *cp_out = 0xFFFD;
            return 1;
        }
        cp = (cp << 6) | (s[k] & 0x3F);
    }
    if (cp < min_cp || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
        *cp_out = 0xFFFD;
        return 1;
    }
    *cp_out = cp;
    return need;
}

static bool is_unicode_ws(uint32_t cp) {
    return cp == 0x09 || cp == 0x0A || cp == 0x0B || cp == 0x0C || cp == 0x0D ||
           cp == 0x20 || cp == 0x85 || cp == 0xA0 || cp == 0x1680 ||
           (cp >= 0x2000 && cp <= 0x200A) || cp == 0x2028 || cp == 0x2029 ||
           cp == 0x202F || cp == 0x205F || cp == 0x3000;
}

static char *shown_name_alloc(const char *path) {
    char *base = path_basename_alloc(path);
    if (!base) return rapier_strdup("document.md");
    size_t len = strlen(base);
    Buf b;
    buf_init(&b);
    size_t pos = 0;
    size_t chars = 0;
    while (pos < len && chars < 400) {
        uint32_t cp = 0;
        size_t adv = decode_utf8_cp((const uint8_t *)base + pos, len - pos, &cp);
        bool bad = (cp < 0x20) || cp == '\\' || cp == '/' || cp == '<' || cp == '>' ||
                   cp == '"' || cp == 0x7F || (cp >= 0x200B && cp <= 0x200F) ||
                   (cp >= 0x2028 && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069) ||
                   cp == 0xFEFF;
        if (bad) {
            buf_push_char(&b, '_');
        } else if (cp == 0xFFFD && !(adv == 3 && (uint8_t)base[pos] == 0xEF && (uint8_t)base[pos + 1] == 0xBF && (uint8_t)base[pos + 2] == 0xBD)) {
            buf_push_bytes(&b, "\xEF\xBF\xBD", 3);
        } else {
            buf_push_bytes(&b, base + pos, adv);
        }
        pos += adv;
        chars++;
    }
    free(base);
    char *name = buf_detach(&b);
    if (!name) return rapier_strdup("document.md");

    size_t nlen = strlen(name);
    size_t p = 0;
    bool all_ws = true;
    while (p < nlen) {
        uint32_t cp = 0;
        size_t adv = decode_utf8_cp((const uint8_t *)name + p, nlen - p, &cp);
        if (!is_unicode_ws(cp)) {
            all_ws = false;
            break;
        }
        p += adv;
    }
    if (all_ws || strcmp(name, ".") == 0 || strcmp(name, "..") == 0) {
        free(name);
        return rapier_strdup("document.md");
    }
    return name;
}

static bool same_document(const char *held, const char *path) {
    if (!held || !path) return false;
    if (strcmp(held, path) == 0) return true;
    char *ca = realpath(held, NULL);
    char *cb = realpath(path, NULL);
    bool eq = (ca && cb && strcmp(ca, cb) == 0);
    free(ca);
    free(cb);
    return eq;
}

static const char *content_type_for(const char *name) {
    if (!name) return "application/octet-stream";
    const char *slash = strrchr(name, '/');
    const char *base = slash ? slash + 1 : name;
    const char *dot = strrchr(base, '.');
    if (!dot || dot == base) return "application/octet-stream";
    const char *ext = dot + 1;
    if (strcmp(ext, "html") == 0) return "text/html; charset=utf-8";
    if (strcmp(ext, "txt") == 0) return "text/plain; charset=utf-8";
    if (strcmp(ext, "js") == 0 || strcmp(ext, "mjs") == 0) return "text/javascript";
    if (strcmp(ext, "json") == 0) return "application/json";
    if (strcmp(ext, "wasm") == 0) return "application/wasm";
    if (strcmp(ext, "png") == 0) return "image/png";
    return "application/octet-stream";
}

static char *json_str_of_alloc(const JsonValue *obj, const char *key) {
    const JsonValue *v = json_get(obj, key);
    if (!v || json_is_null(v)) return rapier_strdup("");
    if (json_is_string(v)) {
        const char *s = json_as_str(v, NULL);
        return rapier_strdup(s ? s : "");
    }
    char *s = json_stringify(v, NULL);
    return s ? s : rapier_strdup("");
}

static char *recents_file_path(void) {
    char *data = rapier_data_dir();
    char *sub = rapier_path_join(data, "rapier");
    char *file = rapier_path_join(sub, "recents.json");
    free(sub);
    free(data);
    return file;
}

static char **read_recents_list(size_t *out_len) {
    *out_len = 0;
    char *file = recents_file_path();
    size_t len = 0;
    uint8_t *raw = rapier_read_file(file, &len);
    free(file);
    if (!raw) return NULL;
    JsonValue *arr = json_parse((const char *)raw, len, NULL);
    free(raw);
    if (!json_is_array(arr)) {
        json_free(arr);
        return NULL;
    }
    size_t alen = json_array_len(arr);
    for (size_t i = 0; i < alen; i++) {
        if (!json_is_string(json_array_get(arr, i))) {
            json_free(arr);
            return NULL;
        }
    }
    char **list = (char **)calloc(HOST_RECENTS_CAP + 1, sizeof(char *));
    if (!list) {
        json_free(arr);
        return NULL;
    }
    size_t count = 0;
    for (size_t i = 0; i < alen && count < HOST_RECENTS_CAP; i++) {
        const char *p = json_as_str(json_array_get(arr, i), NULL);
        if (p && p[0] == '/') {
            list[count++] = rapier_strdup(p);
        }
    }
    json_free(arr);
    *out_len = count;
    return list;
}

static void free_str_array(char **arr, size_t len) {
    if (!arr) return;
    for (size_t i = 0; i < len; i++) free(arr[i]);
    free(arr);
}

static JsonValue *recents_state_json(void) {
    JsonValue *out = json_new_array();
    size_t len = 0;
    char **list = read_recents_list(&len);
    for (size_t i = 0; i < len; i++) {
        JsonValue *item = json_new_object();
        char *bname = path_basename_alloc(list[i]);
        char *auth = files_authority_for(list[i]);
        json_object_set_str(item, "name", bname ? bname : "");
        json_object_set_str(item, "path", list[i]);
        json_object_set_str(item, "documentAuthority", auth ? auth : "");
        json_object_set_str(item, "key", list[i]);
        free(auth);
        free(bname);
        json_array_push(out, item);
    }
    free_str_array(list, len);
    return out;
}

static bool note_recent_path(const char *path, char **err_out) {
    if (err_out) *err_out = NULL;
    size_t old_len = 0;
    char **old_list = read_recents_list(&old_len);
    JsonValue *arr = json_new_array();
    json_array_push(arr, json_new_string(path));
    size_t count = 1;
    for (size_t i = 0; i < old_len && count < HOST_RECENTS_CAP; i++) {
        if (strcmp(old_list[i], path) != 0) {
            json_array_push(arr, json_new_string(old_list[i]));
            count++;
        }
    }
    free_str_array(old_list, old_len);

    char *file = recents_file_path();
    char *parent = path_parent_alloc(file);
    if (!parent || !rapier_mkdir_p(parent, 0777)) {
        int e = errno ? errno : EIO;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        free(parent);
        free(file);
        json_free(arr);
        return false;
    }
    free(parent);

    size_t jlen = 0;
    char *js = json_stringify(arr, &jlen);
    json_free(arr);
    bool ok = js && write_file_atomic_mode(file, js, jlen, ".part", 0666);
    if (!ok && err_out) {
        *err_out = rapier_strdup(strerror(errno ? errno : EIO));
    }
    free(js);
    free(file);
    return ok;
}

typedef struct {
    char **items;
    size_t len;
    size_t cap;
} StrVec;

static void str_vec_free(StrVec *v) {
    for (size_t i = 0; i < v->len; i++) free(v->items[i]);
    free(v->items);
    v->items = NULL;
    v->len = 0;
    v->cap = 0;
}

static bool str_vec_contains(const StrVec *v, const char *s) {
    if (!s) return false;
    for (size_t i = 0; i < v->len; i++) {
        if (v->items[i] && strcmp(v->items[i], s) == 0) return true;
    }
    return false;
}

static void str_vec_push_take(StrVec *v, char *s) {
    if (!s) return;
    if (v->len == v->cap) {
        size_t next = v->cap ? v->cap * 2 : 8;
        char **p = (char **)realloc(v->items, next * sizeof(char *));
        if (!p) {
            free(s);
            return;
        }
        v->items = p;
        v->cap = next;
    }
    v->items[v->len++] = s;
}

static void str_vec_remove_all(StrVec *v, const char *s) {
    size_t kept = 0;
    for (size_t i = 0; i < v->len; i++) {
        if (strcmp(v->items[i], s) == 0) {
            free(v->items[i]);
        } else {
            v->items[kept++] = v->items[i];
        }
    }
    v->len = kept;
}

static bool str_vec_has_other_than(const StrVec *v, const char *s) {
    for (size_t i = 0; i < v->len; i++) {
        if (strcmp(v->items[i], s) != 0) return true;
    }
    return false;
}

static char *str_vec_pop_front(StrVec *v) {
    if (v->len == 0) return NULL;
    char *out = v->items[0];
    if (v->len > 1) {
        memmove(v->items, v->items + 1, (v->len - 1) * sizeof(char *));
    }
    v->len--;
    return out;
}

typedef struct {
    JsonValue *begin;
    bool sent_end;
    bool restart;
    uint64_t id;
    uint64_t delivery;
    char *frame;
    uint8_t *bytes;
    size_t bytes_len;
    size_t offset;
    uint64_t sequence;
    char *generation;
} Intake;

static void intake_free(Intake *in) {
    if (!in) return;
    json_free(in->begin);
    free(in->frame);
    free(in->bytes);
    free(in->generation);
    free(in);
}

typedef struct {
    char *path;
    char *authority;
    char *generation;
} Bound;

static Bound *bound_new(const char *path, const char *authority, const char *generation) {
    Bound *b = (Bound *)calloc(1, sizeof(Bound));
    if (!b) return NULL;
    b->path = rapier_strdup(path ? path : "");
    b->authority = rapier_strdup(authority ? authority : "");
    b->generation = rapier_strdup(generation ? generation : "");
    return b;
}

static Bound *bound_clone(const Bound *src) {
    if (!src) return NULL;
    return bound_new(src->path, src->authority, src->generation);
}

static void bound_free(Bound *b) {
    if (!b) return;
    free(b->path);
    free(b->authority);
    free(b->generation);
    free(b);
}

typedef struct {
    uint64_t id;
    Bound bound;
} Candidate;

static Candidate *candidate_new(uint64_t id, const char *path, const char *authority, const char *generation) {
    Candidate *c = (Candidate *)calloc(1, sizeof(Candidate));
    if (!c) return NULL;
    c->id = id;
    c->bound.path = rapier_strdup(path ? path : "");
    c->bound.authority = rapier_strdup(authority ? authority : "");
    c->bound.generation = rapier_strdup(generation ? generation : "");
    return c;
}

static void candidate_free(Candidate *c) {
    if (!c) return;
    free(c->bound.path);
    free(c->bound.authority);
    free(c->bound.generation);
    free(c);
}

typedef struct {
    char *chosen;
    char *request_id;
    char *purpose;
    char *name;
    char *authority;
    JsonValue *document_generation;
    JsonValue *document_revision;
    size_t length;
    char *digest;
    bool exclusive;
    bool original_folder;
    JsonValue *file_generation;
    char *frame;
    uint64_t sequence;
    uint8_t *bytes;
    size_t bytes_len;
    size_t bytes_cap;
} Transfer;

static void transfer_free(Transfer *t) {
    if (!t) return;
    free(t->chosen);
    free(t->request_id);
    free(t->purpose);
    free(t->name);
    free(t->authority);
    json_free(t->document_generation);
    json_free(t->document_revision);
    free(t->digest);
    json_free(t->file_generation);
    free(t->frame);
    free(t->bytes);
    free(t);
}

typedef enum {
    PICK_OPEN = 0,
    PICK_FOLDER,
    PICK_SAVE,
    PICK_SAVE_NAME
} PickKind;

typedef struct {
    uint64_t id;
    char *session;
    PickKind kind;
    char *ident;
    bool compare;
    char *name;
    bool original_folder;
    Transfer *transfer;
} PickEntry;

static void pick_entry_free_fields(PickEntry *p) {
    free(p->session);
    free(p->ident);
    free(p->name);
    transfer_free(p->transfer);
    memset(p, 0, sizeof(*p));
}

typedef struct {
    char *token;
    Broker *broker;
} FolderState;

static void folder_state_free(FolderState *f) {
    if (!f) return;
    free(f->token);
    if (f->broker) {
        broker_close(f->broker);
        broker_free(f->broker);
    }
    free(f);
}

typedef struct {
    atomic_int refs;
    atomic_bool cancelled;
} CancelFlag;

static CancelFlag *cancel_flag_new(void) {
    CancelFlag *cf = (CancelFlag *)calloc(1, sizeof(CancelFlag));
    if (!cf) return NULL;
    atomic_init(&cf->refs, 1);
    atomic_init(&cf->cancelled, false);
    return cf;
}

static CancelFlag *cancel_flag_retain(CancelFlag *cf) {
    if (!cf) return NULL;
    atomic_fetch_add(&cf->refs, 1);
    return cf;
}

static void cancel_flag_release(CancelFlag *cf) {
    if (!cf) return;
    if (atomic_fetch_sub(&cf->refs, 1) == 1) {
        free(cf);
    }
}

typedef struct {
    char *id;
    char *generation;
    char *completion;
    CancelFlag *cancel_flag;
} AttachmentOpening;

static void attachment_opening_free(AttachmentOpening *ao) {
    if (!ao) return;
    if (ao->cancel_flag) {
        atomic_store_explicit(&ao->cancel_flag->cancelled, true, memory_order_release);
        cancel_flag_release(ao->cancel_flag);
    }
    free(ao->id);
    free(ao->generation);
    free(ao->completion);
    free(ao);
}

typedef struct {
    char *request_id;
    char *digest;
    JsonValue *message;
} Receipt;

static void receipt_free_fields(Receipt *r) {
    free(r->request_id);
    free(r->digest);
    json_free(r->message);
    memset(r, 0, sizeof(*r));
}

typedef struct {
    char *session;
    char *target;
    bool has_context;
    int64_t context;
    bool page_ready;
    bool intake_ready;
    bool recovering;
    StrVec pending_paths;
    Intake *intake;
    Candidate *candidate;
    Bound *current;
    Transfer *transfer;
    AttachmentPending *attachment;
    AttachmentOpening *attachment_opening;
    FolderState *folder;
    Receipt *receipts;
    size_t receipts_len;
    size_t receipts_cap;
    char *theme_script;
    uint64_t *theme_adds;
    size_t theme_adds_len;
    size_t theme_adds_cap;
    char *saved_where;
    bool has_window_id;
    int64_t window_id;
    bool text_held;
    uint32_t slot;
    bool has_cascade_to;
    int64_t cascade_left;
    int64_t cascade_top;
    bool dirty;
    char *origin;
    uint32_t untitled;
    bool has_closing_checkpoint;
    uint64_t closing_checkpoint;
    bool view_open;
} Win;

static void win_init(Win *w) {
    memset(w, 0, sizeof(*w));
    w->target = rapier_strdup("");
}

static void win_free(Win *w) {
    if (!w) return;
    free(w->session);
    free(w->target);
    str_vec_free(&w->pending_paths);
    intake_free(w->intake);
    candidate_free(w->candidate);
    bound_free(w->current);
    transfer_free(w->transfer);
    attachment_free(w->attachment);
    attachment_opening_free(w->attachment_opening);
    folder_state_free(w->folder);
    for (size_t i = 0; i < w->receipts_len; i++) {
        receipt_free_fields(&w->receipts[i]);
    }
    free(w->receipts);
    free(w->theme_script);
    free(w->theme_adds);
    free(w->saved_where);
    free(w->origin);
    memset(w, 0, sizeof(*w));
}

typedef struct {
    char *token;
    char *path;
    bool unchosen;
} ChosenSave;

struct Host {
    char *app;
    bool online;
    bool attachment_available;
    int out_fd;
    uint64_t next_id;
    Win cur;
    uint64_t intake_id;
    QuitCheckpoints quit;
    bool has_desktop_dark;
    bool desktop_dark;
    bool dark_emulated;
    bool high_contrast;
    bool contrast_emulated;
    uint64_t delivery;
    bool has_theme;
    ThemePalette *theme_palette;
    char *theme_css;
    bool has_newest;
    int64_t newest;
    bool has_area;
    int64_t area_left;
    int64_t area_top;
    int64_t area_width;
    int64_t area_height;
    bool has_launch_deadline;
    int64_t launch_deadline_ms;
    bool answered;
    Win *others;
    size_t others_len;
    size_t others_cap;
    StrVec waiting_paths;
    char *first_view;
    StrVec view_jumps;
    StrVec new_windows;
    char *browser_path;
    StrVec browser_args;
    RapierEvent *deferred;
    size_t deferred_len;
    size_t deferred_cap;
    PickEntry *picks;
    size_t picks_len;
    size_t picks_cap;
    uint64_t next_pick;
    bool x11;
    ChosenSave *chosen_saves;
    size_t chosen_saves_len;
    size_t chosen_saves_cap;
    EventQueue *events;
    pid_t browser_pid;
    bool browser_exited;
    pid_t *aux_pids;
    size_t aux_pids_len;
    size_t aux_pids_cap;
    bool terminating;
    bool has_terminate_deadline;
    int64_t terminate_deadline_ms;
};

static void host_exchange(Host *h, Win *w) {
    Win tmp = h->cur;
    h->cur = *w;
    *w = tmp;
}

static void others_push(Host *h, Win w) {
    if (h->others_len == h->others_cap) {
        size_t next = h->others_cap ? h->others_cap * 2 : 4;
        Win *arr = (Win *)realloc(h->others, next * sizeof(Win));
        if (!arr) {
            win_free(&w);
            return;
        }
        h->others = arr;
        h->others_cap = next;
    }
    h->others[h->others_len++] = w;
}

static Win others_remove_at_ordered(Host *h, size_t idx) {
    Win out = h->others[idx];
    if (idx + 1 < h->others_len) {
        memmove(&h->others[idx], &h->others[idx + 1], (h->others_len - idx - 1) * sizeof(Win));
    }
    h->others_len--;
    return out;
}

static void deferred_push(Host *h, RapierEvent ev) {
    if (h->deferred_len == h->deferred_cap) {
        size_t next = h->deferred_cap ? h->deferred_cap * 2 : 16;
        RapierEvent *arr = (RapierEvent *)realloc(h->deferred, next * sizeof(RapierEvent));
        if (!arr) {
            rapier_event_free_fields(&ev);
            return;
        }
        h->deferred = arr;
        h->deferred_cap = next;
    }
    h->deferred[h->deferred_len++] = ev;
}

static bool deferred_pop_front(Host *h, RapierEvent *out) {
    if (h->deferred_len == 0) return false;
    *out = h->deferred[0];
    if (h->deferred_len > 1) {
        memmove(h->deferred, h->deferred + 1, (h->deferred_len - 1) * sizeof(RapierEvent));
    }
    h->deferred_len--;
    return true;
}

static void reap_aux_pids(Host *h) {
    size_t kept = 0;
    for (size_t i = 0; i < h->aux_pids_len; i++) {
        int st = 0;
        pid_t r = waitpid(h->aux_pids[i], &st, WNOHANG);
        if (r == 0) {
            h->aux_pids[kept++] = h->aux_pids[i];
        }
    }
    h->aux_pids_len = kept;
}

static void track_aux_pid(Host *h, pid_t pid) {
    if (pid <= 0) return;
    reap_aux_pids(h);
    if (h->aux_pids_len == h->aux_pids_cap) {
        size_t next = h->aux_pids_cap ? h->aux_pids_cap * 2 : 8;
        pid_t *arr = (pid_t *)realloc(h->aux_pids, next * sizeof(pid_t));
        if (!arr) return;
        h->aux_pids = arr;
        h->aux_pids_cap = next;
    }
    h->aux_pids[h->aux_pids_len++] = pid;
}

static bool swap_to(Host *h, const char *session) {
    if (!session) return false;
    if (h->cur.session && strcmp(h->cur.session, session) == 0) {
        return true;
    }
    for (size_t i = 0; i < h->others_len; i++) {
        if (h->others[i].session && strcmp(h->others[i].session, session) == 0) {
            Win w = h->others[i];
            h->others[i] = h->others[h->others_len - 1];
            h->others_len--;
            host_exchange(h, &w);
            others_push(h, w);
            return true;
        }
    }
    return false;
}

static HostHolding current_holding(const Host *h) {
    HostHolding hd;
    hd.file = (h->cur.current != NULL);
    hd.imported = (h->cur.origin != NULL);
    hd.unsaved = h->cur.dirty;
    hd.given_text = h->cur.text_held;
    hd.opening = (h->cur.candidate != NULL || h->cur.intake != NULL ||
                  str_vec_has_other_than(&h->cur.pending_paths, RAPIER_NEW_DOCUMENT));
    hd.others_waiting = (h->waiting_paths.len > 0);
    hd.view_open = h->cur.view_open;
    return hd;
}

static uint64_t host_cdp(Host *h, const char *method, JsonValue *params, bool use_session) {
    h->next_id++;
    JsonValue *msg = json_new_object();
    json_object_set_uint(msg, "id", h->next_id);
    json_object_set_str(msg, "method", method);
    json_object_set(msg, "params", params ? params : json_new_object());
    if (use_session && h->cur.session) {
        json_object_set_str(msg, "sessionId", h->cur.session);
    }
    size_t slen = 0;
    char *s = json_stringify(msg, &slen);
    json_free(msg);
    if (s && h->out_fd >= 0) {
        (void)write_all_fd(h->out_fd, s, slen + 1);
    }
    free(s);
    return h->next_id;
}

static void host_post(Host *h, const char *channel, JsonValue *payload) {
    if (!h->cur.has_context) {
        json_free(payload);
        return;
    }
    char *pstr = NULL;
    if (payload && json_is_string(payload)) {
        const char *s = json_as_str(payload, NULL);
        pstr = rapier_strdup(s ? s : "");
    } else if (payload) {
        pstr = json_stringify(payload, NULL);
    } else {
        pstr = rapier_strdup("null");
    }
    json_free(payload);

    JsonValue *outer = json_new_object();
    json_object_set_str(outer, "channel", channel);
    json_object_set_str(outer, "payload", pstr ? pstr : "");
    free(pstr);

    char *outer_js = json_stringify(outer, NULL);
    json_free(outer);
    char *expr = rapier_fmt("globalThis.__rapierLinuxDeliver(%s)", outer_js ? outer_js : "null");
    free(outer_js);

    JsonValue *ev = json_new_object();
    json_object_set_str(ev, "expression", expr ? expr : "");
    json_object_set_int(ev, "contextId", h->cur.context);
    free(expr);
    host_cdp(h, "Runtime.evaluate", ev, true);
}

static void host_respond(Host *h, const char *ident, bool ok, JsonValue *result, const char *error) {
    JsonValue *msg = json_new_object();
    json_object_set_str(msg, "type", "response");
    json_object_set_str(msg, "id", ident ? ident : "");
    json_object_set_bool(msg, "ok", ok);
    if (ok) {
        if (!result || json_is_null(result)) {
            json_free(result);
            json_object_set(msg, "result", json_new_object());
        } else {
            json_object_set(msg, "result", result);
        }
    } else {
        json_free(result);
        const char *err_s = (error && error[0]) ? error : "native operation failed";
        json_object_set_str(msg, "error", err_s);
    }
    host_post(h, "host", msg);
}

static void host_ok(Host *h, const char *ident, JsonValue *result) {
    host_respond(h, ident, true, result, "");
}

static void host_event(Host *h, const char *name, JsonValue *detail) {
    JsonValue *msg = json_new_object();
    json_object_set_str(msg, "type", "event");
    json_object_set_str(msg, "event", name);
    json_object_set(msg, "detail", detail ? detail : json_new_object());
    host_post(h, "host", msg);
}

static void close_attachments(Host *h) {
    attachment_free(h->cur.attachment);
    h->cur.attachment = NULL;
    attachment_opening_free(h->cur.attachment_opening);
    h->cur.attachment_opening = NULL;
}

void host_close_folder(Host *h) {
    if (!h) return;
    folder_state_free(h->cur.folder);
    h->cur.folder = NULL;
}

static void close_browser(Host *h);

static void forget_window(Host *h, const char *session) {
    if (!h->terminating) quit_checkpoints_cancel(&h->quit);
    if (!swap_to(h, session)) return;
    if (h->terminating && h->quit.has_pending) {
        if (quit_checkpoints_remove(&h->quit, session)) {
            RapierEvent ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = EVENT_QUIT;
            ev.quit_sequence = h->quit.sequence;
            event_queue_push(h->events, ev);
        }
    }
    host_close_folder(h);
    Win next;
    if (h->others_len > 0) {
        next = h->others[--h->others_len];
    } else {
        win_init(&next);
    }
    host_exchange(h, &next);
    win_free(&next);
    if (!h->cur.session && h->others_len == 0 && h->waiting_paths.len == 0 && h->new_windows.len == 0) {
        close_browser(h);
        RapierEvent ev;
        memset(&ev, 0, sizeof(ev));
        ev.kind = EVENT_EXIT;
        event_queue_push(h->events, ev);
    }
}

static char *beside_folder_alloc(const Host *h) {
    char *cand = NULL;
    if (h->cur.origin) {
        cand = rapier_strdup(h->cur.origin);
    } else if (h->cur.current) {
        cand = path_parent_alloc(h->cur.current->path);
    }
    if (cand && rapier_is_dir(cand)) return cand;
    free(cand);
    return NULL;
}

static char *folder_root_alloc(const Host *h) {
    if (!h->cur.folder || !h->cur.folder->broker) return NULL;
    const char *root = broker_root_path(h->cur.folder->broker);
    if (root && rapier_is_dir(root)) {
        return rapier_strdup(root);
    }
    return NULL;
}

static char *start_folder_alloc(const Host *h) {
    char *beside = beside_folder_alloc(h);
    if (beside) return beside;

    char *data = rapier_data_dir();
    char *lf_path = rapier_path_join(data, "rapier/last-folder");
    free(data);
    size_t len = 0;
    uint8_t *raw = rapier_read_file(lf_path, &len);
    free(lf_path);
    if (raw && rapier_utf8_valid(raw, len, NULL, NULL)) {
        while (len > 0 && raw[len - 1] == '\n') len--;
        char *saved = rapier_strndup((const char *)raw, len);
        free(raw);
        if (saved && saved[0] == '/' && rapier_is_dir(saved)) {
            return saved;
        }
        free(saved);
    } else {
        free(raw);
    }

    char *docs = files_documents_dir();
    if (docs && rapier_is_dir(docs)) return docs;
    free(docs);
    return rapier_home();
}

static char *save_start_folder_alloc(const Host *h, bool original_folder) {
    if (original_folder) {
        char *root = folder_root_alloc(h);
        if (root) return root;
    }
    return start_folder_alloc(h);
}

static char *unchosen_folder_alloc(const Host *h, bool original_folder) {
    if (original_folder) {
        char *root = folder_root_alloc(h);
        if (root) return root;
    }
    char *beside = beside_folder_alloc(h);
    if (beside) return beside;
    return files_documents_dir();
}

static void remember_folder(const char *chosen, bool is_folder) {
    if (!chosen || !chosen[0]) return;
    char *folder = is_folder ? rapier_strdup(chosen) : path_parent_alloc(chosen);
    if (folder && folder[0] == '/') {
        char *data = rapier_data_dir();
        char *dir = rapier_path_join(data, "rapier");
        char *file = rapier_path_join(dir, "last-folder");
        rapier_mkdir_p(dir, 0777);
        int fd = open(file, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
        if (fd >= 0) {
            (void)write_all_fd(fd, folder, strlen(folder));
            close(fd);
        }
        free(file);
        free(dir);
        free(data);
    }
    free(folder);
}

static void label_window(Host *h) {
    char *folder = h->cur.origin ? rapier_strdup(h->cur.origin) : beside_folder_alloc(h);
    char *shown = folder ? files_shown(folder) : rapier_strdup("");
    free(folder);

    const char *bound = NULL;
    if (h->cur.current) bound = h->cur.current->path;
    else if (h->cur.candidate) bound = h->cur.candidate->bound.path;

    char *page_name = bound ? shown_name_alloc(bound) : rapier_strdup("");
    char *real_name = bound ? path_basename_alloc(bound) : rapier_strdup("");

    if (h->cur.has_context) {
        JsonValue *s_v = json_new_string(shown ? shown : "");
        JsonValue *p_v = json_new_string(page_name ? page_name : "");
        JsonValue *r_v = json_new_string(real_name ? real_name : "");
        char *s_j = json_stringify(s_v, NULL);
        char *p_j = json_stringify(p_v, NULL);
        char *r_j = json_stringify(r_v, NULL);
        json_free(s_v);
        json_free(p_v);
        json_free(r_v);

        char *expr = rapier_fmt("globalThis.__rapierLinuxFolder && __rapierLinuxFolder(%s, %s, %s)",
                                s_j ? s_j : "\"\"", p_j ? p_j : "\"\"", r_j ? r_j : "\"\"");
        free(s_j);
        free(p_j);
        free(r_j);

        JsonValue *ev = json_new_object();
        json_object_set_str(ev, "expression", expr ? expr : "");
        json_object_set_int(ev, "contextId", h->cur.context);
        free(expr);
        host_cdp(h, "Runtime.evaluate", ev, true);
    }

    free(real_name);
    free(page_name);
    free(shown);
}

static char *binding_file_path(uint32_t slot) {
    char *inst = rapier_instance_dir();
    char *name = rapier_fmt("window-%u.json", slot);
    char *path = rapier_path_join(inst, name);
    free(name);
    free(inst);
    return path;
}

static void keep_binding(const Host *h) {
    char *file = binding_file_path(h->cur.slot);
    if (!file) return;
    if (!h->cur.current && !h->cur.dirty) {
        unlink(file);
        free(file);
        return;
    }
    JsonValue *kept = json_new_object();
    if (h->cur.current) {
        json_object_set_str(kept, "path", h->cur.current->path);
        json_object_set_str(kept, "authority", h->cur.current->authority);
        json_object_set_str(kept, "generation", h->cur.current->generation);
    }
    json_object_set_bool(kept, "dirty", h->cur.dirty);
    if (h->cur.origin) {
        json_object_set_str(kept, "origin", h->cur.origin);
    }
    if (h->cur.untitled > 0) {
        json_object_set_uint(kept, "untitled", h->cur.untitled);
    }

    char *parent = path_parent_alloc(file);
    if (parent) {
        rapier_mkdir_p(parent, 0777);
        free(parent);
    }
    size_t jlen = 0;
    char *js = json_stringify(kept, &jlen);
    json_free(kept);
    if (js) {
        (void)write_file_atomic_mode(file, js, jlen, ".new", 0600);
        free(js);
    }
    free(file);
}

typedef struct {
    uint32_t slot;
    char *path;
} UnsavedSlot;

static int cmp_unsaved_slot(const void *a, const void *b) {
    const UnsavedSlot *ua = (const UnsavedSlot *)a;
    const UnsavedSlot *ub = (const UnsavedSlot *)b;
    if (ua->slot < ub->slot) return -1;
    if (ua->slot > ub->slot) return 1;
    return strcmp(ua->path ? ua->path : "", ub->path ? ub->path : "");
}

static bool parse_slot_filename(const char *fname, uint32_t *slot_out) {
    if (strncmp(fname, "window-", 7) != 0) return false;
    const char *rest = fname + 7;
    size_t rlen = strlen(rest);
    if (rlen <= 5 || strcmp(rest + rlen - 5, ".json") != 0) return false;
    size_t num_len = rlen - 5;
    uint64_t val = 0;
    for (size_t i = 0; i < num_len; i++) {
        if (rest[i] < '0' || rest[i] > '9') return false;
        val = val * 10 + (uint64_t)(rest[i] - '0');
        if (val > UINT32_MAX) return false;
    }
    if (val == 0) return false;
    *slot_out = (uint32_t)val;
    return true;
}

static char *read_dirty_slot_path(const char *inst_dir, uint32_t slot) {
    char *fname = rapier_fmt("window-%u.json", slot);
    char *fpath = rapier_path_join(inst_dir, fname);
    free(fname);
    size_t len = 0;
    uint8_t *raw = rapier_read_file(fpath, &len);
    free(fpath);
    if (!raw) return NULL;
    JsonValue *kept = json_parse((const char *)raw, len, NULL);
    free(raw);
    if (!json_is_object(kept)) {
        json_free(kept);
        return NULL;
    }
    const JsonValue *dv = json_get(kept, "dirty");
    if (!dv || dv->type != JSON_BOOL || !dv->u.b) {
        json_free(kept);
        return NULL;
    }
    char *path = json_str_of_alloc(kept, "path");
    json_free(kept);
    return path;
}

static char *instance_kept_lookup_cb(uint32_t slot, void *userdata) {
    const char *inst_dir = (const char *)userdata;
    return read_dirty_slot_path(inst_dir, slot);
}

static UnsavedSlot *unsaved_windows_list(size_t *out_len) {
    *out_len = 0;
    char *folder = rapier_instance_dir();
    if (!folder) return NULL;
    DIR *dir = opendir(folder);
    if (!dir) {
        free(folder);
        return NULL;
    }
    UnsavedSlot *slots = NULL;
    size_t len = 0;
    size_t cap = 0;
    struct dirent *ent;
    while ((ent = readdir(dir)) != NULL) {
        uint32_t slot = 0;
        if (!parse_slot_filename(ent->d_name, &slot)) continue;
        char *path = read_dirty_slot_path(folder, slot);
        if (!path) continue;
        if (len == cap) {
            size_t next = cap ? cap * 2 : 8;
            UnsavedSlot *arr = (UnsavedSlot *)realloc(slots, next * sizeof(UnsavedSlot));
            if (!arr) {
                free(path);
                continue;
            }
            slots = arr;
            cap = next;
        }
        slots[len].slot = slot;
        slots[len].path = path;
        len++;
    }
    closedir(dir);
    free(folder);
    if (len > 1) {
        qsort(slots, len, sizeof(UnsavedSlot), cmp_unsaved_slot);
    }
    *out_len = len;
    return slots;
}

static void restore_binding(Host *h) {
    free(h->cur.origin);
    h->cur.origin = NULL;
    h->cur.dirty = false;
    h->cur.untitled = 0;
    bound_free(h->cur.current);
    h->cur.current = NULL;

    char *file = binding_file_path(h->cur.slot);
    size_t len = 0;
    uint8_t *raw = rapier_read_file(file, &len);
    free(file);
    if (!raw) return;
    JsonValue *kept = json_parse((const char *)raw, len, NULL);
    free(raw);
    if (!json_is_object(kept)) {
        json_free(kept);
        return;
    }

    h->cur.dirty = json_get_bool(kept, "dirty", false);

    char *orig = json_str_of_alloc(kept, "origin");
    if (orig && orig[0] == '/' && rapier_is_dir(orig)) {
        h->cur.origin = orig;
    } else {
        free(orig);
    }

    uint64_t unt = 0;
    const JsonValue *uv = json_get(kept, "untitled");
    if (uv && uv->type != JSON_BOOL && json_as_u64(uv, &unt)) {
        h->cur.untitled = (uint32_t)unt;
    }

    char *path = json_str_of_alloc(kept, "path");
    char *auth = json_str_of_alloc(kept, "authority");
    char *gen = json_str_of_alloc(kept, "generation");
    if (auth && auth[0] != '\0' && path && path[0] == '/' && rapier_is_file(path)) {
        h->cur.current = bound_new(path, auth, gen ? gen : "");
    }
    free(gen);
    free(auth);
    free(path);
    json_free(kept);
}

static bool spawn_process_argv(const char *exe, char *const *argv, bool use_path,
                               bool detach_pgrp, bool quiet_stdio,
                               int fd3_src, int fd4_src,
                               pid_t *pid_out, int *err_no_out) {
    if (pid_out) *pid_out = -1;
    if (err_no_out) *err_no_out = 0;
    int err_pipe[2];
    if (pipe2(err_pipe, O_CLOEXEC) != 0) {
        if (err_no_out) *err_no_out = errno;
        return false;
    }
    pid_t pid = fork();
    if (pid < 0) {
        int e = errno;
        close(err_pipe[0]);
        close(err_pipe[1]);
        if (err_no_out) *err_no_out = e;
        return false;
    }
    if (pid == 0) {
        close(err_pipe[0]);
        signal(SIGPIPE, SIG_DFL);
        if (detach_pgrp) {
            (void)setpgid(0, 0);
        }
        int null_in = open("/dev/null", O_RDONLY | O_CLOEXEC);
        if (null_in < 0 || dup2(null_in, STDIN_FILENO) < 0) {
            int e = errno ? errno : EIO;
            (void)write_all_fd(err_pipe[1], &e, sizeof(e));
            _exit(127);
        }
        if (quiet_stdio) {
            int null_out = open("/dev/null", O_WRONLY | O_CLOEXEC);
            if (null_out < 0 || dup2(null_out, STDOUT_FILENO) < 0 || dup2(null_out, STDERR_FILENO) < 0) {
                int e = errno ? errno : EIO;
                (void)write_all_fd(err_pipe[1], &e, sizeof(e));
                _exit(127);
            }
        }
        if (fd3_src >= 0 && fd4_src >= 0) {
            int rfd = fcntl(fd3_src, F_DUPFD_CLOEXEC, 10);
            int wfd = fcntl(fd4_src, F_DUPFD_CLOEXEC, 10);
            if (rfd < 0 || wfd < 0 || dup2(rfd, 3) < 0 || dup2(wfd, 4) < 0 ||
                fcntl(3, F_SETFD, 0) < 0 || fcntl(4, F_SETFD, 0) < 0) {
                int e = errno ? errno : EIO;
                (void)write_all_fd(err_pipe[1], &e, sizeof(e));
                _exit(127);
            }
        }
        if (use_path) {
            execvp(exe, argv);
        } else {
            execv(exe, argv);
        }
        int e = errno ? errno : ENOENT;
        (void)write_all_fd(err_pipe[1], &e, sizeof(e));
        _exit(127);
    }

    close(err_pipe[1]);
    int child_err = 0;
    ssize_t n = 0;
    for (;;) {
        n = read(err_pipe[0], &child_err, sizeof(child_err));
        if (n < 0 && errno == EINTR) continue;
        break;
    }
    close(err_pipe[0]);
    if (n > 0) {
        int st = 0;
        (void)waitpid(pid, &st, 0);
        if (err_no_out) *err_no_out = child_err;
        return false;
    }
    if (pid_out) *pid_out = pid;
    return true;
}

typedef struct {
    pid_t pid;
    EventQueue *events;
} SpawnWatch;

static void *spawn_watch_thread(void *arg) {
    SpawnWatch *w = (SpawnWatch *)arg;
    int st = 0;
    pid_t r;
    do {
        r = waitpid(w->pid, &st, 0);
    } while (r < 0 && errno == EINTR);
    if (!(r == w->pid && WIFEXITED(st) && WEXITSTATUS(st) == 0)) {
        RapierEvent ev;
        memset(&ev, 0, sizeof(ev));
        ev.kind = EVENT_SPAWN_FALLBACK;
        event_queue_push(w->events, ev);
    }
    event_queue_release(w->events);
    free(w);
    return NULL;
}

static void spawn_fallback(Host *h) {
    RapierEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = EVENT_SPAWN_FALLBACK;
    event_queue_push(h->events, ev);
}

static void spawn_window(Host *h) {
    char **argv = (char **)calloc(h->browser_args.len + 2, sizeof(char *));
    if (!argv) return;
    argv[0] = h->browser_path;
    for (size_t i = 0; i < h->browser_args.len; i++) {
        argv[i + 1] = h->browser_args.items[i];
    }
    argv[h->browser_args.len + 1] = NULL;
    pid_t pid = -1;
    if (spawn_process_argv(h->browser_path, argv, false, true, true, -1, -1, &pid, NULL)) {
        SpawnWatch *w = (SpawnWatch *)calloc(1, sizeof(SpawnWatch));
        pthread_t th;
        if (w) {
            w->pid = pid;
            w->events = event_queue_retain(h->events);
            pthread_attr_t attr;
            pthread_attr_init(&attr);
            pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
            if (pthread_create(&th, &attr, spawn_watch_thread, w) != 0) {
                event_queue_release(w->events);
                free(w);
                track_aux_pid(h, pid);
            }
            pthread_attr_destroy(&attr);
        } else {
            track_aux_pid(h, pid);
        }
    } else {
        spawn_fallback(h);
    }
    free(argv);
}

static bool open_external(Host *h, const char *url) {
    if (!url) return false;
    if (strncasecmp(url, "https://", 8) != 0 &&
        strncasecmp(url, "http://", 7) != 0 &&
        strncasecmp(url, "mailto:", 7) != 0) {
        return false;
    }
    char *cmd = rapier_strdup("xdg-open");
    char *arg = rapier_strdup(url);
    char *argv[3] = {cmd, arg, NULL};
    pid_t pid = -1;
    bool ok = spawn_process_argv("xdg-open", argv, true, true, true, -1, -1, &pid, NULL);
    if (ok) track_aux_pid(h, pid);
    free(arg);
    free(cmd);
    return ok;
}

typedef struct {
    int inp_fd;
    EventQueue *events;
} BrowserReaderCtx;

static void *read_browser_thread(void *arg) {
    BrowserReaderCtx *ctx = (BrowserReaderCtx *)arg;
    int inp_fd = ctx->inp_fd;
    EventQueue *events = ctx->events;
    free(ctx);

    Buf buffer;
    buf_init(&buffer);
    uint8_t *chunk = (uint8_t *)malloc(65536);
    if (!chunk) {
        RapierEvent ev;
        memset(&ev, 0, sizeof(ev));
        ev.kind = EVENT_EXIT;
        event_queue_push(events, ev);
        close(inp_fd);
        event_queue_release(events);
        return NULL;
    }

    for (;;) {
        ssize_t n = read(inp_fd, chunk, 65536);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) {
            RapierEvent ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = EVENT_EXIT;
            event_queue_push(events, ev);
            break;
        }
        if (!buf_push_bytes(&buffer, chunk, (size_t)n)) {
            RapierEvent ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = EVENT_EXIT;
            event_queue_push(events, ev);
            break;
        }
        for (;;) {
            void *nul = buffer.data ? memchr(buffer.data, '\0', buffer.len) : NULL;
            if (!nul) break;
            size_t end = (size_t)((char *)nul - buffer.data);
            JsonValue *msg = json_parse(buffer.data, end, NULL);
            size_t rem = buffer.len - (end + 1);
            if (rem > 0) {
                memmove(buffer.data, buffer.data + end + 1, rem);
            }
            buffer.len = rem;
            if (buffer.data) buffer.data[buffer.len] = '\0';
            if (msg) {
                RapierEvent ev;
                memset(&ev, 0, sizeof(ev));
                ev.kind = EVENT_CDP;
                ev.cdp = msg;
                if (!event_queue_push(events, ev)) {
                    free(chunk);
                    buf_free(&buffer);
                    close(inp_fd);
                    event_queue_release(events);
                    return NULL;
                }
            }
        }
    }

    free(chunk);
    buf_free(&buffer);
    close(inp_fd);
    event_queue_release(events);
    return NULL;
}

Host *host_launch(const char *app_dir, const char *browser_path, bool online,
                  const char *const *paths, size_t paths_len,
                  EventQueue *events, char **err_out) {
    if (err_out) *err_out = NULL;
    char *plat_err = NULL;
    const char *platform = rapier_display_platform(&plat_err);
    if (!platform) {
        if (err_out) *err_out = plat_err ? plat_err : rapier_strdup("no desktop display");
        else free(plat_err);
        return NULL;
    }

    char *inst_dir = rapier_instance_dir();
    char *profile = NULL;
    if (browser_path && strncmp(browser_path, "/snap/", 6) == 0) {
        char *inst_base = path_basename_alloc(inst_dir);
        char *disp_suffix = (inst_base && strncmp(inst_base, "display-", 8) == 0)
                          ? rapier_fmt("-%s", inst_base)
                          : rapier_strdup("");
        free(inst_base);
        char *home = rapier_home();
        char *rel = rapier_fmt("snap/chromium/common/rapier-browser%s", disp_suffix ? disp_suffix : "");
        free(disp_suffix);
        profile = rapier_path_join(home, rel);
        free(rel);
        free(home);
    } else {
        profile = rapier_path_join(inst_dir, "browser");
    }
    free(inst_dir);

    if (!profile || !rapier_mkdir_p(profile, 0777)) {
        int e = errno ? errno : EIO;
        if (err_out) {
            *err_out = rapier_fmt("cannot create %s: %s. Check write access to this folder.",
                                  profile ? profile : "", strerror(e));
        }
        free(profile);
        return NULL;
    }

    bool released_lock = false;
    int lock_errno = 0;
    if (!profile_release_foreign_lock(profile, &released_lock, &lock_errno)) {
        if (err_out) *err_out = rapier_strdup(strerror(lock_errno ? lock_errno : EIO));
        free(profile);
        return NULL;
    }

    size_t unsaved_len = 0;
    UnsavedSlot *unsaved = unsaved_windows_list(&unsaved_len);

    StrVec rest = {NULL, 0, 0};
    StrVec seen_abs = {NULL, 0, 0};
    for (size_t i = 0; i < paths_len; i++) {
        const char *p = paths[i] ? paths[i] : "";
        if (p[0] == '/') {
            if (str_vec_contains(&seen_abs, p)) continue;
            str_vec_push_take(&seen_abs, rapier_strdup(p));
        }
        str_vec_push_take(&rest, rapier_strdup(p));
    }
    str_vec_free(&seen_abs);

    char *first = str_vec_pop_front(&rest);
    char *first_view = first ? rapier_launch_fragment(first) : NULL;
    if (first_view) {
        free(first);
        first = NULL;
    }

    KeptSlot *kept_slots = unsaved_len ? (KeptSlot *)calloc(unsaved_len, sizeof(KeptSlot)) : NULL;
    for (size_t i = 0; i < unsaved_len; i++) {
        kept_slots[i].slot = unsaved[i].slot;
        kept_slots[i].path = unsaved[i].path;
    }
    uint32_t slot = host_starting_slot(first, kept_slots, unsaved_len);
    free(kept_slots);

    size_t kept_rest = 0;
    for (size_t i = 0; i < rest.len; i++) {
        bool held_by_unsaved = false;
        for (size_t j = 0; j < unsaved_len; j++) {
            if (unsaved[j].path && strcmp(unsaved[j].path, rest.items[i]) == 0) {
                held_by_unsaved = true;
                break;
            }
        }
        if (held_by_unsaved) {
            free(rest.items[i]);
        } else {
            rest.items[kept_rest++] = rest.items[i];
        }
    }
    rest.len = kept_rest;

    for (size_t i = 0; i < unsaved_len; i++) {
        if (unsaved[i].slot != slot) {
            str_vec_push_take(&rest, rapier_fmt("%s%u", RAPIER_SLOT_PREFIX, unsaved[i].slot));
        }
        free(unsaved[i].path);
    }
    free(unsaved);

    int cmd_pipe[2] = {-1, -1};
    int evt_pipe[2] = {-1, -1};
    if (pipe2(cmd_pipe, O_CLOEXEC) != 0 || pipe2(evt_pipe, O_CLOEXEC) != 0) {
        int e = errno ? errno : EIO;
        if (cmd_pipe[0] >= 0) { close(cmd_pipe[0]); close(cmd_pipe[1]); }
        if (evt_pipe[0] >= 0) { close(evt_pipe[0]); close(evt_pipe[1]); }
        if (err_out) *err_out = rapier_strdup(strerror(e));
        free(first);
        free(first_view);
        str_vec_free(&rest);
        free(profile);
        return NULL;
    }

    StrVec args = {NULL, 0, 0};
    str_vec_push_take(&args, rapier_strdup("--remote-debugging-pipe"));
    str_vec_push_take(&args, rapier_fmt("--user-data-dir=%s", profile));
    str_vec_push_take(&args, rapier_fmt("--app=%s", RAPIER_PAGE));
    str_vec_push_take(&args, rapier_strdup("--class=rapier"));
    str_vec_push_take(&args, rapier_fmt("--ozone-platform=%s", platform));
    str_vec_push_take(&args, rapier_strdup("--no-first-run"));
    str_vec_push_take(&args, rapier_strdup("--no-default-browser-check"));
    str_vec_push_take(&args, rapier_strdup("--disable-sync"));
    str_vec_push_take(&args, rapier_strdup("--disable-component-update"));
    str_vec_push_take(&args, rapier_strdup("--ignore-gpu-blocklist"));
    str_vec_push_take(&args, rapier_strdup("--disable-backgrounding-occluded-windows"));
    str_vec_push_take(&args, rapier_strdup("--disable-renderer-backgrounding"));
    if (strcmp(platform, "x11") == 0) {
        str_vec_push_take(&args, rapier_strdup("--enable-features=Vulkan"));
    }
    if (online) {
        static const char pac[] = "function FindProxyForURL(url, host) { return host === 'rapier.local' ? 'PROXY 127.0.0.1:9' : 'DIRECT'; }";
        char *pac64 = base64_encode((const uint8_t *)pac, sizeof(pac) - 1, NULL);
        str_vec_push_take(&args, rapier_fmt("--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,%s", pac64 ? pac64 : ""));
        free(pac64);
    } else {
        str_vec_push_take(&args, rapier_strdup("--proxy-server=http://127.0.0.1:9"));
        str_vec_push_take(&args, rapier_strdup("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
        str_vec_push_take(&args, rapier_strdup("--disable-background-networking"));
    }
    free(profile);

    char **spawn_argv = (char **)calloc(args.len + 2, sizeof(char *));
    spawn_argv[0] = (char *)browser_path;
    for (size_t i = 0; i < args.len; i++) {
        spawn_argv[i + 1] = args.items[i];
    }
    spawn_argv[args.len + 1] = NULL;

    bool quiet = (getenv("RAPIER_BROWSER_LOG") == NULL);
    pid_t child_pid = -1;
    int spawn_err = 0;
    bool spawned = spawn_process_argv(browser_path, spawn_argv, false, false, quiet,
                                      cmd_pipe[0], evt_pipe[1], &child_pid, &spawn_err);
    free(spawn_argv);
    close(cmd_pipe[0]);
    close(evt_pipe[1]);

    if (!spawned) {
        close(cmd_pipe[1]);
        close(evt_pipe[0]);
        if (err_out) {
            *err_out = rapier_fmt("could not start %s: %s", browser_path, strerror(spawn_err ? spawn_err : EIO));
        }
        str_vec_free(&args);
        free(first);
        free(first_view);
        str_vec_free(&rest);
        return NULL;
    }

    BrowserReaderCtx *rctx = (BrowserReaderCtx *)malloc(sizeof(BrowserReaderCtx));
    rctx->inp_fd = evt_pipe[0];
    rctx->events = event_queue_retain(events);
    pthread_t rth;
    pthread_attr_t rattr;
    pthread_attr_init(&rattr);
    pthread_attr_setdetachstate(&rattr, PTHREAD_CREATE_DETACHED);
    if (pthread_create(&rth, &rattr, read_browser_thread, rctx) != 0) {
        pthread_attr_destroy(&rattr);
        event_queue_release(rctx->events);
        free(rctx);
        close(evt_pipe[0]);
        close(cmd_pipe[1]);
        kill(child_pid, SIGKILL);
        (void)waitpid(child_pid, NULL, 0);
        if (err_out) *err_out = rapier_strdup("could not start browser reader thread");
        str_vec_free(&args);
        free(first);
        free(first_view);
        str_vec_free(&rest);
        return NULL;
    }
    pthread_attr_destroy(&rattr);

    Host *h = (Host *)calloc(1, sizeof(Host));
    h->app = rapier_strdup(app_dir);
    h->online = online;
    h->attachment_available = false;
    h->out_fd = cmd_pipe[1];
    win_init(&h->cur);
    h->cur.slot = slot;
    if (first) {
        str_vec_push_take(&h->cur.pending_paths, first);
    }
    quit_checkpoints_init(&h->quit);
    h->has_launch_deadline = true;
    h->launch_deadline_ms = now_monotonic_ms() + HOST_LAUNCH_WAIT_MS;
    h->answered = false;
    h->waiting_paths = rest;
    h->first_view = first_view;
    h->browser_path = rapier_strdup(browser_path);
    for (size_t i = 0; i < args.len; i++) {
        if (strcmp(args.items[i], "--remote-debugging-pipe") != 0) {
            str_vec_push_take(&h->browser_args, rapier_strdup(args.items[i]));
        }
    }
    str_vec_free(&args);
    h->x11 = (strcmp(platform, "x11") == 0);
    h->events = event_queue_retain(events);
    h->browser_pid = child_pid;
    return h;
}

void host_free(Host *h) {
    if (!h) return;
    if (h->out_fd >= 0) {
        close(h->out_fd);
        h->out_fd = -1;
    }
    if (h->browser_pid > 0 && !h->browser_exited) {
        int st = 0;
        pid_t r = waitpid(h->browser_pid, &st, WNOHANG);
        if (r == 0) {
            kill(h->browser_pid, SIGKILL);
            (void)waitpid(h->browser_pid, &st, 0);
        }
        h->browser_exited = true;
    }
    reap_aux_pids(h);
    free(h->aux_pids);

    win_free(&h->cur);
    for (size_t i = 0; i < h->others_len; i++) {
        win_free(&h->others[i]);
    }
    free(h->others);
    str_vec_free(&h->waiting_paths);
    free(h->first_view);
    str_vec_free(&h->view_jumps);
    str_vec_free(&h->new_windows);
    free(h->browser_path);
    str_vec_free(&h->browser_args);
    for (size_t i = 0; i < h->deferred_len; i++) {
        rapier_event_free_fields(&h->deferred[i]);
    }
    free(h->deferred);
    for (size_t i = 0; i < h->picks_len; i++) {
        pick_entry_free_fields(&h->picks[i]);
    }
    free(h->picks);
    for (size_t i = 0; i < h->chosen_saves_len; i++) {
        free(h->chosen_saves[i].token);
        free(h->chosen_saves[i].path);
    }
    free(h->chosen_saves);
    theme_palette_free(h->theme_palette);
    free(h->theme_css);
    quit_checkpoints_free(&h->quit);
    event_queue_release(h->events);
    free(h->app);
    free(h);
}

static bool next_event(Host *h, EventQueue *events, RapierEvent *out, bool *got_out, char **err_out) {
    *got_out = false;
    if (h->has_terminate_deadline) {
        int64_t left = h->terminate_deadline_ms - now_monotonic_ms();
        if (left < 0) left = 0;
        if (left > INT_MAX) left = INT_MAX;
        if (!event_queue_pop(events, (int)left, out)) {
            memset(out, 0, sizeof(*out));
            out->kind = EVENT_EXIT;
        }
        *got_out = true;
        return true;
    }
    if (!h->has_launch_deadline) {
        *got_out = event_queue_pop(events, -1, out);
        return true;
    }
    int64_t rem = h->launch_deadline_ms - now_monotonic_ms();
    if (rem < 0) rem = 0;
    if (rem > INT_MAX) rem = INT_MAX;
    bool popped = event_queue_pop(events, (int)rem, out);
    if (!popped) {
        if (now_monotonic_ms() < h->launch_deadline_ms) {
            if (err_out) {
                *err_out = rapier_fmt(
                    "the browser closed before Rapier's window opened. Check write access to the temporary folder %s (TMPDIR), or run with RAPIER_BROWSER_LOG=1 to see the browser error.",
                    temp_dir_cstr());
            }
            return false;
        }
        if (err_out) {
            if (h->answered) {
                *err_out = rapier_fmt("the browser did not show Rapier's page within %lld seconds",
                                      (long long)(HOST_PAGE_WAIT_MS / 1000LL));
            } else {
                *err_out = rapier_fmt("the browser did not answer within %lld seconds",
                                      (long long)(HOST_LAUNCH_WAIT_MS / 1000LL));
            }
        }
        return false;
    }
    if (out->kind == EVENT_EXIT) {
        rapier_event_free_fields(out);
        if (err_out) {
            *err_out = rapier_fmt(
                "the browser closed before Rapier's window opened. Check write access to the temporary folder %s (TMPDIR), or run with RAPIER_BROWSER_LOG=1 to see the browser error.",
                temp_dir_cstr());
        }
        return false;
    }
    if (!h->answered) {
        h->answered = true;
        h->launch_deadline_ms = now_monotonic_ms() + HOST_PAGE_WAIT_MS;
    }
    *got_out = true;
    return true;
}

static bool wait_cdp(Host *h, EventQueue *events, uint64_t ident, JsonValue **result_out,
                     bool *exited_out, char **err_out) {
    if (result_out) *result_out = NULL;
    if (exited_out) *exited_out = false;
    RapierEvent *held = NULL;
    size_t held_len = 0;
    size_t held_cap = 0;
    bool ok = false;

    for (;;) {
        RapierEvent ev;
        bool got = false;
        char *nerr = NULL;
        if (!next_event(h, events, &ev, &got, &nerr)) {
            if (err_out) *err_out = nerr;
            else free(nerr);
            ok = false;
            break;
        }
        if (!got || ev.kind == EVENT_EXIT) {
            rapier_event_free_fields(&ev);
            if (exited_out) *exited_out = true;
            ok = false;
            break;
        }
        uint64_t msg_id = 0;
        if (ev.kind == EVENT_CDP && ev.cdp && json_as_u64(json_get(ev.cdp, "id"), &msg_id) && msg_id == ident) {
            const JsonValue *error_obj = json_get(ev.cdp, "error");
            if (error_obj) {
                if (err_out) *err_out = json_str_of_alloc(error_obj, "message");
                rapier_event_free_fields(&ev);
                ok = false;
                break;
            }
            const JsonValue *res = json_get(ev.cdp, "result");
            if (result_out) {
                *result_out = res ? json_clone(res) : json_new_object();
            }
            rapier_event_free_fields(&ev);
            ok = true;
            break;
        }
        if (held_len == held_cap) {
            size_t next = held_cap ? held_cap * 2 : 16;
            RapierEvent *arr = (RapierEvent *)realloc(held, next * sizeof(RapierEvent));
            if (!arr) {
                rapier_event_free_fields(&ev);
                continue;
            }
            held = arr;
            held_cap = next;
        }
        held[held_len++] = ev;
    }

    for (size_t i = 0; i < held_len; i++) {
        deferred_push(h, held[i]);
    }
    free(held);
    return ok;
}

static char *adapter_source_for_slot(uint32_t slot) {
    const char *needle = "__RAPIER_SLOT__";
    const char *pos = strstr(ADAPTER, needle);
    if (!pos) return rapier_strdup(ADAPTER);
    size_t prefix_len = (size_t)(pos - ADAPTER);
    const char *suffix = pos + strlen(needle);
    return rapier_fmt("%.*s%u%s", (int)prefix_len, ADAPTER, slot, suffix);
}

static void media_to_window(Host *h) {
    ThemePalette *pal = theme_palette();
    const char *scheme = NULL;
    if (pal && pal->mode) {
        scheme = pal->mode;
    } else if (h->has_desktop_dark) {
        if (h->desktop_dark) scheme = "dark";
        else if (h->dark_emulated) scheme = "light";
    }
    JsonValue *features = json_new_array();
    if (scheme) {
        JsonValue *f = json_new_object();
        json_object_set_str(f, "name", "prefers-color-scheme");
        json_object_set_str(f, "value", scheme);
        json_array_push(features, f);
    }
    if (h->high_contrast) {
        JsonValue *f1 = json_new_object();
        json_object_set_str(f1, "name", "forced-colors");
        json_object_set_str(f1, "value", "active");
        json_array_push(features, f1);

        JsonValue *f2 = json_new_object();
        json_object_set_str(f2, "name", "prefers-contrast");
        json_object_set_str(f2, "value", "more");
        json_array_push(features, f2);
    } else if (h->contrast_emulated) {
        JsonValue *f1 = json_new_object();
        json_object_set_str(f1, "name", "forced-colors");
        json_object_set_str(f1, "value", "none");
        json_array_push(features, f1);

        JsonValue *f2 = json_new_object();
        json_object_set_str(f2, "name", "prefers-contrast");
        json_object_set_str(f2, "value", "no-preference");
        json_array_push(features, f2);
    }
    theme_palette_free(pal);

    if (json_array_len(features) > 0) {
        JsonValue *p = json_new_object();
        json_object_set(p, "features", features);
        host_cdp(h, "Emulation.setEmulatedMedia", p, true);
    } else {
        json_free(features);
    }
}

static bool read_theme(Host *h) {
    ThemePalette *pal = theme_palette();
    if (!pal && h->has_theme && h->theme_palette) {
        pal = theme_palette_clone(h->theme_palette);
    }
    char *font = theme_font();
    char *css = theme_css(pal, font ? font : "");
    free(font);
    if (!css) css = rapier_strdup("");

    bool same = h->has_theme && theme_palette_equals(pal, h->theme_palette) &&
                strcmp(css, h->theme_css ? h->theme_css : "") == 0;
    bool empty_first = !h->has_theme && css[0] == '\0';
    if (same || empty_first) {
        theme_palette_free(pal);
        free(css);
        return false;
    }
    theme_palette_free(h->theme_palette);
    free(h->theme_css);
    h->has_theme = true;
    h->theme_palette = pal;
    h->theme_css = css;
    return true;
}

static void theme_to_window(Host *h) {
    if (!h->has_theme) return;
    media_to_window(h);
    JsonValue *cv = json_new_string(h->theme_css ? h->theme_css : "");
    char *cjs = json_stringify(cv, NULL);
    json_free(cv);
    char *source = rapier_fmt("globalThis.__rapierLinuxTheme && globalThis.__rapierLinuxTheme(%s)",
                              cjs ? cjs : "\"\"");
    free(cjs);

    if (h->cur.theme_script) {
        JsonValue *rm = json_new_object();
        json_object_set_str(rm, "identifier", h->cur.theme_script);
        free(h->cur.theme_script);
        h->cur.theme_script = NULL;
        host_cdp(h, "Page.removeScriptToEvaluateOnNewDocument", rm, true);
    }

    JsonValue *add = json_new_object();
    json_object_set_str(add, "source", source ? source : "");
    uint64_t id = host_cdp(h, "Page.addScriptToEvaluateOnNewDocument", add, true);
    if (h->cur.theme_adds_len == h->cur.theme_adds_cap) {
        size_t next = h->cur.theme_adds_cap ? h->cur.theme_adds_cap * 2 : 4;
        uint64_t *arr = (uint64_t *)realloc(h->cur.theme_adds, next * sizeof(uint64_t));
        if (arr) {
            h->cur.theme_adds = arr;
            h->cur.theme_adds_cap = next;
        }
    }
    if (h->cur.theme_adds_len < h->cur.theme_adds_cap) {
        h->cur.theme_adds[h->cur.theme_adds_len++] = id;
    }

    if (h->cur.has_context) {
        JsonValue *ev = json_new_object();
        json_object_set_str(ev, "expression", source ? source : "");
        json_object_set_int(ev, "contextId", h->cur.context);
        host_cdp(h, "Runtime.evaluate", ev, true);
    }
    free(source);
}

static void apply_theme(Host *h) {
    if (!read_theme(h)) return;
    theme_to_window(h);
    size_t count = h->others_len;
    for (size_t i = 0; i < count; i++) {
        Win w = others_remove_at_ordered(h, 0);
        host_exchange(h, &w);
        theme_to_window(h);
        host_exchange(h, &w);
        others_push(h, w);
    }
}

static void apply_desktop(Host *h, DesktopSetting setting) {
    if (setting.kind == DESKTOP_DARK) {
        if (h->has_desktop_dark && h->desktop_dark == setting.enabled) return;
        h->has_desktop_dark = true;
        h->desktop_dark = setting.enabled;
    } else if (setting.kind == DESKTOP_CONTRAST) {
        if (h->high_contrast == setting.enabled) return;
        h->high_contrast = setting.enabled;
    } else {
        return;
    }
    media_to_window(h);
    size_t count = h->others_len;
    for (size_t i = 0; i < count; i++) {
        Win w = others_remove_at_ordered(h, 0);
        host_exchange(h, &w);
        media_to_window(h);
        host_exchange(h, &w);
        others_push(h, w);
    }
    if (h->has_desktop_dark && h->desktop_dark) h->dark_emulated = true;
    if (h->high_contrast) h->contrast_emulated = true;
}

static bool prepare_window(Host *h, EventQueue *events, bool *exited_out, char **err_out) {
    {
        JsonValue *pat = json_new_object();
        json_object_set_str(pat, "urlPattern", "*");
        json_object_set_str(pat, "requestStage", "Request");
        JsonValue *pats = json_new_array();
        json_array_push(pats, pat);
        JsonValue *p = json_new_object();
        json_object_set(p, "patterns", pats);
        uint64_t id = host_cdp(h, "Fetch.enable", p, true);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }
    {
        JsonValue *p = json_new_object();
        json_object_set_str(p, "name", "__rapierLinux");
        uint64_t id = host_cdp(h, "Runtime.addBinding", p, true);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }
    {
        uint64_t id = host_cdp(h, "Runtime.enable", json_new_object(), true);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }
    {
        uint64_t id = host_cdp(h, "Page.enable", json_new_object(), true);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }
    {
        uint64_t id = host_cdp(h, "Inspector.enable", json_new_object(), true);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }
    {
        char *src = adapter_source_for_slot(h->cur.slot);
        JsonValue *p = json_new_object();
        json_object_set_str(p, "source", src ? src : "");
        free(src);
        uint64_t id = host_cdp(h, "Page.addScriptToEvaluateOnNewDocument", p, true);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }

    media_to_window(h);
    theme_to_window(h);

    {
        JsonValue *p = json_new_object();
        json_object_set_str(p, "targetId", h->cur.target ? h->cur.target : "");
        uint64_t id = host_cdp(h, "Browser.getWindowForTarget", p, false);
        JsonValue *res = NULL;
        bool ex = false;
        char *ig_err = NULL;
        if (wait_cdp(h, events, id, &res, &ex, &ig_err)) {
            int64_t wid = 0;
            if (json_as_i64(json_get(res, "windowId"), &wid)) {
                h->cur.has_window_id = true;
                h->cur.window_id = wid;
            }
            json_free(res);
        } else {
            free(ig_err);
            if (ex) {
                if (exited_out) *exited_out = true;
                return false;
            }
        }
    }
    return true;
}

static void show_page(Host *h, const char *view) {
    char *url = NULL;
    if (view && view[0]) {
        str_vec_push_take(&h->view_jumps, rapier_strdup(h->cur.target ? h->cur.target : ""));
        url = rapier_fmt("%s#%s", RAPIER_PAGE, view);
    } else {
        url = rapier_strdup(RAPIER_PAGE);
    }
    JsonValue *p = json_new_object();
    json_object_set_str(p, "url", url ? url : RAPIER_PAGE);
    free(url);
    host_cdp(h, "Page.navigate", p, true);
}

static void cascade_window(Host *h, EventQueue *events, bool has_prev, int64_t prev_id, bool *exited_out) {
    if (!has_prev || wm_tiling()) return;
    JsonValue *p = json_new_object();
    json_object_set_int(p, "windowId", prev_id);
    uint64_t id = host_cdp(h, "Browser.getWindowBounds", p, false);
    JsonValue *res = NULL;
    char *ig_err = NULL;
    if (!wait_cdp(h, events, id, &res, exited_out, &ig_err)) {
        free(ig_err);
        return;
    }
    const JsonValue *bounds = json_get(res, "bounds");
    const char *wstate = json_get_str(bounds, "windowState");
    if (bounds && wstate && strcmp(wstate, "normal") == 0) {
        int64_t left = json_get_i64(bounds, "left", 0) + 32;
        int64_t top = json_get_i64(bounds, "top", 0) + 32;
        int64_t bw = json_get_i64(bounds, "width", 0);
        int64_t bh = json_get_i64(bounds, "height", 0);
        int64_t frame_x = 16;
        int64_t frame_y = 64;
        if (h->has_area) {
            if (left + bw + frame_x > h->area_left + h->area_width) left = h->area_left;
            if (top + bh + frame_y > h->area_top + h->area_height) top = h->area_top;
        }
        h->cur.has_cascade_to = true;
        h->cur.cascade_left = left;
        h->cur.cascade_top = top;
    }
    json_free(res);
}

static bool adopt_window(Host *h, EventQueue *events, char *target, bool *exited_out, char **err_out) {
    bool newest_open = false;
    if (h->has_newest) {
        if (h->cur.has_window_id && h->cur.window_id == h->newest) newest_open = true;
        for (size_t i = 0; !newest_open && i < h->others_len; i++) {
            if (h->others[i].has_window_id && h->others[i].window_id == h->newest) {
                newest_open = true;
            }
        }
    }
    bool has_prev = newest_open || h->cur.has_window_id;
    int64_t prev_id = newest_open ? h->newest : (h->cur.has_window_id ? h->cur.window_id : 0);

    Win parked;
    win_init(&parked);
    host_exchange(h, &parked);
    others_push(h, parked);

    free(h->cur.target);
    h->cur.target = target;

    char *next = str_vec_pop_front(&h->waiting_paths);
    bool has_wanted = false;
    uint32_t wanted = 0;
    if (next && strncmp(next, RAPIER_SLOT_PREFIX, strlen(RAPIER_SLOT_PREFIX)) == 0) {
        const char *num_s = next + strlen(RAPIER_SLOT_PREFIX);
        if (num_s[0] != '\0') {
            uint64_t v = 0;
            bool digits = true;
            for (size_t i = 0; num_s[i]; i++) {
                if (num_s[i] < '0' || num_s[i] > '9') { digits = false; break; }
                v = v * 10 + (uint64_t)(num_s[i] - '0');
                if (v > UINT32_MAX) { digits = false; break; }
            }
            if (digits && v > 0) {
                uint32_t cand_slot = (uint32_t)v;
                bool taken = false;
                for (size_t i = 0; i < h->others_len; i++) {
                    if (h->others[i].slot == cand_slot) { taken = true; break; }
                }
                if (!taken) {
                    has_wanted = true;
                    wanted = cand_slot;
                }
            }
        }
    }

    if (has_wanted) {
        h->cur.slot = wanted;
    } else {
        uint32_t *open_slots = h->others_len ? (uint32_t *)calloc(h->others_len, sizeof(uint32_t)) : NULL;
        for (size_t i = 0; i < h->others_len; i++) {
            open_slots[i] = h->others[i].slot;
        }
        char *inst_dir = rapier_instance_dir();
        h->cur.slot = host_next_slot(next, open_slots, h->others_len, instance_kept_lookup_cb, inst_dir);
        free(inst_dir);
        free(open_slots);
    }

    restore_binding(h);

    JsonValue *ap = json_new_object();
    json_object_set_str(ap, "targetId", h->cur.target);
    json_object_set_bool(ap, "flatten", true);
    uint64_t aid = host_cdp(h, "Target.attachToTarget", ap, false);
    JsonValue *ares = NULL;
    if (!wait_cdp(h, events, aid, &ares, exited_out, err_out)) {
        free(next);
        return false;
    }
    free(h->cur.session);
    h->cur.session = json_str_of_alloc(ares, "sessionId");
    json_free(ares);

    if (!prepare_window(h, events, exited_out, err_out)) {
        free(next);
        return false;
    }

    cascade_window(h, events, has_prev, prev_id, exited_out);
    if (*exited_out) {
        free(next);
        return false;
    }
    h->has_newest = h->cur.has_window_id;
    h->newest = h->cur.window_id;

    char *view = next ? rapier_launch_fragment(next) : NULL;
    if (next && strncmp(next, RAPIER_SLOT_PREFIX, strlen(RAPIER_SLOT_PREFIX)) != 0 && !view) {
        str_vec_push_take(&h->cur.pending_paths, next);
    } else {
        free(next);
    }

    show_page(h, view);
    free(view);
    return true;
}

static void *attachment_avail_thread(void *arg) {
    EventQueue *q = (EventQueue *)arg;
    bool avail = portal_attachment_open_available();
    RapierEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = EVENT_ATTACHMENT_AVAILABILITY;
    ev.attachment_available = avail;
    event_queue_push(q, ev);
    event_queue_release(q);
    return NULL;
}

static void desktop_setting_cb(DesktopSetting setting, void *userdata) {
    EventQueue *q = (EventQueue *)userdata;
    RapierEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = EVENT_DESKTOP;
    ev.desktop = setting;
    event_queue_push(q, ev);
}

static void *theme_watch_thread(void *arg) {
    EventQueue *q = (EventQueue *)arg;
    ThemeSignature seen = theme_signature();
    for (;;) {
        sleep_ms(500);
        ThemeSignature now = theme_signature();
        if (!theme_signature_equals(&now, &seen)) {
            seen = now;
            RapierEvent ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = EVENT_THEME;
            if (!event_queue_push(q, ev)) break;
        }
    }
    event_queue_release(q);
    return NULL;
}

static bool host_start(Host *h, EventQueue *events, bool *exited_out, char **err_out) {
    uint64_t tid = host_cdp(h, "Target.getTargets", json_new_object(), false);
    JsonValue *targets = NULL;
    if (!wait_cdp(h, events, tid, &targets, exited_out, err_out)) return false;

    const JsonValue *infos = json_get(targets, "targetInfos");
    char *found_target = NULL;
    StrVec extra_pages = {NULL, 0, 0};
    if (json_is_array(infos)) {
        size_t alen = json_array_len(infos);
        for (size_t i = 0; i < alen; i++) {
            const JsonValue *t = json_array_get(infos, i);
            const char *ttype = json_get_str(t, "type");
            const char *turl = json_get_str(t, "url");
            if (ttype && strcmp(ttype, "page") == 0 && !(turl && strncmp(turl, "chrome://", 9) == 0)) {
                if (!found_target) {
                    found_target = json_str_of_alloc(t, "targetId");
                } else {
                    str_vec_push_take(&extra_pages, json_str_of_alloc(t, "targetId"));
                }
            }
        }
    }
    json_free(targets);
    for (size_t i = 0; i < extra_pages.len; i++) {
        JsonValue *cp = json_new_object();
        json_object_set_str(cp, "targetId", extra_pages.items[i]);
        host_cdp(h, "Target.closeTarget", cp, false);
    }
    str_vec_free(&extra_pages);
    if (!found_target) {
        if (err_out) *err_out = rapier_strdup("no page");
        return false;
    }
    free(h->cur.target);
    h->cur.target = found_target;

    {
        JsonValue *ap = json_new_object();
        json_object_set_str(ap, "targetId", h->cur.target);
        json_object_set_bool(ap, "flatten", true);
        uint64_t id = host_cdp(h, "Target.attachToTarget", ap, false);
        JsonValue *res = NULL;
        if (!wait_cdp(h, events, id, &res, exited_out, err_out)) return false;
        free(h->cur.session);
        h->cur.session = json_str_of_alloc(res, "sessionId");
        json_free(res);
    }
    {
        JsonValue *dp = json_new_object();
        json_object_set_bool(dp, "discover", true);
        uint64_t id = host_cdp(h, "Target.setDiscoverTargets", dp, false);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }

    (void)read_theme(h);
    restore_binding(h);
    if (!prepare_window(h, events, exited_out, err_out)) return false;

    {
        pthread_t th;
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        EventQueue *aq = event_queue_retain(h->events);
        if (pthread_create(&th, &attr, attachment_avail_thread, aq) != 0) {
            event_queue_release(aq);
        }
        pthread_attr_destroy(&attr);
    }

    portal_watch_desktop(desktop_setting_cb, event_queue_retain(h->events));

    {
        char *h1 = NULL;
        char *h2 = NULL;
        payload_omarchy_hooks(&h1, &h2);
        bool hooked = (h1 && rapier_is_file(h1) && h2 && rapier_is_file(h2));
        free(h1);
        free(h2);
        if (!hooked) {
            pthread_t th;
            pthread_attr_t attr;
            pthread_attr_init(&attr);
            pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
            EventQueue *tq = event_queue_retain(h->events);
            if (pthread_create(&th, &attr, theme_watch_thread, tq) != 0) {
                event_queue_release(tq);
            }
            pthread_attr_destroy(&attr);
        }
    }

    {
        JsonValue *bp = json_new_object();
        json_object_set_str(bp, "behavior", "deny");
        uint64_t id = host_cdp(h, "Browser.setDownloadBehavior", bp, false);
        if (!wait_cdp(h, events, id, NULL, exited_out, err_out)) return false;
    }

    char *view = h->first_view;
    h->first_view = NULL;
    show_page(h, view);
    free(view);
    return true;
}

static char *plugin_path_alloc(const Host *h, const char *resource) {
    if (!resource) return NULL;
    size_t len = strlen(resource);
    if (len == 0 || len > 160 || resource[0] == '.') return NULL;
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)resource[i];
        if (!(isalnum(c) || c == '_' || c == '.' || c == '-')) {
            return NULL;
        }
    }
    char *pdir = rapier_path_join(h->app, "plugins");
    char *out = rapier_path_join(pdir, resource);
    free(pdir);
    return out;
}

static bool plain_asset_name(const char *file) {
    return file && file[0] != '\0' && file[0] != '.' && strchr(file, '/') == NULL;
}

static void serve_request(Host *h, const JsonValue *params) {
    const JsonValue *req_id_val = json_get(params, "requestId");
    const JsonValue *req_obj = json_get(params, "request");
    const char *url = json_get_str(req_obj, "url");
    if (!url) url = "";

    size_t origin_len = strlen(RAPIER_ORIGIN);
    if (strncmp(url, RAPIER_ORIGIN, origin_len) != 0 || url[origin_len] != '/') {
        JsonValue *cp = json_new_object();
        json_object_set(cp, "requestId", req_id_val ? json_clone(req_id_val) : json_new_string(""));
        host_cdp(h, "Fetch.continueRequest", cp, true);
        return;
    }

    const char *rest = url + origin_len + 1;
    size_t nlen = strcspn(rest, "?#");
    char *name = rapier_strndup(rest, nlen);
    if (!name) return;

    char *path = NULL;
    if (strncmp(name, "plugins/", 8) == 0) {
        path = plugin_path_alloc(h, name + 8);
    } else if (strncmp(name, "parts/", 6) == 0) {
        if (plain_asset_name(name + 6)) {
            char *pdir = rapier_path_join(h->app, "parts");
            path = rapier_path_join(pdir, name + 6);
            free(pdir);
        }
    } else if (strcmp(name, "icon-192.png") == 0 || strcmp(name, "icon-512.png") == 0) {
        path = rapier_path_join(h->app, "rapier.png");
    } else if (plain_asset_name(name)) {
        path = rapier_path_join(h->app, name);
    }

    uint8_t *body = NULL;
    size_t body_len = 0;
    if (path && rapier_is_file(path)) {
        body = rapier_read_file(path, &body_len);
    }
    free(path);

    if (body) {
        char *b64 = base64_encode(body, body_len, NULL);
        free(body);
        JsonValue *hdrs = json_new_array();
        JsonValue *h1 = json_new_object();
        json_object_set_str(h1, "name", "Content-Type");
        json_object_set_str(h1, "value", content_type_for(name));
        json_array_push(hdrs, h1);
        JsonValue *h2 = json_new_object();
        json_object_set_str(h2, "name", "Cache-Control");
        json_object_set_str(h2, "value", "no-store");
        json_array_push(hdrs, h2);

        JsonValue *fp = json_new_object();
        json_object_set(fp, "requestId", req_id_val ? json_clone(req_id_val) : json_new_string(""));
        json_object_set_int(fp, "responseCode", 200);
        json_object_set_str(fp, "body", b64 ? b64 : "");
        json_object_set(fp, "responseHeaders", hdrs);
        free(b64);
        host_cdp(h, "Fetch.fulfillRequest", fp, true);
    } else {
        JsonValue *fp = json_new_object();
        json_object_set(fp, "requestId", req_id_val ? json_clone(req_id_val) : json_new_string(""));
        json_object_set_int(fp, "responseCode", 404);
        json_object_set_str(fp, "body", "");
        host_cdp(h, "Fetch.fulfillRequest", fp, true);
    }
    free(name);
}

static bool win_holds_path(const Win *w, const char *path) {
    if (w->current && same_document(w->current->path, path)) return true;
    if (w->candidate && same_document(w->candidate->bound.path, path)) return true;
    if (path[0] == '/') {
        for (size_t i = 0; i < w->pending_paths.len; i++) {
            if (same_document(w->pending_paths.items[i], path)) return true;
        }
    }
    return false;
}

static char *window_holding_target(const Host *h, const char *path) {
    if (!path) return NULL;
    if (win_holds_path(&h->cur, path)) {
        return rapier_strdup(h->cur.target ? h->cur.target : "");
    }
    for (size_t i = 0; i < h->others_len; i++) {
        if (win_holds_path(&h->others[i], path)) {
            return rapier_strdup(h->others[i].target ? h->others[i].target : "");
        }
    }
    return NULL;
}

static void send_chunk(Host *h) {
    Intake *st = h->cur.intake;
    if (!st) return;
    if (st->offset >= st->bytes_len) {
        if (st->sent_end) return;
        JsonValue *end = json_new_object();
        json_object_set_str(end, "type", "end");
        json_object_set_uint(end, "id", st->id);
        json_object_set_uint(end, "deliveryGeneration", st->delivery);
        json_object_set_str(end, "fileGeneration", st->generation ? st->generation : "");
        st->sent_end = true;
        host_post(h, "intake", end);
        return;
    }
    size_t end_off = st->offset + HOST_CHUNK;
    if (end_off > st->bytes_len) end_off = st->bytes_len;
    char *part = base64_encode(st->bytes + st->offset, end_off - st->offset, NULL);
    st->offset = end_off;

    char *rid = rapier_fmt("%llu", (unsigned long long)st->id);
    JsonValue *meta = json_new_object();
    json_object_set_uint(meta, "sequence", st->sequence);

    JsonValue *msg = json_new_object();
    json_object_set_int(msg, "v", 1);
    json_object_set_str(msg, "op", "intake.chunk");
    json_object_set_str(msg, "requestId", rid ? rid : "0");
    json_object_set_str(msg, "generation", st->frame ? st->frame : "");
    json_object_set(msg, "meta", meta);
    json_object_set_str(msg, "bytes", part ? part : "");
    free(rid);
    free(part);
    host_post(h, "intake", msg);
}

static bool starts_with_doctype_html(const uint8_t *data, size_t len) {
    if (!rapier_utf8_valid(data, len, NULL, NULL)) return false;
    size_t pos = 0;
    while (pos + 3 <= len && data[pos] == 0xEF && data[pos + 1] == 0xBB && data[pos + 2] == 0xBF) {
        pos += 3;
    }
    while (pos < len) {
        uint32_t cp = 0;
        size_t adv = decode_utf8_cp(data + pos, len - pos, &cp);
        if (!is_unicode_ws(cp)) break;
        pos += adv;
    }
    size_t rem = len - pos;
    if (rem < 14) return false;
    const char *s = (const char *)(data + pos);
    return strncmp(s, "<!DOCTYPE html", 14) == 0 || strncmp(s, "<!doctype html", 14) == 0;
}

static bool begin_text(Host *h, uint8_t *data, size_t data_len, char *origin_take, char **err_out) {
    if (h->cur.intake || h->cur.candidate) {
        free(data);
        free(origin_take);
        if (err_out) *err_out = rapier_strdup("another file open is already in progress");
        return false;
    }
    h->cur.text_held = (data_len > 0);
    bound_free(h->cur.current);
    h->cur.current = NULL;
    free(h->cur.origin);
    h->cur.origin = origin_take;
    keep_binding(h);
    label_window(h);

    uint32_t unt = 1;
    for (uint32_t n = 1; n < UINT32_MAX; n++) {
        bool used = false;
        for (size_t i = 0; i < h->others_len; i++) {
            if (h->others[i].untitled == n) { used = true; break; }
        }
        if (!used) { unt = n; break; }
    }
    h->cur.untitled = unt;

    const char *suffix = starts_with_doctype_html(data, data_len) ? "html" : "md";
    char *name = (unt > 1) ? rapier_fmt("untitled %u.%s", unt, suffix) : rapier_fmt("untitled.%s", suffix);

    if (data_len == 0) {
        free(data);
        JsonValue *d = json_new_object();
        json_object_set_str(d, "name", name ? name : "untitled.md");
        free(name);
        host_event(h, "document.new", d);
        return true;
    }

    h->intake_id++;
    h->delivery++;
    char *frame = rapier_random_hex_alloc(16);

    JsonValue *begin = json_new_object();
    json_object_set_str(begin, "type", "begin");
    json_object_set_uint(begin, "id", h->intake_id);
    json_object_set_uint(begin, "deliveryGeneration", h->delivery);
    json_object_set_str(begin, "generation", frame ? frame : "");
    json_object_set_str(begin, "name", name ? name : "untitled.md");
    json_object_set_null(begin, "path");
    json_object_set_str(begin, "documentAuthority", "");
    json_object_set_null(begin, "fileGeneration");
    json_object_set_str(begin, "purpose", "external");
    json_object_set_bool(begin, "transient", true);
    json_object_set_bool(begin, "binary", false);
    free(name);

    host_post(h, "intake", json_clone(begin));

    Intake *in = (Intake *)calloc(1, sizeof(Intake));
    in->begin = begin;
    in->sent_end = false;
    in->restart = false;
    in->id = h->intake_id;
    in->delivery = h->delivery;
    in->frame = frame;
    in->bytes = data;
    in->bytes_len = data_len;
    in->offset = 0;
    in->sequence = 0;
    in->generation = rapier_strdup("");
    h->cur.intake = in;

    send_chunk(h);
    return true;
}

static char *normalize_against_cwd(const char *path) {
    if (!path) return files_normalize("/");
    if (path[0] == '/') return files_normalize(path);
    char *cwd = getcwd(NULL, 0);
    char *joined = rapier_path_join(cwd ? cwd : "", path);
    free(cwd);
    char *norm = files_normalize(joined ? joined : "/");
    free(joined);
    return norm;
}

static bool begin_intake(Host *h, const char *raw_path, const char *purpose, char **err_out) {
    if (err_out) *err_out = NULL;
    if (h->cur.intake || h->cur.candidate) {
        if (err_out) *err_out = rapier_strdup("another file open is already in progress");
        return false;
    }
    if (strcmp(raw_path, RAPIER_NEW_DOCUMENT) == 0) {
        return begin_text(h, NULL, 0, NULL, err_out);
    }
    size_t slen = strlen(RAPIER_STDIN_DOCUMENT);
    if (strncmp(raw_path, RAPIER_STDIN_DOCUMENT, slen) == 0) {
        char *perr = NULL;
        JsonValue *input = json_parse_cstr(raw_path + slen, &perr);
        if (!json_is_object(input)) {
            json_free(input);
            if (err_out) *err_out = perr ? perr : rapier_strdup("invalid stdin payload");
            else free(perr);
            return false;
        }
        free(perr);
        const char *file = json_get_str(input, "path");
        if (!file) {
            json_free(input);
            if (err_out) *err_out = rapier_strdup("missing stdin file");
            return false;
        }
        const char *folder_s = json_get_str(input, "folder");
        char *origin = (folder_s && folder_s[0] == '/' && rapier_is_dir(folder_s))
                     ? rapier_strdup(folder_s)
                     : NULL;
        size_t dlen = 0;
        uint8_t *data = rapier_read_file(file, &dlen);
        if (!data) {
            int e = errno ? errno : EIO;
            json_free(input);
            free(origin);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
        unlink(file);
        json_free(input);
        return begin_text(h, data, dlen, origin, err_out);
    }

    char *path = normalize_against_cwd(raw_path);
    uint8_t *data = NULL;
    size_t data_len = 0;
    char *generation = NULL;
    char *snap_err = NULL;
    errno = 0;
    bool snap_ok = files_read_snapshot(path, &data, &data_len, &generation, &snap_err);
    if (!snap_ok) {
        struct stat st;
        bool missing = (stat(path, &st) != 0 && errno == ENOENT);
        if (missing && strcmp(purpose, "compare") != 0) {
            free(snap_err);
            data = NULL;
            data_len = 0;
            generation = rapier_strdup("");
        } else {
            free(path);
            if (err_out) *err_out = snap_err ? snap_err : rapier_strdup("could not read file");
            else free(snap_err);
            return false;
        }
    }

    if (strcmp(purpose, "compare") != 0) {
        h->cur.untitled = 0;
        free(h->cur.origin);
        h->cur.origin = path_parent_alloc(path);
        label_window(h);
    }

    h->intake_id++;
    h->delivery++;
    char *frame = rapier_random_hex_alloc(16);
    char *authority = files_authority_for(path);

    if (strcmp(purpose, "compare") != 0) {
        candidate_free(h->cur.candidate);
        h->cur.candidate = candidate_new(h->intake_id, path, authority, generation);
    }

    bool binary = false;
    if (strcmp(purpose, "compare") != 0) {
        for (size_t i = 0; i < 14; i++) {
            if (ends_with_ascii_ci(path, BINARY_EXTS[i])) {
                binary = true;
                break;
            }
        }
    }

    const char *picture_mime = NULL;
    if (ends_with_ascii_ci(path, ".heic")) picture_mime = "image/heic";
    else if (ends_with_ascii_ci(path, ".heif")) picture_mime = "image/heif";
    else if (ends_with_ascii_ci(path, ".png")) picture_mime = "image/png";
    else if (ends_with_ascii_ci(path, ".jpg") || ends_with_ascii_ci(path, ".jpeg")) picture_mime = "image/jpeg";
    else if (ends_with_ascii_ci(path, ".gif")) picture_mime = "image/gif";
    else if (ends_with_ascii_ci(path, ".webp")) picture_mime = "image/webp";
    else if (ends_with_ascii_ci(path, ".avif")) picture_mime = "image/avif";
    else if (ends_with_ascii_ci(path, ".jxl")) picture_mime = "image/jxl";

    char *sname = shown_name_alloc(path);
    JsonValue *begin = json_new_object();
    json_object_set_str(begin, "type", "begin");
    json_object_set_uint(begin, "id", h->intake_id);
    json_object_set_uint(begin, "deliveryGeneration", h->delivery);
    json_object_set_str(begin, "generation", frame ? frame : "");
    json_object_set_str(begin, "name", sname ? sname : "document.md");
    json_object_set_str(begin, "path", path);
    json_object_set_str(begin, "documentAuthority", authority ? authority : "");
    json_object_set_str(begin, "fileGeneration", generation ? generation : "");
    json_object_set_str(begin, "purpose", purpose);
    json_object_set_bool(begin, "binary", binary);
    if (binary && picture_mime) {
        json_object_set_str(begin, "contentType", picture_mime);
    }
    free(sname);
    free(authority);
    free(path);

    host_post(h, "intake", json_clone(begin));

    Intake *in = (Intake *)calloc(1, sizeof(Intake));
    in->begin = begin;
    in->sent_end = false;
    in->restart = false;
    in->id = h->intake_id;
    in->delivery = h->delivery;
    in->frame = frame;
    in->bytes = data;
    in->bytes_len = data_len;
    in->offset = 0;
    in->sequence = 0;
    in->generation = generation;
    h->cur.intake = in;

    send_chunk(h);
    return true;
}

static void pump_intake(Host *h) {
    while (h->cur.intake_ready && !h->cur.intake && !h->cur.candidate) {
        char *path = str_vec_pop_front(&h->cur.pending_paths);
        if (!path) return;
        char *err = NULL;
        if (begin_intake(h, path, "external", &err)) {
            free(path);
            return;
        }
        char *sname = shown_name_alloc(path);
        JsonValue *d = json_new_object();
        json_object_set_str(d, "name", sname ? sname : "document.md");
        json_object_set_str(d, "error", err ? err : "failed to open file");
        json_object_set_str(d, "message", err ? err : "failed to open file");
        free(sname);
        free(err);
        free(path);
        host_event(h, "file.openFailed", d);
    }
}

static void prime_intake(Host *h) {
    if (h->cur.intake_ready && !h->cur.page_ready && h->cur.pending_paths.len > 0 &&
        strcmp(h->cur.pending_paths.items[0], RAPIER_NEW_DOCUMENT) != 0) {
        pump_intake(h);
    }
}

static void open_path(Host *h, const char *path) {
    char *frag = rapier_launch_fragment(path);
    if (frag) {
        free(frag);
        str_vec_push_take(&h->waiting_paths, rapier_strdup(path));
        spawn_window(h);
        return;
    }
    char *target = window_holding_target(h, path);
    if (target) {
        JsonValue *p = json_new_object();
        json_object_set_str(p, "targetId", target);
        free(target);
        host_cdp(h, "Target.activateTarget", p, false);
        return;
    }
    if (path[0] == '/' && str_vec_contains(&h->waiting_paths, path)) {
        return;
    }
    if (host_goes_to(current_holding(h), HOST_ROUTE_FILE) == HOST_PLACE_OWN_WINDOW) {
        str_vec_push_take(&h->waiting_paths, rapier_strdup(path));
        spawn_window(h);
    } else {
        if (strcmp(path, RAPIER_NEW_DOCUMENT) != 0) {
            str_vec_remove_all(&h->cur.pending_paths, RAPIER_NEW_DOCUMENT);
        }
        str_vec_push_take(&h->cur.pending_paths, rapier_strdup(path));
        pump_intake(h);
    }
}

static void fit_window(Host *h, const JsonValue *sizes) {
    int64_t left = 0, top = 0, width = 0, height = 0, outer_w = 0, outer_h = 0;
    if (!h->cur.has_window_id ||
        !json_as_i64(json_get(sizes, "left"), &left) ||
        !json_as_i64(json_get(sizes, "top"), &top) ||
        !json_as_i64(json_get(sizes, "width"), &width) ||
        !json_as_i64(json_get(sizes, "height"), &height) ||
        !json_as_i64(json_get(sizes, "outerWidth"), &outer_w) ||
        !json_as_i64(json_get(sizes, "outerHeight"), &outer_h)) {
        return;
    }
    if (width < 320 || height < 240) return;
    h->has_area = true;
    h->area_left = left;
    h->area_top = top;
    h->area_width = width;
    h->area_height = height;

    int64_t cap_w1 = width * 85 / 100;
    int64_t cap_w2 = width - 16 - 3 * 32;
    int64_t fit_w = outer_w;
    if (cap_w1 < fit_w) fit_w = cap_w1;
    if (cap_w2 < fit_w) fit_w = cap_w2;

    int64_t cap_h1 = height * 85 / 100;
    int64_t cap_h2 = height - 64 - 3 * 32;
    int64_t fit_h = outer_h;
    if (cap_h1 < fit_h) fit_h = cap_h1;
    if (cap_h2 < fit_h) fit_h = cap_h2;

    if (wm_tiling() || (fit_w == outer_w && fit_h == outer_h)) {
        return;
    }

    JsonValue *bounds = json_new_object();
    json_object_set_str(bounds, "windowState", "normal");
    json_object_set_int(bounds, "width", fit_w);
    json_object_set_int(bounds, "height", fit_h);

    JsonValue *p = json_new_object();
    json_object_set_int(p, "windowId", h->cur.window_id);
    json_object_set(p, "bounds", bounds);
    host_cdp(h, "Browser.setWindowBounds", p, false);
}

static bool quit_all(Host *h, bool ready_only) {
    if (h->quit.has_pending) return false;
    StrVec sessions = {NULL, 0, 0};
    if (h->cur.session) {
        str_vec_push_take(&sessions, rapier_strdup(h->cur.session));
    }
    for (size_t i = 0; i < h->others_len; i++) {
        if (h->others[i].session) {
            str_vec_push_take(&sessions, rapier_strdup(h->others[i].session));
        }
    }
    QuitOwner *owners = (QuitOwner *)calloc(sessions.len ? sessions.len : 1, sizeof(QuitOwner));
    size_t owned = 0;
    for (size_t i = 0; i < sessions.len; i++) {
        if (!swap_to(h, sessions.items[i])) continue;
        if (!h->cur.page_ready || !h->cur.has_context) {
            if (ready_only) continue;
            free(owners);
            str_vec_free(&sessions);
            return false;
        }
        owners[owned].session = sessions.items[i];
        owners[owned].context = h->cur.context;
        owned++;
    }
    if (owned == 0) {
        free(owners);
        str_vec_free(&sessions);
        return ready_only;
    }
    uint64_t cp = quit_checkpoints_begin(&h->quit, owners, owned);
    for (size_t i = 0; i < owned; i++) {
        swap_to(h, owners[i].session);
        JsonValue *d = json_new_object();
        json_object_set_uint(d, "checkpoint", cp);
        host_event(h, "window.checkpointRequested", d);
    }
    free(owners);
    str_vec_free(&sessions);
    return false;
}

static void close_browser(Host *h) {
    StrVec sessions = {NULL, 0, 0};
    if (h->cur.session) {
        str_vec_push_take(&sessions, rapier_strdup(h->cur.session));
    }
    for (size_t i = 0; i < h->others_len; i++) {
        if (h->others[i].session) {
            str_vec_push_take(&sessions, rapier_strdup(h->others[i].session));
        }
    }
    for (size_t i = 0; i < sessions.len; i++) {
        if (swap_to(h, sessions.items[i]) && h->cur.has_context) {
            JsonValue *p = json_new_object();
            json_object_set_str(p, "expression", "globalThis.__rapierLinuxAllowClose && __rapierLinuxAllowClose()");
            json_object_set_int(p, "contextId", h->cur.context);
            host_cdp(h, "Runtime.evaluate", p, true);
        }
    }
    str_vec_free(&sessions);
    host_cdp(h, "Browser.close", json_new_object(), false);
    int64_t deadline = now_monotonic_ms() + 4000LL;
    while (h->browser_pid > 0 && !h->browser_exited) {
        int st = 0;
        pid_t r = waitpid(h->browser_pid, &st, WNOHANG);
        if (r == h->browser_pid || (r < 0 && errno == ECHILD)) {
            h->browser_exited = true;
            break;
        }
        if (now_monotonic_ms() > deadline) {
            kill(h->browser_pid, SIGKILL);
            (void)waitpid(h->browser_pid, &st, 0);
            h->browser_exited = true;
            break;
        }
        sleep_ms(50);
    }
}

static void begin_closing_checkpoint(Host *h) {
    if (h->cur.has_closing_checkpoint) return;
    uint64_t cp = 9000000000000ULL + (uint64_t)h->cur.slot;
    h->cur.has_closing_checkpoint = true;
    h->cur.closing_checkpoint = cp;
    JsonValue *d = json_new_object();
    json_object_set_uint(d, "checkpoint", cp);
    host_event(h, "window.checkpointRequested", d);
}

static void save_result_emit(Host *h, const Transfer *session, const char *status, bool ok,
                             const char *error, const char *path, const char *generation,
                             bool published, bool selected, const char *code) {
    JsonValue *detail = json_new_object();
    json_object_set_str(detail, "requestId", session->request_id);
    json_object_set_str(detail, "purpose", session->purpose);
    json_object_set_str(detail, "documentAuthority", session->authority);
    json_object_set(detail, "documentGeneration",
                    session->document_generation ? json_clone(session->document_generation) : json_new_int(0));
    json_object_set(detail, "documentRevision",
                    session->document_revision ? json_clone(session->document_revision) : json_new_int(0));
    json_object_set_uint(detail, "payloadLength", session->length);
    json_object_set_str(detail, "payloadDigest", session->digest);
    json_object_set_str(detail, "status", status);
    json_object_set_bool(detail, "ok", ok);
    json_object_set_bool(detail, "verified", ok);
    json_object_set_bool(detail, "bindingPublished", published);
    if (path && path[0]) {
        char *dname = shown_name_alloc(path);
        json_object_set_str(detail, "destinationName", dname ? dname : "");
        free(dname);
    } else {
        json_object_set_str(detail, "destinationName", "");
    }
    json_object_set_bool(detail, "destinationSelected", selected);
    if (code && code[0]) {
        json_object_set_str(detail, "errorCode", code);
    }

    bool had_unchosen = (h->cur.saved_where != NULL);
    free(h->cur.saved_where);
    h->cur.saved_where = NULL;

    if (strcmp(status, "confirmed") == 0 && path && path[0]) {
        char *folder = path_parent_alloc(path);
        if (folder) {
            char *shown = files_shown(folder);
            json_object_set_str(detail, "savedWhere", shown ? shown : "");
            free(shown);
            free(folder);
        }
        if (had_unchosen) {
            json_object_set_bool(detail, "noChooser", true);
        }
    }
    if (error && error[0]) {
        json_object_set_str(detail, "error", error);
    }
    if (path && path[0]) {
        json_object_set_str(detail, "path", path);
    }
    if (generation && generation[0]) {
        json_object_set_str(detail, "fileGeneration", generation);
    }

    JsonValue *msg = json_new_object();
    json_object_set_str(msg, "type", "event");
    json_object_set_str(msg, "event", "document.saveResult");
    json_object_set(msg, "detail", detail);

    size_t kept = 0;
    for (size_t i = 0; i < h->cur.receipts_len; i++) {
        if (strcmp(h->cur.receipts[i].request_id, session->request_id) == 0 &&
            strcmp(h->cur.receipts[i].digest, session->digest) == 0) {
            receipt_free_fields(&h->cur.receipts[i]);
        } else {
            h->cur.receipts[kept++] = h->cur.receipts[i];
        }
    }
    h->cur.receipts_len = kept;

    if (h->cur.receipts_len == h->cur.receipts_cap) {
        size_t next = h->cur.receipts_cap ? h->cur.receipts_cap * 2 : 8;
        Receipt *arr = (Receipt *)realloc(h->cur.receipts, next * sizeof(Receipt));
        if (arr) {
            h->cur.receipts = arr;
            h->cur.receipts_cap = next;
        }
    }
    if (h->cur.receipts_len < h->cur.receipts_cap) {
        h->cur.receipts[h->cur.receipts_len].request_id = rapier_strdup(session->request_id);
        h->cur.receipts[h->cur.receipts_len].digest = rapier_strdup(session->digest);
        h->cur.receipts[h->cur.receipts_len].message = json_clone(msg);
        h->cur.receipts_len++;
    }

    host_post(h, "host", msg);
}

static void notify_linked_windows(Host *h, const char *path, const char *generation) {
    struct stat saved;
    if (stat(path, &saved) != 0) return;
    size_t count = h->others_len;
    for (size_t i = 0; i < count; i++) {
        Win w = others_remove_at_ordered(h, 0);
        host_exchange(h, &w);
        if (h->cur.current && strcmp(h->cur.current->generation, generation) != 0) {
            Bound *b = bound_clone(h->cur.current);
            struct stat other_st;
            if (b && stat(b->path, &other_st) == 0 &&
                other_st.st_dev == saved.st_dev && other_st.st_ino == saved.st_ino) {
                JsonValue *d = json_new_object();
                json_object_set_str(d, "path", b->path);
                json_object_set_str(d, "documentAuthority", b->authority);
                json_object_set_str(d, "fileGeneration", generation);
                host_event(h, "file.changed", d);
            }
            bound_free(b);
        }
        host_exchange(h, &w);
        others_push(h, w);
    }
}

typedef struct {
    uint64_t id;
    bool save;
    char *name;
    char *title;
    bool directory;
    char *start_dir;
    char *parent;
    EventQueue *events;
} PickWorkerCtx;

static void *pick_worker_thread(void *arg) {
    PickWorkerCtx *ctx = (PickWorkerCtx *)arg;
    char *picked_path = NULL;
    char *err = NULL;
    bool ok = portal_pick(ctx->save, ctx->name, ctx->title, ctx->directory,
                          ctx->start_dir, ctx->parent, &picked_path, &err);
    RapierEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = EVENT_PICKED;
    ev.picked.id = ctx->id;
    ev.picked.ok = ok;
    ev.picked.value = ok ? (picked_path ? picked_path : rapier_strdup("")) : (err ? err : rapier_strdup(PORTAL_CHOOSER_FAILED));
    if (ok) free(err);
    else free(picked_path);
    event_queue_push(ctx->events, ev);
    event_queue_release(ctx->events);
    free(ctx->name);
    free(ctx->title);
    free(ctx->start_dir);
    free(ctx->parent);
    free(ctx);
    return NULL;
}

static void start_pick(Host *h, PickKind kind, const char *ident, bool compare,
                       const char *save_name_wanted, bool original_folder, Transfer *transfer_take,
                       bool save, const char *suggested_name, const char *title,
                       bool directory, const char *start_dir) {
    h->next_pick++;
    uint64_t id = h->next_pick;
    if (h->picks_len == h->picks_cap) {
        size_t next = h->picks_cap ? h->picks_cap * 2 : 8;
        PickEntry *arr = (PickEntry *)realloc(h->picks, next * sizeof(PickEntry));
        if (!arr) {
            transfer_free(transfer_take);
            return;
        }
        h->picks = arr;
        h->picks_cap = next;
    }
    PickEntry *pe = &h->picks[h->picks_len++];
    memset(pe, 0, sizeof(*pe));
    pe->id = id;
    pe->session = h->cur.session ? rapier_strdup(h->cur.session) : NULL;
    pe->kind = kind;
    pe->ident = ident ? rapier_strdup(ident) : NULL;
    pe->compare = compare;
    pe->name = save_name_wanted ? rapier_strdup(save_name_wanted) : NULL;
    pe->original_folder = original_folder;
    pe->transfer = transfer_take;

    char *parent = h->x11 ? portal_x11_parent((uint32_t)h->browser_pid) : rapier_strdup("");
    PickWorkerCtx *wctx = (PickWorkerCtx *)malloc(sizeof(PickWorkerCtx));
    wctx->id = id;
    wctx->save = save;
    wctx->name = rapier_strdup(suggested_name ? suggested_name : "");
    wctx->title = rapier_strdup(title ? title : "");
    wctx->directory = directory;
    wctx->start_dir = rapier_strdup(start_dir ? start_dir : "");
    wctx->parent = parent ? parent : rapier_strdup("");
    wctx->events = event_queue_retain(h->events);

    pthread_t th;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    if (pthread_create(&th, &attr, pick_worker_thread, wctx) != 0) {
        event_queue_release(wctx->events);
        free(wctx->name);
        free(wctx->title);
        free(wctx->start_dir);
        free(wctx->parent);
        free(wctx);
    }
    pthread_attr_destroy(&attr);
}

static char *find_existing_ancestor_dir(const char *folder) {
    char *cur = rapier_strdup(folder);
    while (cur && cur[0]) {
        if (rapier_is_dir(cur)) return cur;
        char *parent = path_parent_alloc(cur);
        free(cur);
        cur = parent;
    }
    free(cur);
    return rapier_strdup(folder);
}

static JsonValue *complete_transfer(Host *h, Transfer *session,
                                    bool has_pick, bool pick_ok, const char *pick_val,
                                    bool forced_unchosen) {
    bool picked = has_pick;
    bool unchosen = forced_unchosen;
    char *raw_dest = NULL;

    if (has_pick) {
        if (pick_ok) {
            if (!pick_val || pick_val[0] == '\0') {
                save_result_emit(h, session, "cancelled", false, "", "", "", false, false, "");
                transfer_free(session);
                JsonValue *r = json_new_object();
                json_object_set_bool(r, "accepted", true);
                json_object_set_bool(r, "picker", true);
                return r;
            }
            if (!unchosen) {
                remember_folder(pick_val, false);
            }
            raw_dest = rapier_strdup(pick_val);
        } else {
            const char *reason = pick_val ? pick_val : PORTAL_CHOOSER_FAILED;
            if (strcmp(reason, PORTAL_NO_CHOOSER) != 0) {
                save_result_emit(h, session, "failed", false, reason, "", "", false, false, "");
                transfer_free(session);
                JsonValue *r = json_new_object();
                json_object_set_bool(r, "accepted", true);
                json_object_set_bool(r, "picker", true);
                return r;
            }
            char *folder = unchosen_folder_alloc(h, session->original_folder);
            if (!folder || !rapier_mkdir_p(folder, 0777)) {
                free(folder);
                save_result_emit(h, session, "failed", false, reason, "", "", false, false, "no_file_chooser");
                transfer_free(session);
                JsonValue *r = json_new_object();
                json_object_set_bool(r, "accepted", true);
                json_object_set_bool(r, "picker", true);
                return r;
            }
            unchosen = true;
            free(h->cur.saved_where);
            h->cur.saved_where = files_shown(folder);
            raw_dest = files_unused_name(folder, session->name);
            free(folder);
        }
    } else {
        if (h->cur.current && strcmp(h->cur.current->authority, session->authority) == 0) {
            raw_dest = rapier_strdup(h->cur.current->path);
        } else {
            save_result_emit(h, session, "failed", false, "no verified overwrite authority exists",
                             "", "", false, false, "");
            transfer_free(session);
            JsonValue *r = json_new_object();
            json_object_set_bool(r, "accepted", true);
            json_object_set_bool(r, "picker", false);
            return r;
        }
    }

    char *destination = files_normalize(raw_dest ? raw_dest : "/");
    free(raw_dest);

    char *generation = NULL;
    int err_no = 0;
    char *err_msg = NULL;

    char actual_digest[65];
    files_sha256(session->bytes, session->bytes_len, actual_digest);
    if (session->bytes_len != session->length || strcmp(actual_digest, session->digest) != 0) {
        err_no = 0;
        err_msg = rapier_strdup("transferred bytes do not match the intended document");
        goto write_failed;
    }

    {
        struct stat dst_st;
        if (!session->exclusive && stat(destination, &dst_st) == 0 && (dst_st.st_mode & 0222) == 0) {
            err_no = EACCES;
            err_msg = rapier_strdup("the file is read-only");
            goto write_failed;
        }
    }

    {
        char *folder = path_parent_alloc(destination);
        if (folder && folder[0]) {
            char *existing = find_existing_ancestor_dir(folder);
            struct stat ex_st;
            if (existing && stat(existing, &ex_st) == 0 && (ex_st.st_mode & 0222) == 0 &&
                (session->exclusive || !rapier_is_file(destination))) {
                free(existing);
                free(folder);
                err_no = EACCES;
                err_msg = rapier_strdup(READ_ONLY_FOLDER);
                goto write_failed;
            }
            free(existing);
            if (!rapier_mkdir_p(folder, 0777)) {
                err_no = errno ? errno : EIO;
                err_msg = rapier_strdup(strerror(err_no));
                free(folder);
                goto write_failed;
            }
        }
        free(folder);
    }

    if (!picked) {
        char *actual = files_generation_of(destination);
        if (!actual) actual = rapier_strdup("");
        const char *expected = h->cur.current ? h->cur.current->generation : "";
        const char *named = json_is_string(session->file_generation)
                          ? json_as_str(session->file_generation, NULL)
                          : NULL;
        if (named && named[0] == '\0') named = NULL;
        if (strcmp(actual, expected) != 0 || (named && strcmp(named, actual) != 0)) {
            JsonValue *d = json_new_object();
            json_object_set_str(d, "path", destination);
            json_object_set_str(d, "documentAuthority", session->authority);
            if (actual[0] == '\0') {
                json_object_set_bool(d, "missing", true);
            } else {
                json_object_set_str(d, "fileGeneration", actual);
            }
            host_event(h, "file.changed", d);
            err_no = 0;
            err_msg = rapier_strdup(actual[0] == '\0'
                                    ? "could not verify the source; retry when it is available"
                                    : "the file changed outside Rapier");
            free(actual);
            goto write_failed;
        }
        free(actual);
    }

    if (unchosen || session->exclusive) {
        if (session->exclusive && strcmp(session->purpose, "saveInPlace") == 0) {
            err_no = 0;
            err_msg = rapier_strdup("exclusive copy cannot replace an in-place save");
            goto write_failed;
        }
        if (!files_write_new_copy(destination, session->bytes, session->bytes_len, session->digest,
                                  &generation, &err_no, &err_msg)) {
            goto write_failed;
        }
        mode_t mask = umask(0022);
        umask(mask);
        if (chmod(destination, (mode_t)(0644 & ~mask)) != 0) {
            err_no = errno ? errno : EIO;
            free(generation);
            generation = NULL;
            free(err_msg);
            err_msg = rapier_strdup(strerror(err_no));
            goto write_failed;
        }
    } else {
        char *inst = rapier_instance_dir();
        char *rec = rapier_path_join(inst, "pending-saves");
        free(inst);
        bool ok_w = files_write_verified(destination, session->bytes, session->bytes_len, session->digest,
                                         rec, &generation, &err_no, &err_msg);
        free(rec);
        if (!ok_w) {
            goto write_failed;
        }
    }

    if (h->cur.current && strcmp(h->cur.current->path, destination) == 0) {
        free(h->cur.current->generation);
        h->cur.current->generation = rapier_strdup(generation ? generation : "");
        keep_binding(h);
    }

    {
        bool published = false;
        if (strcmp(session->purpose, "export") != 0) {
            char *auth = (session->authority[0] == '\0')
                       ? files_authority_for(destination)
                       : rapier_strdup(session->authority);
            published = (session->authority[0] != '\0' && auth && strcmp(session->authority, auth) == 0);
            bound_free(h->cur.current);
            h->cur.current = bound_new(destination, auth ? auth : "", generation ? generation : "");
            free(auth);
            free(h->cur.origin);
            h->cur.origin = path_parent_alloc(destination);
            h->cur.untitled = 0;
            keep_binding(h);
            label_window(h);
        }
        save_result_emit(h, session, "confirmed", true, "", destination,
                         generation ? generation : "", published, picked, "");
        notify_linked_windows(h, destination, generation ? generation : "");
    }

    free(generation);
    free(destination);
    transfer_free(session);
    {
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "accepted", true);
        json_object_set_bool(r, "picker", picked);
        return r;
    }

write_failed:
    {
        const char *code = "";
        if (session->exclusive) {
            if (err_no == EEXIST) {
                code = (strcmp(session->purpose, "saveAs") == 0) ? "external_file_changed" : "destination_exists";
            } else {
                code = "copy_not_created";
            }
        } else if (err_no == EACCES || err_no == EPERM) {
            code = (err_msg && strcmp(err_msg, READ_ONLY_FOLDER) == 0) ? "read_only_folder" : "read_only";
        } else if (err_no == ENOSPC || err_no == EDQUOT) {
            code = "disk_full";
        } else if (!picked && err_msg && strcmp(err_msg, "the file changed outside Rapier") == 0) {
            code = "external_file_changed";
        } else if (!picked && err_msg && strncmp(err_msg, "could not verify the source", 27) == 0) {
            code = "external_file_changed";
        }

        save_result_emit(h, session, "failed", false, err_msg ? err_msg : "save failed",
                         destination, "", false, picked, code);
        free(err_msg);
        free(generation);
        free(destination);
        transfer_free(session);
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "accepted", true);
        json_object_set_bool(r, "picker", picked);
        return r;
    }
}

static JsonValue *begin_transfer(Host *h, const JsonValue *args, char **err_out) {
    if (err_out) *err_out = NULL;
    if (current_holding(h).opening) {
        if (err_out) *err_out = rapier_strdup("a document is still opening");
        return NULL;
    }
    if (h->cur.transfer) {
        if (err_out) *err_out = rapier_strdup("another transfer is active");
        return NULL;
    }
    char *purpose = json_str_of_alloc(args, "purpose");
    uint64_t length = 0;
    const JsonValue *lv = json_get(args, "payloadLength");
    bool has_len = lv && lv->type != JSON_BOOL && json_as_u64(lv, &length) && length <= RAPIER_MAX_DOCUMENT;
    char *digest = json_str_of_alloc(args, "payloadDigest");
    if (digest) {
        for (size_t i = 0; digest[i]; i++) {
            digest[i] = (char)tolower((unsigned char)digest[i]);
        }
    }
    char *req_id = json_str_of_alloc(args, "requestId");
    bool valid_purpose = purpose && (strcmp(purpose, "saveAs") == 0 ||
                                     strcmp(purpose, "saveInPlace") == 0 ||
                                     strcmp(purpose, "export") == 0);
    if (!has_len || !valid_purpose || !digest || strlen(digest) != 64 || !req_id || req_id[0] == '\0') {
        free(purpose);
        free(digest);
        free(req_id);
        if (err_out) *err_out = rapier_strdup("unsupported transfer");
        return NULL;
    }

    char *arg_name = json_str_of_alloc(args, "name");
    char *bname = path_basename_alloc(arg_name ? arg_name : "");
    free(arg_name);
    if (!bname || bname[0] == '\0') {
        free(bname);
        bname = rapier_strdup("document.md");
    }

    char *frame = rapier_random_hex_alloc(16);
    const JsonValue *dg = json_get(args, "documentGeneration");
    const JsonValue *dr = json_get(args, "documentRevision");
    const JsonValue *fg = json_get(args, "fileGeneration");

    Transfer *t = (Transfer *)calloc(1, sizeof(Transfer));
    t->chosen = json_str_of_alloc(args, "chosenDestination");
    t->request_id = req_id;
    t->purpose = purpose;
    t->name = bname;
    t->authority = json_str_of_alloc(args, "documentAuthority");
    t->document_generation = dg ? json_clone(dg) : json_new_int(0);
    t->document_revision = dr ? json_clone(dr) : json_new_int(0);
    t->length = (size_t)length;
    t->digest = digest;
    t->exclusive = json_get_bool(args, "exclusiveNewDestination", false);
    t->original_folder = json_get_bool(args, "originalFolder", false);
    t->file_generation = fg ? json_clone(fg) : json_new_null();
    t->frame = rapier_strdup(frame ? frame : "");
    t->sequence = 0;
    t->bytes = NULL;
    t->bytes_len = 0;
    t->bytes_cap = 0;
    h->cur.transfer = t;

    JsonValue *res = json_new_object();
    json_object_set_uint(res, "chunkBytes", HOST_CHUNK);
    json_object_set_str(res, "generation", frame ? frame : "");
    free(frame);
    return res;
}

static JsonValue *finish_transfer(Host *h, const JsonValue *args, char **err_out) {
    if (err_out) *err_out = NULL;
    char *req_id = json_str_of_alloc(args, "requestId");
    if (!h->cur.transfer || !req_id || strcmp(h->cur.transfer->request_id, req_id) != 0) {
        free(req_id);
        if (err_out) *err_out = rapier_strdup("transfer request does not match");
        return NULL;
    }
    free(req_id);

    Transfer *session = h->cur.transfer;
    h->cur.transfer = NULL;

    if (strcmp(session->purpose, "saveInPlace") == 0) {
        return complete_transfer(h, session, false, false, NULL, false);
    }

    if (session->chosen && session->chosen[0] != '\0') {
        size_t found = SIZE_MAX;
        for (size_t i = 0; i < h->chosen_saves_len; i++) {
            if (strcmp(h->chosen_saves[i].token, session->chosen) == 0) {
                found = i;
                break;
            }
        }
        if (found != SIZE_MAX) {
            char *cpath = h->chosen_saves[found].path;
            bool cunchosen = h->chosen_saves[found].unchosen;
            free(h->chosen_saves[found].token);
            h->chosen_saves[found] = h->chosen_saves[h->chosen_saves_len - 1];
            h->chosen_saves_len--;
            JsonValue *res = complete_transfer(h, session, true, true, cpath, cunchosen);
            free(cpath);
            return res;
        }
        save_result_emit(h, session, "failed", false, "the chosen destination is no longer known",
                         "", "", false, false, "");
        transfer_free(session);
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "accepted", true);
        json_object_set_bool(r, "picker", true);
        return r;
    }

    char *folder = save_start_folder_alloc(h, session->original_folder);
    char *sname = host_free_copy_name(folder, session->name);
    start_pick(h, PICK_SAVE, NULL, false, NULL, false, session, true, sname, "Save as", false, folder);
    free(sname);
    free(folder);

    JsonValue *r = json_new_object();
    json_object_set_bool(r, "accepted", true);
    json_object_set_bool(r, "picker", true);
    return r;
}

static void name_chosen(Host *h, const char *ident, const char *wanted, bool original_folder,
                        bool ok, const char *val) {
    char *path = NULL;
    bool unchosen = false;
    if (ok) {
        if (!val || val[0] == '\0') {
            JsonValue *r = json_new_object();
            json_object_set_bool(r, "cancelled", true);
            host_ok(h, ident, r);
            return;
        }
        remember_folder(val, false);
        path = files_normalize(val);
        unchosen = false;
    } else {
        const char *reason = val ? val : PORTAL_CHOOSER_FAILED;
        if (strcmp(reason, PORTAL_NO_CHOOSER) != 0) {
            host_respond(h, ident, false, NULL, reason);
            return;
        }
        char *folder = unchosen_folder_alloc(h, original_folder);
        if (!folder || !rapier_mkdir_p(folder, 0777)) {
            free(folder);
            JsonValue *msg = json_new_object();
            json_object_set_str(msg, "type", "response");
            json_object_set_str(msg, "id", ident);
            json_object_set_bool(msg, "ok", false);
            json_object_set_str(msg, "error", reason);
            json_object_set_str(msg, "code", "no_file_chooser");
            host_post(h, "host", msg);
            return;
        }
        free(h->cur.saved_where);
        h->cur.saved_where = files_shown(folder);
        path = files_unused_name(folder, wanted ? wanted : "");
        free(folder);
        unchosen = true;
    }

    char *token = rapier_random_hex_alloc(16);
    char *name = shown_name_alloc(path ? path : "");
    if (h->chosen_saves_len == h->chosen_saves_cap) {
        size_t next = h->chosen_saves_cap ? h->chosen_saves_cap * 2 : 8;
        ChosenSave *arr = (ChosenSave *)realloc(h->chosen_saves, next * sizeof(ChosenSave));
        if (arr) {
            h->chosen_saves = arr;
            h->chosen_saves_cap = next;
        }
    }
    if (h->chosen_saves_len < h->chosen_saves_cap) {
        h->chosen_saves[h->chosen_saves_len].token = rapier_strdup(token ? token : "");
        h->chosen_saves[h->chosen_saves_len].path = path;
        h->chosen_saves[h->chosen_saves_len].unchosen = unchosen;
        h->chosen_saves_len++;
    } else {
        free(path);
    }

    JsonValue *r = json_new_object();
    json_object_set_str(r, "token", token ? token : "");
    json_object_set_str(r, "name", name ? name : "document.md");
    free(name);
    free(token);
    host_ok(h, ident, r);
}

static void folder_chosen(Host *h, const char *ident, bool ok, const char *val) {
    if (!ok) {
        JsonValue *r = json_new_object();
        json_object_set_str(r, "status", "unavailable");
        json_object_set_str(r, "provider", "linux");
        json_object_set_str(r, "reason", val ? val : PORTAL_CHOOSER_FAILED);
        host_ok(h, ident, r);
        return;
    }
    if (!val || val[0] == '\0') {
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "cancelled", true);
        host_ok(h, ident, r);
        return;
    }
    remember_folder(val, true);
    char *err_code = NULL;
    Broker *broker = broker_open(val, &err_code);
    if (!broker) {
        JsonValue *r = json_new_object();
        json_object_set_str(r, "status", "unavailable");
        json_object_set_str(r, "provider", "linux");
        json_object_set_str(r, "reason", err_code ? err_code : "unavailable");
        free(err_code);
        host_ok(h, ident, r);
        return;
    }
    JsonValue *empty_args = json_new_object();
    JsonValue *hello = broker_dispatch(broker, "hello", empty_args, &err_code);
    json_free(empty_args);
    if (!hello) {
        broker_close(broker);
        broker_free(broker);
        JsonValue *r = json_new_object();
        json_object_set_str(r, "status", "unavailable");
        json_object_set_str(r, "provider", "linux");
        json_object_set_str(r, "reason", err_code ? err_code : "unavailable");
        free(err_code);
        host_ok(h, ident, r);
        return;
    }
    free(err_code);

    host_close_folder(h);
    FolderState *fs = (FolderState *)calloc(1, sizeof(FolderState));
    fs->token = rapier_random_hex_alloc(24);
    fs->broker = broker;

    JsonValue *res = NULL;
    if (json_is_object(hello)) {
        res = hello;
    } else {
        json_free(hello);
        res = json_new_object();
    }
    json_object_set_str(res, "token", fs->token ? fs->token : "");
    h->cur.folder = fs;
    host_ok(h, ident, res);
}

static void file_chosen(Host *h, const char *ident, bool compare, bool ok, const char *val) {
    if (!ok) {
        JsonValue *msg = json_new_object();
        json_object_set_str(msg, "type", "response");
        json_object_set_str(msg, "id", ident);
        json_object_set_bool(msg, "ok", false);
        json_object_set_str(msg, "error", val ? val : PORTAL_CHOOSER_FAILED);
        json_object_set_str(msg, "code", "no_file_chooser");
        host_post(h, "host", msg);
        return;
    }
    if (!val || val[0] == '\0') {
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "cancelled", true);
        host_ok(h, ident, r);
        return;
    }
    remember_folder(val, false);
    if (compare) {
        char *err = NULL;
        if (!begin_intake(h, val, "compare", &err)) {
            host_respond(h, ident, false, NULL, err ? err : "native operation failed");
            free(err);
            return;
        }
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "started", true);
        host_ok(h, ident, r);
    } else {
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "cancelled", true);
        host_ok(h, ident, r);
        char *norm = files_normalize(val);
        open_path(h, norm ? norm : val);
        free(norm);
    }
}

static void on_picked(Host *h, uint64_t id, bool ok, const char *val) {
    size_t found = SIZE_MAX;
    for (size_t i = 0; i < h->picks_len; i++) {
        if (h->picks[i].id == id) {
            found = i;
            break;
        }
    }
    if (found == SIZE_MAX) return;
    PickEntry pe = h->picks[found];
    h->picks[found] = h->picks[h->picks_len - 1];
    h->picks_len--;

    if (!pe.session || !swap_to(h, pe.session)) {
        pick_entry_free_fields(&pe);
        return;
    }

    switch (pe.kind) {
        case PICK_OPEN:
            file_chosen(h, pe.ident ? pe.ident : "", pe.compare, ok, val);
            break;
        case PICK_FOLDER:
            folder_chosen(h, pe.ident ? pe.ident : "", ok, val);
            break;
        case PICK_SAVE: {
            Transfer *t = pe.transfer;
            pe.transfer = NULL;
            JsonValue *res = complete_transfer(h, t, true, ok, val, false);
            json_free(res);
            break;
        }
        case PICK_SAVE_NAME:
            name_chosen(h, pe.ident ? pe.ident : "", pe.name ? pe.name : "", pe.original_folder, ok, val);
            break;
    }
    pick_entry_free_fields(&pe);
}

typedef struct {
    AttachmentPending *pending;
    EventQueue *events;
    char *session;
    bool has_context;
    int64_t context;
    char *completion;
    char *ident;
    char *parent;
    CancelFlag *cancel_flag;
} AttachmentWorkerCtx;

static void *attachment_worker_thread(void *arg) {
    AttachmentWorkerCtx *ctx = (AttachmentWorkerCtx *)arg;
    char *seal_err = NULL;
    int fd = attachment_seal(ctx->pending, &seal_err);
    RapierEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = EVENT_ATTACHMENT_OPENED;
    ev.attachment.session = ctx->session;
    ev.attachment.has_context = ctx->has_context;
    ev.attachment.context = ctx->context;
    ev.attachment.id = ctx->ident;
    ev.attachment.completion = ctx->completion;

    if (fd >= 0) {
        free(seal_err);
        AttachmentOutcome outcome = portal_open_attachment(fd, ctx->parent, &ctx->cancel_flag->cancelled);
        close(fd);
        if (outcome.retain) {
            if (outcome.ok && outcome.opened) {
                attachment_retain(ctx->pending);
            } else {
                attachment_preserve(ctx->pending);
            }
        }
        ev.attachment.ok = outcome.ok;
        ev.attachment.opened = outcome.opened;
        ev.attachment.error = outcome.error;
    } else {
        ev.attachment.ok = false;
        ev.attachment.opened = false;
        ev.attachment.error = seal_err ? seal_err : rapier_strdup("failed to seal attachment");
    }

    attachment_free(ctx->pending);
    cancel_flag_release(ctx->cancel_flag);
    free(ctx->parent);
    event_queue_push(ctx->events, ev);
    event_queue_release(ctx->events);
    free(ctx);
    return NULL;
}

static bool on_request(Host *h, const char *ident, const char *op, const JsonValue *args, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!ident || ident[0] == '\0' || strlen(ident) > 160 || !op || op[0] == '\0') {
        return true;
    }
    char *authority = json_str_of_alloc(args, "documentAuthority");

    if (strcmp(op, "platform.state") == 0) {
        JsonValue *caps = json_new_object();
        for (size_t i = 0; i < 15; i++) {
            json_object_set_bool(caps, CAPABILITY_NAMES[i], true);
        }
        if (h->attachment_available) {
            json_object_set_bool(caps, "notesAttachmentOpen", true);
            json_object_set_bool(caps, "notesAttachmentBytes", true);
        }
        if (h->online) {
            json_object_set_bool(caps, "network", true);
        }

        JsonValue *inst = json_new_object();
        json_object_set_str(inst, "state", "standalone");
        json_object_set_bool(inst, "installed", true);

        JsonValue *state = json_new_object();
        json_object_set_str(state, "platformId", "linux");
        json_object_set(state, "capabilities", caps);
        json_object_set(state, "recents", recents_state_json());
        json_object_set_bool(state, "pendingIntake",
                             h->cur.intake != NULL || h->cur.candidate != NULL ||
                             str_vec_has_other_than(&h->cur.pending_paths, RAPIER_NEW_DOCUMENT));
        json_object_set_bool(state, "currentFileBound", h->cur.current != NULL);
        json_object_set(state, "installation", inst);
        json_object_set_bool(state, "recoveryAutoResume", true);
        if (h->cur.current) {
            json_object_set_str(state, "currentFileAuthority", h->cur.current->authority);
            json_object_set_str(state, "currentFileGeneration", h->cur.current->generation);
        }
        host_ok(h, ident, state);
        prime_intake(h);
        free(authority);
        return true;
    }

    if (strcmp(op, "page.ready") == 0) {
        h->cur.page_ready = true;
        h->cur.recovering = false;
        label_window(h);
        h->has_launch_deadline = false;
        if (h->cur.has_cascade_to && h->cur.has_window_id) {
            int64_t cleft = h->cur.cascade_left;
            int64_t ctop = h->cur.cascade_top;
            h->cur.has_cascade_to = false;
            JsonValue *bounds = json_new_object();
            json_object_set_int(bounds, "left", cleft);
            json_object_set_int(bounds, "top", ctop);
            JsonValue *p = json_new_object();
            json_object_set_int(p, "windowId", h->cur.window_id);
            json_object_set(p, "bounds", bounds);
            host_cdp(h, "Browser.setWindowBounds", p, false);
        }
        h->cur.has_cascade_to = false;
        host_ok(h, ident, json_new_object());

        size_t rcount = h->cur.receipts_len;
        JsonValue **clones = rcount ? (JsonValue **)calloc(rcount, sizeof(JsonValue *)) : NULL;
        for (size_t i = 0; i < rcount; i++) {
            clones[i] = json_clone(h->cur.receipts[i].message);
        }
        for (size_t i = 0; i < rcount; i++) {
            host_post(h, "host", clones[i]);
        }
        free(clones);

        pump_intake(h);
        free(authority);
        return true;
    }

    if (strcmp(op, "notes.pinShortcut") == 0 ||
        strcmp(op, "notes.opened") == 0 ||
        strcmp(op, "notes.gone") == 0) {
        free(authority);
        JsonValue *res = note_shortcuts_call(op, args, err_out);
        if (!res) return false;
        host_ok(h, ident, res);
        return true;
    }

    if (strcmp(op, "save.choose") == 0) {
        free(authority);
        if (current_holding(h).opening) {
            if (err_out) *err_out = rapier_strdup("a document is still opening");
            return false;
        }
        bool original_folder = json_get_bool(args, "originalFolder", false);
        char *folder = save_start_folder_alloc(h, original_folder);
        char *wanted = json_str_of_alloc(args, "name");
        char *suggested = host_free_copy_name(folder, wanted);
        start_pick(h, PICK_SAVE_NAME, ident, false, wanted, original_folder, NULL,
                   true, suggested, "Save as", false, folder);
        free(suggested);
        free(wanted);
        free(folder);
        return true;
    }

    if (strcmp(op, "folder.choose") == 0) {
        free(authority);
        char *start = start_folder_alloc(h);
        start_pick(h, PICK_FOLDER, ident, false, NULL, false, NULL,
                   false, "", "Open", true, start);
        free(start);
        return true;
    }

    if (strcmp(op, "folder.call") == 0 || strcmp(op, "folder.close") == 0) {
        free(authority);
        char *tok = json_str_of_alloc(args, "token");
        if (!h->cur.folder || !tok || tok[0] == '\0' || strcmp(h->cur.folder->token, tok) != 0) {
            free(tok);
            JsonValue *r = json_new_object();
            json_object_set_str(r, "error", "revoked");
            host_ok(h, ident, r);
            return true;
        }
        free(tok);
        if (strcmp(op, "folder.close") == 0) {
            host_close_folder(h);
            host_ok(h, ident, json_new_bool(true));
            return true;
        }
        size_t alen = 0;
        char *astr = json_stringify(args, &alen);
        free(astr);
        if (alen > FOLDER_MAX_REQUEST) {
            JsonValue *r = json_new_object();
            json_object_set_str(r, "error", "request_limit");
            host_ok(h, ident, r);
            return true;
        }
        const JsonValue *ca = json_get(args, "args");
        JsonValue *call_args = json_is_object(ca) ? json_clone(ca) : json_new_object();
        char *method = json_str_of_alloc(args, "method");
        char *err_code = NULL;
        JsonValue *val = broker_dispatch(h->cur.folder->broker, method ? method : "", call_args, &err_code);
        json_free(call_args);
        free(method);

        JsonValue *r = json_new_object();
        if (val) {
            json_object_set(r, "value", val);
            free(err_code);
        } else {
            json_object_set_str(r, "error", err_code ? err_code : "invalid_request");
            free(err_code);
        }
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "file.open") == 0) {
        free(authority);
        char *purpose = json_str_of_alloc(args, "purpose");
        bool compare = (purpose && strcmp(purpose, "compare") == 0);
        free(purpose);
        char *start = start_folder_alloc(h);
        start_pick(h, PICK_OPEN, ident, compare, NULL, false, NULL,
                   false, "", compare ? "Compare with" : "Open", false, start);
        free(start);
        return true;
    }

    if (strcmp(op, "file.readCurrent") == 0) {
        if (!h->cur.current || strcmp(h->cur.current->authority, authority) != 0) {
            free(authority);
            if (err_out) *err_out = rapier_strdup("the current document authority changed");
            return false;
        }
        free(authority);
        char *cpath = rapier_strdup(h->cur.current->path);
        bool ok_in = begin_intake(h, cpath, "read-current", err_out);
        free(cpath);
        if (!ok_in) return false;
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "started", true);
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "file.checkExternal") == 0) {
        if (!h->cur.current || strcmp(h->cur.current->authority, authority) != 0) {
            free(authority);
            if (err_out) *err_out = rapier_strdup("the document authority changed");
            return false;
        }
        free(authority);
        Bound *cur = bound_clone(h->cur.current);
        char *actual = files_generation_of(cur->path);
        if (actual && actual[0] != '\0' && strcmp(actual, cur->generation) != 0) {
            JsonValue *d = json_new_object();
            json_object_set_str(d, "path", cur->path);
            json_object_set_str(d, "documentAuthority", cur->authority);
            json_object_set_str(d, "fileGeneration", actual);
            host_event(h, "file.changed", d);
        }
        free(actual);
        bound_free(cur);
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "checked", true);
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "document.acceptOpened") == 0) {
        if (!h->cur.candidate) {
            free(authority);
            if (err_out) *err_out = rapier_strdup("opened document does not match native intake authority");
            return false;
        }
        char *raw_p = json_str_of_alloc(args, "path");
        char *path = normalize_against_cwd(raw_p ? raw_p : "");
        free(raw_p);

        uint64_t in_id = 0;
        const JsonValue *iv = json_get(args, "intakeId");
        bool has_id = iv && iv->type != JSON_BOOL && json_as_u64(iv, &in_id);
        char *native_auth = json_str_of_alloc(args, "nativeDocumentAuthority");
        char *fgen = json_str_of_alloc(args, "fileGeneration");

        bool match = has_id && in_id == h->cur.candidate->id &&
                     path && strcmp(path, h->cur.candidate->bound.path) == 0 &&
                     native_auth && strcmp(native_auth, h->cur.candidate->bound.authority) == 0 &&
                     authority && authority[0] != '\0' &&
                     fgen && strcmp(fgen, h->cur.candidate->bound.generation) == 0;
        free(fgen);
        free(native_auth);
        free(path);
        if (!match) {
            free(authority);
            if (err_out) *err_out = rapier_strdup("opened document does not match native intake authority");
            return false;
        }

        Candidate *cand = h->cur.candidate;
        h->cur.candidate = NULL;
        char *actual = files_generation_of(cand->bound.path);
        if (!actual) actual = rapier_strdup("");
        if (strcmp(actual, cand->bound.generation) != 0) {
            free(actual);
            candidate_free(cand);
            free(authority);
            pump_intake(h);
            if (err_out) *err_out = rapier_strdup("opened file changed or became unavailable before acceptance");
            return false;
        }
        free(actual);

        bound_free(h->cur.current);
        h->cur.current = bound_new(cand->bound.path, authority, cand->bound.generation);
        free(h->cur.origin);
        h->cur.origin = path_parent_alloc(cand->bound.path);
        candidate_free(cand);
        free(authority);

        keep_binding(h);
        label_window(h);
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "bound", true);
        host_ok(h, ident, r);
        pump_intake(h);
        return true;
    }

    if (strcmp(op, "document.detach") == 0) {
        if (authority[0] == '\0' || (h->cur.current && strcmp(h->cur.current->authority, authority) == 0)) {
            bound_free(h->cur.current);
            h->cur.current = NULL;
            keep_binding(h);
            label_window(h);
        }
        free(authority);
        host_ok(h, ident, json_new_object());
        return true;
    }

    if (strcmp(op, "intake.clear") == 0) {
        free(authority);
        const JsonValue *iv = json_get(args, "intakeId");
        uint64_t id = 0;
        bool has_id = iv && iv->type != JSON_BOOL && json_as_u64(iv, &id);
        if (!has_id || (h->cur.intake && h->cur.intake->id == id)) {
            intake_free(h->cur.intake);
            h->cur.intake = NULL;
        }
        if (!has_id || (h->cur.candidate && h->cur.candidate->id == id)) {
            candidate_free(h->cur.candidate);
            h->cur.candidate = NULL;
        }
        host_ok(h, ident, json_new_object());
        pump_intake(h);
        return true;
    }

    if (strcmp(op, "document.ackSaveResult") == 0) {
        free(authority);
        char *req_id = json_str_of_alloc(args, "requestId");
        char *digest = json_str_of_alloc(args, "payloadDigest");
        if (digest) {
            for (size_t i = 0; digest[i]; i++) digest[i] = (char)tolower((unsigned char)digest[i]);
        }
        size_t kept = 0;
        for (size_t i = 0; i < h->cur.receipts_len; i++) {
            if (req_id && digest &&
                strcmp(h->cur.receipts[i].request_id, req_id) == 0 &&
                strcmp(h->cur.receipts[i].digest, digest) == 0) {
                receipt_free_fields(&h->cur.receipts[i]);
            } else {
                h->cur.receipts[kept++] = h->cur.receipts[i];
            }
        }
        h->cur.receipts_len = kept;
        free(digest);
        free(req_id);
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "acknowledged", true);
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "notes.attachment.begin") == 0) {
        free(authority);
        if (!h->attachment_available) {
            if (err_out) *err_out = rapier_strdup("the attachment app chooser is unavailable");
            return false;
        }
        if (h->cur.attachment || h->cur.attachment_opening) {
            if (err_out) *err_out = rapier_strdup("another attachment is being opened");
            return false;
        }
        const JsonValue *lv = json_get(args, "payloadLength");
        uint64_t plen = 0;
        if (!lv || lv->type == JSON_BOOL || !json_as_u64(lv, &plen)) {
            if (err_out) *err_out = rapier_strdup("invalid attachment length");
            return false;
        }
        char *data = rapier_data_dir();
        char *aroot = rapier_path_join(data, "rapier/attachment-open");
        free(data);
        char *req_id = json_str_of_alloc(args, "requestId");
        char *gen = json_str_of_alloc(args, "generation");
        char *name = json_str_of_alloc(args, "name");
        char *digest = json_str_of_alloc(args, "payloadDigest");
        AttachmentPending *pending = attachment_begin(aroot, req_id, gen, name, plen, digest, err_out);
        free(digest);
        free(name);
        free(gen);
        free(req_id);
        free(aroot);
        if (!pending) return false;

        JsonValue *r = json_new_object();
        json_object_set_str(r, "generation", pending->generation);
        json_object_set_uint(r, "chunkBytes", ATTACHMENT_CHUNK);
        h->cur.attachment = pending;
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "notes.attachment.cancel") == 0) {
        free(authority);
        char *req_id = json_str_of_alloc(args, "requestId");
        char *gen = json_str_of_alloc(args, "generation");
        if (h->cur.attachment && req_id && gen &&
            strcmp(h->cur.attachment->id, req_id) == 0 &&
            strcmp(h->cur.attachment->generation, gen) == 0) {
            attachment_free(h->cur.attachment);
            h->cur.attachment = NULL;
        }
        if (h->cur.attachment_opening && req_id && gen &&
            strcmp(h->cur.attachment_opening->id, req_id) == 0 &&
            strcmp(h->cur.attachment_opening->generation, gen) == 0) {
            attachment_opening_free(h->cur.attachment_opening);
            h->cur.attachment_opening = NULL;
        }
        free(gen);
        free(req_id);
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "cancelled", true);
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "notes.attachment.open") == 0) {
        free(authority);
        char *req_id = json_str_of_alloc(args, "requestId");
        char *gen = json_str_of_alloc(args, "generation");
        bool match = h->cur.attachment && req_id && gen &&
                     strcmp(h->cur.attachment->id, req_id) == 0 &&
                     strcmp(h->cur.attachment->generation, gen) == 0;
        free(gen);
        free(req_id);
        if (!match) {
            if (err_out) *err_out = rapier_strdup("attachment transfer does not match");
            return false;
        }

        AttachmentPending *pending = h->cur.attachment;
        h->cur.attachment = NULL;

        CancelFlag *cf = cancel_flag_new();
        char *completion = rapier_random_hex_alloc(16);

        AttachmentOpening *ao = (AttachmentOpening *)calloc(1, sizeof(AttachmentOpening));
        ao->id = rapier_strdup(pending->id);
        ao->generation = rapier_strdup(pending->generation);
        ao->completion = rapier_strdup(completion ? completion : "");
        ao->cancel_flag = cf;
        attachment_opening_free(h->cur.attachment_opening);
        h->cur.attachment_opening = ao;

        AttachmentWorkerCtx *wctx = (AttachmentWorkerCtx *)malloc(sizeof(AttachmentWorkerCtx));
        wctx->pending = pending;
        wctx->events = event_queue_retain(h->events);
        wctx->session = rapier_strdup(h->cur.session ? h->cur.session : "");
        wctx->has_context = h->cur.has_context;
        wctx->context = h->cur.context;
        wctx->completion = completion ? completion : rapier_strdup("");
        wctx->ident = rapier_strdup(ident);
        wctx->parent = h->x11 ? portal_x11_parent((uint32_t)h->browser_pid) : rapier_strdup("");
        if (!wctx->parent) wctx->parent = rapier_strdup("");
        wctx->cancel_flag = cancel_flag_retain(cf);

        pthread_t th;
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        if (pthread_create(&th, &attr, attachment_worker_thread, wctx) != 0) {
            pthread_attr_destroy(&attr);
            event_queue_release(wctx->events);
            attachment_free(wctx->pending);
            cancel_flag_release(wctx->cancel_flag);
            free(wctx->session);
            free(wctx->completion);
            free(wctx->ident);
            free(wctx->parent);
            free(wctx);
            attachment_opening_free(h->cur.attachment_opening);
            h->cur.attachment_opening = NULL;
            if (err_out) *err_out = rapier_strdup("failed to start attachment thread");
            return false;
        }
        pthread_attr_destroy(&attr);
        return true;
    }

    if (strcmp(op, "transfer.begin") == 0) {
        free(authority);
        JsonValue *res = begin_transfer(h, args, err_out);
        if (!res) return false;
        host_ok(h, ident, res);
        return true;
    }

    if (strcmp(op, "transfer.end") == 0) {
        free(authority);
        JsonValue *res = finish_transfer(h, args, err_out);
        if (!res) return false;
        host_ok(h, ident, res);
        return true;
    }

    if (strcmp(op, "transfer.cancel") == 0) {
        free(authority);
        char *req_id = json_str_of_alloc(args, "requestId");
        bool cancelled = h->cur.transfer && req_id && strcmp(h->cur.transfer->request_id, req_id) == 0;
        free(req_id);
        if (cancelled) {
            Transfer *session = h->cur.transfer;
            h->cur.transfer = NULL;
            save_result_emit(h, session, "failed", false, "the page canceled the unfinished transfer",
                             "", "", false, false, "");
            transfer_free(session);
        }
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "cancelled", cancelled);
        json_object_set_bool(r, "inFlight", false);
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "resources.status") == 0 || strcmp(op, "resources.ensure") == 0) {
        free(authority);
        char *resource = json_str_of_alloc(args, "id");
        bool held = (resource && strcmp(resource, "rapier-pdf") == 0);
        if (!held && resource) {
            char *pp = plugin_path_alloc(h, resource);
            held = (pp && rapier_is_file(pp));
            free(pp);
        }
        if (strcmp(op, "resources.ensure") == 0 && !held) {
            if (err_out) {
                *err_out = rapier_fmt("this plug-in is not in the installed package: %s",
                                      resource ? resource : "");
            }
            free(resource);
            return false;
        }
        free(resource);
        JsonValue *r = json_new_object();
        json_object_set_str(r, "status", held ? "ready" : "error");
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "external.open") == 0) {
        free(authority);
        char *url = json_str_of_alloc(args, "url");
        bool ok_ext = open_external(h, url ? url : "");
        free(url);
        if (!ok_ext) {
            if (err_out) *err_out = rapier_strdup("external URL is not allowed");
            return false;
        }
        host_ok(h, ident, json_new_object());
        return true;
    }

    if (strcmp(op, "document.dirty") == 0) {
        free(authority);
        const char *sess = h->cur.session ? h->cur.session : "";
        if (!h->terminating && h->quit.has_pending && !quit_checkpoints_contains_session(&h->quit, sess)) {
            quit_checkpoints_cancel(&h->quit);
        }
        bool dirty = json_get_bool(args, "dirty", false);
        if (dirty != h->cur.dirty) {
            h->cur.dirty = dirty;
            keep_binding(h);
        }
        host_ok(h, ident, json_new_object());
        return true;
    }

    if (strcmp(op, "app.quit") == 0) {
        free(authority);
        host_ok(h, ident, json_new_object());
        (void)quit_all(h, false);
        return true;
    }

    if (strcmp(op, "window.view") == 0) {
        free(authority);
        h->cur.view_open = json_get_bool(args, "open", false);
        host_ok(h, ident, json_new_object());
        return true;
    }

    if (strcmp(op, "window.closing") == 0) {
        free(authority);
        host_ok(h, ident, json_new_object());
        begin_closing_checkpoint(h);
        return true;
    }

    if (strcmp(op, "window.checkpointCompleted") == 0) {
        free(authority);
        uint64_t cp = json_get_u64(args, "checkpoint", 0);
        bool kept = json_get_bool(args, "kept", false);
        const char *sess = h->cur.session ? h->cur.session : "";
        if (h->cur.has_closing_checkpoint && h->cur.closing_checkpoint == cp) {
            h->cur.has_closing_checkpoint = false;
            if (h->cur.has_context) {
                JsonValue *p = json_new_object();
                json_object_set_str(p, "expression", "globalThis.__rapierLinuxAllowClose && __rapierLinuxAllowClose()");
                json_object_set_int(p, "contextId", h->cur.context);
                host_cdp(h, "Runtime.evaluate", p, true);
            }
            host_cdp(h, "Page.close", json_new_object(), true);
        } else if (quit_checkpoints_complete(&h->quit, cp, sess, h->cur.has_context, h->cur.context,
                                             kept || h->terminating)) {
            RapierEvent ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = EVENT_QUIT;
            ev.quit_sequence = cp;
            event_queue_push(h->events, ev);
        }
        host_ok(h, ident, json_new_object());
        return true;
    }

    if (strcmp(op, "window.new") == 0) {
        free(authority);
        quit_checkpoints_cancel(&h->quit);
        if (host_goes_to(current_holding(h), HOST_ROUTE_NEW_DOCUMENT) == HOST_PLACE_OWN_WINDOW) {
            str_vec_push_take(&h->waiting_paths, rapier_strdup(RAPIER_NEW_DOCUMENT));
            spawn_window(h);
        } else {
            if (!begin_text(h, NULL, 0, NULL, err_out)) return false;
        }
        JsonValue *r = json_new_object();
        json_object_set_bool(r, "opened", true);
        host_ok(h, ident, r);
        return true;
    }

    if (strcmp(op, "recent.note") == 0) {
        char *path = json_str_of_alloc(args, "path");
        bool bound = h->cur.current && path &&
                     strcmp(h->cur.current->authority, authority) == 0 &&
                     strcmp(h->cur.current->path, path) == 0;
        free(authority);
        if (!bound) {
            free(path);
            host_respond(h, ident, false, NULL, "only the bound document can enter the recent files list");
            return true;
        }
        char *nerr = NULL;
        if (!note_recent_path(path, &nerr)) {
            free(path);
            host_respond(h, ident, false, NULL, nerr ? nerr : "failed to update recents");
            free(nerr);
            return true;
        }
        free(path);
        host_ok(h, ident, json_new_object());
        return true;
    }

    if (strcmp(op, "recent.open") == 0) {
        free(authority);
        char *path = json_str_of_alloc(args, "path");
        size_t rlen = 0;
        char **rlist = read_recents_list(&rlen);
        bool found = false;
        for (size_t i = 0; i < rlen; i++) {
            if (path && strcmp(rlist[i], path) == 0) {
                found = true;
                break;
            }
        }
        free_str_array(rlist, rlen);
        if (found) {
            open_path(h, path);
            host_ok(h, ident, json_new_object());
        } else {
            host_respond(h, ident, false, NULL, "the path is not a recorded recent file");
        }
        free(path);
        return true;
    }

    free(authority);
    if (strcmp(op, "document.title") == 0 || strcmp(op, "window.theme") == 0) {
        host_ok(h, ident, json_new_object());
        return true;
    }

    host_respond(h, ident, false, NULL, "unsupported operation");
    return true;
}

static void frame_answer(Host *h, const JsonValue *frame, bool ok, JsonValue *result,
                         const char *error, const char *refused) {
    const JsonValue *op = json_get(frame, "op");
    const JsonValue *rid = json_get(frame, "requestId");
    const JsonValue *gen = json_get(frame, "generation");

    JsonValue *reply = json_new_object();
    json_object_set_bool(reply, "ok", ok);
    if (ok) {
        json_object_set(reply, "result", result ? result : json_new_null());
    } else {
        json_free(result);
        json_object_set_str(reply, "error", error ? error : "");
    }
    if (refused && refused[0]) {
        json_object_set_str(reply, "refused", refused);
    }

    JsonValue *msg = json_new_object();
    json_object_set_int(msg, "v", 1);
    json_object_set(msg, "op", op ? json_clone(op) : json_new_null());
    json_object_set(msg, "requestId", rid ? json_clone(rid) : json_new_null());
    json_object_set(msg, "generation", gen ? json_clone(gen) : json_new_null());
    json_object_set(msg, "meta", reply);
    host_post(h, "host", msg);
}

static void on_frame(Host *h, const JsonValue *frame) {
    const JsonValue *vv = json_get(frame, "v");
    int64_t vnum = 0;
    if (!vv || vv->type == JSON_BOOL || !json_as_i64(vv, &vnum) || vnum != 1) {
        frame_answer(h, frame, false, NULL, "The native frame was refused: version", "version");
        return;
    }

    const char *op = json_get_str(frame, "op");
    const JsonValue *meta = json_get(frame, "meta");

    if (op && strcmp(op, "notes.attachment.chunk") == 0) {
        const char *fgen = json_get_str(frame, "generation");
        char *mreq = json_str_of_alloc(meta, "requestId");
        bool match = h->cur.attachment && fgen && mreq &&
                     strcmp(fgen, h->cur.attachment->generation) == 0 &&
                     strcmp(mreq, h->cur.attachment->id) == 0;
        if (!match) {
            free(mreq);
            frame_answer(h, frame, false, NULL, "attachment generation changed", "generation");
            return;
        }
        char *encoded = json_str_of_alloc(frame, "bytes");
        size_t enc_len = encoded ? strlen(encoded) : 0;
        size_t max_enc = ((ATTACHMENT_CHUNK + 2U) / 3U) * 4U;
        if (enc_len > max_enc) {
            free(encoded);
            free(mreq);
            attachment_free(h->cur.attachment);
            h->cur.attachment = NULL;
            frame_answer(h, frame, false, NULL, "attachment chunk is too large", "malformed");
            return;
        }
        uint8_t *data = NULL;
        size_t data_len = 0;
        if (!base64_decode_strict(encoded ? encoded : "", enc_len, &data, &data_len)) {
            free(encoded);
            free(mreq);
            attachment_free(h->cur.attachment);
            h->cur.attachment = NULL;
            frame_answer(h, frame, false, NULL, "invalid attachment bytes", "malformed");
            return;
        }
        free(encoded);

        const JsonValue *sv = json_get(meta, "sequence");
        uint64_t seq = 0;
        if (!sv || sv->type == JSON_BOOL || !json_as_u64(sv, &seq)) {
            free(data);
            free(mreq);
            attachment_free(h->cur.attachment);
            h->cur.attachment = NULL;
            frame_answer(h, frame, false, NULL, "invalid attachment sequence", "malformed");
            return;
        }

        uint64_t received = 0;
        char *aerr = NULL;
        bool ok_app = attachment_append(h->cur.attachment, mreq, seq, data, data_len, &received, &aerr);
        free(data);
        free(mreq);
        if (!ok_app) {
            attachment_free(h->cur.attachment);
            h->cur.attachment = NULL;
            frame_answer(h, frame, false, NULL, aerr ? aerr : "invalid attachment chunk", "malformed");
            free(aerr);
            return;
        }
        JsonValue *res = json_new_object();
        json_object_set(res, "sequence", json_clone(sv));
        json_object_set_uint(res, "received", received);
        frame_answer(h, frame, true, res, "", "");
        return;
    }

    if (!op || strcmp(op, "transfer.chunk") != 0) {
        frame_answer(h, frame, false, NULL, "unsupported operation", "");
        return;
    }

    const char *fgen = json_get_str(frame, "generation");
    if (!h->cur.transfer || !fgen || strcmp(h->cur.transfer->frame, fgen) != 0) {
        frame_answer(h, frame, false, NULL, "The native frame was refused: generation", "generation");
        return;
    }

    char *encoded = json_str_of_alloc(frame, "bytes");
    uint8_t *data = NULL;
    size_t data_len = 0;
    if (!base64_decode_strict(encoded ? encoded : "", encoded ? strlen(encoded) : 0, &data, &data_len)) {
        data = NULL;
        data_len = 0;
    }
    free(encoded);

    Transfer *session = h->cur.transfer;
    const char *mreq = json_get_str(meta, "requestId");
    const JsonValue *sv = json_get(meta, "sequence");
    uint64_t seq = 0;
    bool seq_ok = sv && sv->type != JSON_BOOL && json_as_u64(sv, &seq) && seq == session->sequence;
    if (!mreq || strcmp(mreq, session->request_id) != 0 || !seq_ok ||
        data_len == 0 || data_len > HOST_CHUNK || session->bytes_len + data_len > session->length) {
        free(data);
        frame_answer(h, frame, false, NULL, "invalid transfer chunk", "malformed");
        return;
    }

    if (session->bytes_len + data_len > session->bytes_cap) {
        size_t next = session->bytes_cap ? session->bytes_cap * 2 : (data_len > 65536 ? data_len : 65536);
        while (next < session->bytes_len + data_len) next *= 2;
        if (next > session->length && session->length >= session->bytes_len + data_len) {
            next = session->length;
        }
        uint8_t *nb = (uint8_t *)realloc(session->bytes, next);
        if (!nb) {
            free(data);
            frame_answer(h, frame, false, NULL, "out of memory", "malformed");
            return;
        }
        session->bytes = nb;
        session->bytes_cap = next;
    }
    memcpy(session->bytes + session->bytes_len, data, data_len);
    free(data);
    session->bytes_len += data_len;
    session->sequence++;

    JsonValue *res = json_new_object();
    json_object_set(res, "sequence", json_clone(sv));
    json_object_set_uint(res, "received", session->bytes_len);
    frame_answer(h, frame, true, res, "", "");
}

static void on_intake(Host *h, const JsonValue *message) {
    if (!json_is_object(message)) return;
    const char *mtype = json_get_str(message, "type");
    if (mtype && strcmp(mtype, "ready") == 0) {
        h->cur.intake_ready = true;
        if (h->cur.intake && h->cur.intake->restart) {
            h->cur.intake->restart = false;
            host_post(h, "intake", json_clone(h->cur.intake->begin));
            send_chunk(h);
            return;
        }
        prime_intake(h);
        return;
    }

    Intake *st = h->cur.intake;
    if (!st) return;
    const JsonValue *vv = json_get(message, "v");
    int64_t vnum = 0;
    const char *op = json_get_str(message, "op");
    if (!vv || vv->type == JSON_BOOL || !json_as_i64(vv, &vnum) || vnum != 1 ||
        !op || strcmp(op, "intake.chunk") != 0) {
        return;
    }

    char *rid = json_str_of_alloc(message, "requestId");
    char *expected_rid = rapier_fmt("%llu", (unsigned long long)st->id);
    const char *gen = json_get_str(message, "generation");
    bool match = rid && expected_rid && strcmp(rid, expected_rid) == 0 &&
                 gen && st->frame && strcmp(gen, st->frame) == 0;
    free(expected_rid);
    free(rid);
    if (!match) return;

    const JsonValue *meta = json_get(message, "meta");
    if (!json_get_bool(meta, "ok", false)) {
        intake_free(h->cur.intake);
        h->cur.intake = NULL;
        candidate_free(h->cur.candidate);
        h->cur.candidate = NULL;
        pump_intake(h);
        return;
    }

    const JsonValue *res = json_get(meta, "result");
    const JsonValue *sv = json_get(res, "sequence");
    uint64_t seq = 0;
    if (sv && sv->type != JSON_BOOL && json_as_u64(sv, &seq) && seq == st->sequence) {
        st->sequence++;
        send_chunk(h);
    }
}

static void on_page(Host *h, const char *raw, size_t raw_len) {
    JsonValue *outer = json_parse(raw, raw_len, NULL);
    if (!json_is_object(outer)) {
        json_free(outer);
        return;
    }
    char *channel = json_str_of_alloc(outer, "channel");
    char *payload_s = json_str_of_alloc(outer, "payload");
    json_free(outer);

    JsonValue *inner = payload_s ? json_parse(payload_s, strlen(payload_s), NULL) : NULL;
    free(payload_s);
    if (!inner) {
        free(channel);
        return;
    }

    if (channel && strcmp(channel, "intake") == 0) {
        on_intake(h, inner);
    } else if (channel && strcmp(channel, "window") == 0) {
        fit_window(h, inner);
    } else if (channel && strcmp(channel, "host") == 0 && json_is_object(inner)) {
        if (json_get(inner, "v") != NULL || json_get(inner, "op") != NULL) {
            on_frame(h, inner);
        } else {
            char *ident = json_str_of_alloc(inner, "id");
            char *op = json_str_of_alloc(inner, "operation");
            const JsonValue *av = json_get(inner, "arguments");
            JsonValue *args = json_is_object(av) ? json_clone(av) : json_new_object();
            char *rerr = NULL;
            if (!on_request(h, ident ? ident : "", op ? op : "", args, &rerr)) {
                host_respond(h, ident ? ident : "", false, NULL,
                             (rerr && rerr[0]) ? rerr : "native operation failed");
            }
            free(rerr);
            json_free(args);
            free(op);
            free(ident);
        }
    }

    json_free(inner);
    free(channel);
}

static void on_cdp(Host *h, const JsonValue *message) {
    if (!json_is_object(message)) return;
    const JsonValue *sid_v = json_get(message, "sessionId");
    if (json_is_string(sid_v)) {
        const char *sid = json_as_str(sid_v, NULL);
        if (!swap_to(h, sid)) return;
    }

    const JsonValue *id_v = json_get(message, "id");
    uint64_t id_num = 0;
    if (id_v && id_v->type != JSON_BOOL && json_as_u64(id_v, &id_num)) {
        size_t found = SIZE_MAX;
        for (size_t i = 0; i < h->cur.theme_adds_len; i++) {
            if (h->cur.theme_adds[i] == id_num) {
                found = i;
                break;
            }
        }
        if (found != SIZE_MAX) {
            const JsonValue *res = json_get(message, "result");
            const char *identifier = json_get_str(res, "identifier");
            if (found == h->cur.theme_adds_len - 1) {
                free(h->cur.theme_script);
                h->cur.theme_script = identifier ? rapier_strdup(identifier) : NULL;
            } else if (identifier) {
                JsonValue *rm = json_new_object();
                json_object_set_str(rm, "identifier", identifier);
                host_cdp(h, "Page.removeScriptToEvaluateOnNewDocument", rm, true);
            }
            if (found + 1 < h->cur.theme_adds_len) {
                memmove(&h->cur.theme_adds[found], &h->cur.theme_adds[found + 1],
                        (h->cur.theme_adds_len - found - 1) * sizeof(uint64_t));
            }
            h->cur.theme_adds_len--;
        }
        return;
    }

    const char *method = json_get_str(message, "method");
    if (!method) return;
    const JsonValue *params = json_get(message, "params");

    if (strcmp(method, "Fetch.requestPaused") == 0) {
        serve_request(h, params);
        return;
    }

    if (strcmp(method, "Inspector.targetCrashed") == 0 && !h->cur.recovering) {
        quit_checkpoints_cancel(&h->quit);
        h->cur.recovering = true;
        h->cur.page_ready = false;
        h->cur.intake_ready = false;
        h->cur.has_context = false;
        close_attachments(h);
        host_close_folder(h);
        transfer_free(h->cur.transfer);
        h->cur.transfer = NULL;

        if (!h->cur.candidate && h->cur.intake && h->cur.current) {
            Intake *in = h->cur.intake;
            Bound *b = h->cur.current;
            const char *b_purp = json_get_str(in->begin, "purpose");
            const char *b_path = json_get_str(in->begin, "path");
            const char *b_auth = json_get_str(in->begin, "documentAuthority");
            const char *b_gen = json_get_str(in->begin, "fileGeneration");
            char *expected_auth = files_authority_for(b->path);
            if (in->sent_end &&
                (!b_purp || strcmp(b_purp, "compare") != 0) &&
                b_path && strcmp(b_path, b->path) == 0 &&
                b_auth && expected_auth && strcmp(b_auth, expected_auth) == 0 &&
                b_gen && strcmp(b_gen, b->generation) == 0) {
                h->cur.candidate = candidate_new(in->id, b->path, b_auth, b->generation);
            }
            free(expected_auth);
        }

        if (h->cur.intake) {
            Intake *in = h->cur.intake;
            in->restart = true;
            in->sent_end = false;
            in->offset = 0;
            in->sequence = 0;
            free(in->frame);
            in->frame = rapier_random_hex_alloc(16);
            h->delivery++;
            in->delivery = h->delivery;
            json_object_set_str(in->begin, "generation", in->frame ? in->frame : "");
            json_object_set_uint(in->begin, "deliveryGeneration", in->delivery);
        }
        host_cdp(h, "Page.reload", json_new_object(), true);
        return;
    }

    if (strcmp(method, "Page.navigatedWithinDocument") == 0 ||
        strcmp(method, "Page.frameNavigated") == 0) {
        const JsonValue *frame = (strcmp(method, "Page.frameNavigated") == 0)
                               ? json_get(params, "frame")
                               : params;
        const char *u = json_get_str(frame, "url");
        const char *uf = json_get_str(frame, "urlFragment");
        char *url = rapier_fmt("%s%s", u ? u : "", uf ? uf : "");
        const char *fid = json_get_str(frame, "id");
        if (!fid) fid = json_get_str(frame, "frameId");

        char *pv = rapier_fmt("%s#v/", RAPIER_PAGE);
        char *pn = rapier_fmt("%s#n/", RAPIER_PAGE);
        bool matches_frag = url && ((pv && strncmp(url, pv, strlen(pv)) == 0) ||
                                    (pn && strncmp(url, pn, strlen(pn)) == 0));
        free(pn);
        free(pv);
        free(url);

        if (fid && h->cur.target && strcmp(fid, h->cur.target) == 0 && matches_frag) {
            for (size_t i = 0; i < h->view_jumps.len; i++) {
                if (strcmp(h->view_jumps.items[i], h->cur.target) == 0) {
                    free(h->view_jumps.items[i]);
                    h->view_jumps.items[i] = h->view_jumps.items[h->view_jumps.len - 1];
                    h->view_jumps.len--;
                    if (strcmp(method, "Page.navigatedWithinDocument") == 0) {
                        host_cdp(h, "Page.reload", json_new_object(), true);
                    }
                    break;
                }
            }
        }
        return;
    }

    if (strcmp(method, "Runtime.executionContextCreated") == 0) {
        const JsonValue *ctx = json_get(params, "context");
        const JsonValue *aux = json_get(ctx, "auxData");
        const char *fid = json_get_str(aux, "frameId");
        const char *orig = json_get_str(ctx, "origin");
        if (json_get_bool(aux, "isDefault", false) &&
            fid && h->cur.target && strcmp(fid, h->cur.target) == 0 &&
            orig && strcmp(orig, RAPIER_ORIGIN) == 0) {
            int64_t cid = 0;
            bool has_cid = json_as_i64(json_get(ctx, "id"), &cid);
            if (!h->cur.has_context || !has_cid || h->cur.context != cid) {
                close_attachments(h);
            }
            quit_checkpoints_cancel(&h->quit);
            h->cur.has_context = has_cid;
            h->cur.context = cid;
            h->cur.page_ready = false;
            h->cur.intake_ready = false;
        }
        return;
    }

    if (strcmp(method, "Runtime.executionContextsCleared") == 0) {
        quit_checkpoints_cancel(&h->quit);
        h->cur.has_context = false;
        close_attachments(h);
        host_close_folder(h);
        return;
    }

    if (strcmp(method, "Runtime.bindingCalled") == 0) {
        const char *bname = json_get_str(params, "name");
        int64_t ecid = 0;
        bool has_ecid = json_as_i64(json_get(params, "executionContextId"), &ecid);
        size_t plen = 0;
        const char *payload = json_as_str(json_get(params, "payload"), &plen);
        if (bname && strcmp(bname, "__rapierLinux") == 0 &&
            h->cur.has_context && has_ecid && ecid == h->cur.context &&
            payload && plen <= HOST_MAX_MESSAGE) {
            on_page(h, payload, plen);
        }
        return;
    }

    if (strcmp(method, "Page.javascriptDialogOpening") == 0) {
        const char *dtype = json_get_str(params, "type");
        JsonValue *p = json_new_object();
        if (dtype && strcmp(dtype, "beforeunload") == 0) {
            json_object_set_bool(p, "accept", false);
            host_cdp(h, "Page.handleJavaScriptDialog", p, true);
            begin_closing_checkpoint(h);
        } else {
            json_object_set_bool(p, "accept", true);
            host_cdp(h, "Page.handleJavaScriptDialog", p, true);
        }
        return;
    }

    if (strcmp(method, "Target.detachedFromTarget") == 0) {
        char *sid = json_str_of_alloc(params, "sessionId");
        forget_window(h, sid ? sid : "");
        free(sid);
        return;
    }

    if (strcmp(method, "Target.targetCreated") == 0) {
        const JsonValue *info = json_get(params, "targetInfo");
        const char *ttype = json_get_str(info, "type");
        char *opener = json_str_of_alloc(info, "openerId");
        char *target = json_str_of_alloc(info, "targetId");

        bool ours = false;
        if (opener && opener[0] != '\0') {
            if (h->cur.target && strcmp(opener, h->cur.target) == 0) ours = true;
            for (size_t i = 0; !ours && i < h->others_len; i++) {
                if (h->others[i].target && strcmp(opener, h->others[i].target) == 0) ours = true;
            }
        }

        bool known = false;
        if (target) {
            if (h->cur.target && strcmp(target, h->cur.target) == 0) known = true;
            for (size_t i = 0; !known && i < h->others_len; i++) {
                if (h->others[i].target && strcmp(target, h->others[i].target) == 0) known = true;
            }
            if (!known && str_vec_contains(&h->new_windows, target)) known = true;
        }

        char *tcreated_url = json_str_of_alloc(info, "url");
        bool chrome_page = tcreated_url && strncmp(tcreated_url, "chrome://", 9) == 0;
        free(tcreated_url);
        if (ttype && strcmp(ttype, "page") == 0 && (!opener || opener[0] == '\0') && !known && !chrome_page) {
            if (h->new_windows.len < h->waiting_paths.len) {
                str_vec_push_take(&h->new_windows, target);
                target = NULL;
            } else if (target) {
                JsonValue *cp = json_new_object();
                json_object_set_str(cp, "targetId", target);
                host_cdp(h, "Target.closeTarget", cp, false);
            }
        } else if (ttype && strcmp(ttype, "page") == 0 && opener && opener[0] != '\0' && ours) {
            JsonValue *cp = json_new_object();
            json_object_set_str(cp, "targetId", target ? target : "");
            host_cdp(h, "Target.closeTarget", cp, false);
            char *url = json_str_of_alloc(info, "url");
            (void)open_external(h, url ? url : "");
            free(url);
        }
        free(target);
        free(opener);
        return;
    }
}

bool host_run(Host *h, EventQueue *events, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!h || !events) return false;

    bool start_exited = false;
    char *start_err = NULL;
    if (!host_start(h, events, &start_exited, &start_err)) {
        if (start_exited) {
            free(start_err);
            return true;
        }
        if (h->browser_pid > 0 && !h->browser_exited) {
            kill(h->browser_pid, SIGKILL);
            (void)waitpid(h->browser_pid, NULL, 0);
            h->browser_exited = true;
        }
        if (err_out) {
            *err_out = rapier_fmt("the browser did not open Rapier's window (%s).",
                                  start_err ? start_err : "unknown error");
        }
        free(start_err);
        return false;
    }

    for (size_t i = 0; i < h->waiting_paths.len; i++) {
        spawn_window(h);
    }

    for (;;) {
        reap_aux_pids(h);
        RapierEvent ev;
        memset(&ev, 0, sizeof(ev));
        if (!deferred_pop_front(h, &ev)) {
            bool got = false;
            char *lerr = NULL;
            if (!next_event(h, events, &ev, &got, &lerr)) {
                if (h->browser_pid > 0 && !h->browser_exited) {
                    kill(h->browser_pid, SIGKILL);
                    (void)waitpid(h->browser_pid, NULL, 0);
                    h->browser_exited = true;
                }
                if (err_out) *err_out = rapier_fmt("%s.", lerr ? lerr : "launch failed");
                free(lerr);
                return false;
            }
            if (!got) return true;
        }

        switch (ev.kind) {
            case EVENT_EXIT:
                rapier_event_free_fields(&ev);
                if (h->terminating) {
                    close_browser(h);
                } else {
                    int64_t wait_until = now_monotonic_ms() + 4000LL;
                    while (h->browser_pid > 0 && !h->browser_exited && now_monotonic_ms() < wait_until) {
                        int st = 0;
                        pid_t r = waitpid(h->browser_pid, &st, WNOHANG);
                        if (r == h->browser_pid || (r < 0 && errno == ECHILD)) {
                            h->browser_exited = true;
                            break;
                        }
                        sleep_ms(40);
                    }
                }
                return true;

            case EVENT_TERMINATE:
                rapier_event_free_fields(&ev);
                if (!h->terminating) {
                    h->terminating = true;
                    h->has_terminate_deadline = true;
                    h->terminate_deadline_ms = now_monotonic_ms() + 3000LL;
                    quit_checkpoints_cancel(&h->quit);
                    if (quit_all(h, true)) {
                        close_browser(h);
                        return true;
                    }
                }
                break;

            case EVENT_SPAWN_FALLBACK:
                rapier_event_free_fields(&ev);
                if (h->new_windows.len < h->waiting_paths.len) {
                    JsonValue *p = json_new_object();
                    json_object_set_str(p, "url", RAPIER_PAGE);
                    json_object_set_bool(p, "newWindow", true);
                    host_cdp(h, "Target.createTarget", p, false);
                }
                break;

            case EVENT_QUIT: {
                uint64_t cp = ev.quit_sequence;
                rapier_event_free_fields(&ev);
                if (!quit_checkpoints_ready(&h->quit, cp)) continue;
                close_browser(h);
                return true;
            }

            case EVENT_CDP:
                on_cdp(h, ev.cdp);
                rapier_event_free_fields(&ev);
                break;

            case EVENT_THEME:
                rapier_event_free_fields(&ev);
                apply_theme(h);
                break;

            case EVENT_DESKTOP: {
                DesktopSetting ds = ev.desktop;
                rapier_event_free_fields(&ev);
                apply_desktop(h, ds);
                break;
            }

            case EVENT_OPEN: {
                const char *op_path = ev.open_path ? ev.open_path : "";
                if (strcmp(op_path, RAPIER_THEME_CHANGED) == 0) {
                    apply_theme(h);
                } else if (strcmp(op_path, RAPIER_FOCUS) == 0) {
                    JsonValue *p = json_new_object();
                    json_object_set_str(p, "targetId", h->cur.target ? h->cur.target : "");
                    host_cdp(h, "Target.activateTarget", p, false);
                } else {
                    if (!h->terminating) {
                        quit_checkpoints_cancel(&h->quit);
                        open_path(h, op_path);
                    }
                }
                rapier_event_free_fields(&ev);
                break;
            }

            case EVENT_PICKED: {
                on_picked(h, ev.picked.id, ev.picked.ok, ev.picked.value);
                rapier_event_free_fields(&ev);
                break;
            }

            case EVENT_ATTACHMENT_AVAILABILITY: {
                bool avail = ev.attachment_available && HOST_ATTACHMENT_OPEN_QUALIFIED;
                rapier_event_free_fields(&ev);
                h->attachment_available = avail;
                StrVec sessions = {NULL, 0, 0};
                if (h->cur.session) str_vec_push_take(&sessions, rapier_strdup(h->cur.session));
                for (size_t i = 0; i < h->others_len; i++) {
                    if (h->others[i].session) {
                        str_vec_push_take(&sessions, rapier_strdup(h->others[i].session));
                    }
                }
                for (size_t i = 0; i < sessions.len; i++) {
                    if (swap_to(h, sessions.items[i]) && h->cur.has_context) {
                        JsonValue *d = json_new_object();
                        json_object_set_bool(d, "notesAttachmentOpen", avail);
                        json_object_set_bool(d, "notesAttachmentBytes", avail);
                        host_event(h, "capabilities.changed", d);
                    }
                }
                str_vec_free(&sessions);
                break;
            }

            case EVENT_ATTACHMENT_OPENED: {
                const char *sess = ev.attachment.session ? ev.attachment.session : "";
                bool match = swap_to(h, sess) &&
                             h->cur.has_context == ev.attachment.has_context &&
                             (!h->cur.has_context || h->cur.context == ev.attachment.context) &&
                             h->cur.attachment_opening &&
                             ev.attachment.completion &&
                             strcmp(h->cur.attachment_opening->completion, ev.attachment.completion) == 0;
                if (match) {
                    attachment_opening_free(h->cur.attachment_opening);
                    h->cur.attachment_opening = NULL;
                    if (ev.attachment.ok) {
                        JsonValue *r = json_new_object();
                        json_object_set_bool(r, "opened", ev.attachment.opened);
                        json_object_set_bool(r, "cancelled", !ev.attachment.opened);
                        host_ok(h, ev.attachment.id ? ev.attachment.id : "", r);
                    } else {
                        host_respond(h, ev.attachment.id ? ev.attachment.id : "", false, NULL,
                                     ev.attachment.error ? ev.attachment.error : "native operation failed");
                    }
                }
                rapier_event_free_fields(&ev);
                break;
            }
        }

        while (h->new_windows.len > 0) {
            char *target = str_vec_pop_front(&h->new_windows);
            bool adopt_exited = false;
            char *aerr = NULL;
            if (!adopt_window(h, events, target, &adopt_exited, &aerr)) {
                if (adopt_exited) {
                    free(aerr);
                    return true;
                }
                fprintf(stderr, "Rapier: a new window did not start: %s\n",
                        aerr ? aerr : "unknown error");
                free(aerr);
            }
        }
    }
}
