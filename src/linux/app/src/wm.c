#define _GNU_SOURCE

#include "wm.h"
#include "buf.h"
#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

static const char *const TILING[15] = {
    "i3", "sway", "hyprland", "niri", "bspwm",
    "awesome", "river", "qtile", "xmonad", "dwm",
    "dwl", "herbstluftwm", "leftwm", "spectrwm", "ratpoison"
};

static bool is_ascii_ws(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static unsigned char ascii_lower(unsigned char c) {
    if (c >= 'A' && c <= 'Z') return (unsigned char)(c + ('a' - 'A'));
    return c;
}

static bool wm_named_tiling_slice(const char *s, size_t len) {
    size_t start = 0;
    while (start < len && is_ascii_ws((unsigned char)s[start])) start++;
    size_t end = len;
    while (end > start && is_ascii_ws((unsigned char)s[end - 1])) end--;
    size_t tlen = end - start;
    if (tlen == 0) return false;
    const char *p = s + start;

    for (size_t i = 0; i < 15; i++) {
        const char *tiler = TILING[i];
        size_t wlen = strlen(tiler);
        if (tlen < wlen) continue;
        bool match = true;
        for (size_t j = 0; j < wlen; j++) {
            if (ascii_lower((unsigned char)p[j]) != (unsigned char)tiler[j]) {
                match = false;
                break;
            }
        }
        if (!match) continue;
        if (tlen == wlen) return true;
        if (p[wlen] == ' ' || p[wlen] == '-') return true;
    }
    return false;
}

bool wm_named_tiling(const char *name) {
    if (!name) return false;
    return wm_named_tiling_slice(name, strlen(name));
}

static bool split_has_tiling(const char *names, size_t len) {
    size_t seg_start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || names[i] == ':' || names[i] == ';') {
            if (wm_named_tiling_slice(names + seg_start, i - seg_start)) {
                return true;
            }
            seg_start = i + 1;
        }
    }
    return false;
}

typedef void *(*XOpenDisplayFn)(const char *);
typedef int (*XCloseDisplayFn)(void *);
typedef unsigned long (*XDefaultRootWindowFn)(void *);
typedef unsigned long (*XInternAtomFn)(void *, const char *, int);
typedef int (*XGetWindowPropertyFn)(void *, unsigned long, unsigned long, long, long, int,
                                    unsigned long, unsigned long *, int *, unsigned long *,
                                    unsigned long *, unsigned char **);
typedef int (*XFreeFn)(void *);

static uint8_t *x11_read_prop(void *display, XInternAtomFn fn_atom, XGetWindowPropertyFn fn_prop,
                              XFreeFn fn_free, unsigned long window, const char *prop_name,
                              const char *kind_name, size_t *out_len) {
    *out_len = 0;
    unsigned long wanted = fn_atom(display, prop_name, 1);
    unsigned long kind = fn_atom(display, kind_name, 0);
    if (wanted == 0) return NULL;

    unsigned long actual = 0;
    int format = 0;
    unsigned long items = 0;
    unsigned long after = 0;
    unsigned char *data = NULL;

    if (fn_prop(display, window, wanted, 0, 1024, 0, kind,
                &actual, &format, &items, &after, &data) != 0 || !data) {
        return NULL;
    }

    size_t elem_size = (format == 32) ? sizeof(long) : ((size_t)format / 8);
    size_t total = (size_t)items * elem_size;
    uint8_t *copy = (uint8_t *)malloc(total + 1);
    if (copy) {
        if (total > 0) memcpy(copy, data, total);
        copy[total] = '\0';
        *out_len = total;
    }
    fn_free(data);
    return copy;
}

static uint8_t *x11_name_bytes(size_t *out_len) {
    *out_len = 0;
    if (!getenv("DISPLAY")) return NULL;

    void *lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return NULL;

    void *s_open = dlsym(lib, "XOpenDisplay");
    void *s_close = dlsym(lib, "XCloseDisplay");
    void *s_root = dlsym(lib, "XDefaultRootWindow");
    void *s_atom = dlsym(lib, "XInternAtom");
    void *s_prop = dlsym(lib, "XGetWindowProperty");
    void *s_free = dlsym(lib, "XFree");

    if (!s_open || !s_close || !s_root || !s_atom || !s_prop || !s_free) {
        dlclose(lib);
        return NULL;
    }

    XOpenDisplayFn fn_open;
    XCloseDisplayFn fn_close;
    XDefaultRootWindowFn fn_root;
    XInternAtomFn fn_atom;
    XGetWindowPropertyFn fn_prop;
    XFreeFn fn_free;

    memcpy(&fn_open, &s_open, sizeof(fn_open));
    memcpy(&fn_close, &s_close, sizeof(fn_close));
    memcpy(&fn_root, &s_root, sizeof(fn_root));
    memcpy(&fn_atom, &s_atom, sizeof(fn_atom));
    memcpy(&fn_prop, &s_prop, sizeof(fn_prop));
    memcpy(&fn_free, &s_free, sizeof(fn_free));

    uint8_t *result = NULL;
    void *display = fn_open(NULL);
    if (display) {
        size_t check_len = 0;
        uint8_t *check = x11_read_prop(display, fn_atom, fn_prop, fn_free,
                                       fn_root(display), "_NET_SUPPORTING_WM_CHECK",
                                       "WINDOW", &check_len);
        if (check && check_len >= sizeof(unsigned long)) {
            unsigned long wm_win = 0;
            memcpy(&wm_win, check, sizeof(unsigned long));
            result = x11_read_prop(display, fn_atom, fn_prop, fn_free,
                                   wm_win, "_NET_WM_NAME", "UTF8_STRING", out_len);
        }
        free(check);
        fn_close(display);
    }

    dlclose(lib);
    return result;
}

static pthread_once_t g_wm_once = PTHREAD_ONCE_INIT;
static bool g_wm_tiles = false;

static void wm_detect_once(void) {
    static const char *const SOCKETS[4] = {
        "HYPRLAND_INSTANCE_SIGNATURE",
        "SWAYSOCK",
        "I3SOCK",
        "NIRI_SOCKET"
    };
    for (size_t i = 0; i < 4; i++) {
        if (getenv(SOCKETS[i]) != NULL) {
            g_wm_tiles = true;
            return;
        }
    }

    static const char *const DESKTOPS[3] = {
        "XDG_CURRENT_DESKTOP",
        "XDG_SESSION_DESKTOP",
        "DESKTOP_SESSION"
    };
    for (size_t i = 0; i < 3; i++) {
        const char *val = getenv(DESKTOPS[i]);
        if (val && split_has_tiling(val, strlen(val))) {
            g_wm_tiles = true;
            return;
        }
    }

    size_t xlen = 0;
    uint8_t *xname = x11_name_bytes(&xlen);
    if (xname) {
        if (split_has_tiling((const char *)xname, xlen)) {
            g_wm_tiles = true;
        }
        free(xname);
    }
}

bool wm_tiling(void) {
    pthread_once(&g_wm_once, wm_detect_once);
    return g_wm_tiles;
}
