#define _GNU_SOURCE

#include "theme.h"
#include "app_env.h"
#include "buf.h"
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define DEFAULT_ACCENT "#12A594"

static bool nullable_str_eq(const char *a, const char *b) {
    if (a == b) return true;
    if (!a || !b) return false;
    return strcmp(a, b) == 0;
}

void theme_palette_free(ThemePalette *p) {
    if (!p) return;
    free(p->mode);
    free(p->background);
    free(p->foreground);
    free(p->ink);
    free(p->accent);
    free(p->selection);
    free(p);
}

ThemePalette *theme_palette_clone(const ThemePalette *p) {
    if (!p) return NULL;
    ThemePalette *out = (ThemePalette *)calloc(1, sizeof(ThemePalette));
    if (!out) return NULL;
    if (p->mode) {
        out->mode = rapier_strdup(p->mode);
        if (!out->mode) { theme_palette_free(out); return NULL; }
    }
    if (p->background) {
        out->background = rapier_strdup(p->background);
        if (!out->background) { theme_palette_free(out); return NULL; }
    }
    if (p->foreground) {
        out->foreground = rapier_strdup(p->foreground);
        if (!out->foreground) { theme_palette_free(out); return NULL; }
    }
    if (p->ink) {
        out->ink = rapier_strdup(p->ink);
        if (!out->ink) { theme_palette_free(out); return NULL; }
    }
    if (p->accent) {
        out->accent = rapier_strdup(p->accent);
        if (!out->accent) { theme_palette_free(out); return NULL; }
    }
    if (p->selection) {
        out->selection = rapier_strdup(p->selection);
        if (!out->selection) { theme_palette_free(out); return NULL; }
    }
    return out;
}

bool theme_palette_equals(const ThemePalette *a, const ThemePalette *b) {
    if (a == b) return true;
    if (!a || !b) return false;
    return nullable_str_eq(a->mode, b->mode) &&
           nullable_str_eq(a->background, b->background) &&
           nullable_str_eq(a->foreground, b->foreground) &&
           nullable_str_eq(a->ink, b->ink) &&
           nullable_str_eq(a->accent, b->accent) &&
           nullable_str_eq(a->selection, b->selection);
}

static char *colors_path(void) {
    char *home = rapier_home();
    if (!home) return NULL;
    char *p0 = rapier_path_join(home, ".local/state/omarchy/current/theme/colors.toml");
    char *p1 = rapier_path_join(home, ".config/omarchy/current/theme/colors.toml");
    free(home);
    if (!p0 || !p1) {
        free(p1);
        return p0;
    }
    if (rapier_is_file(p0)) {
        free(p1);
        return p0;
    }
    if (rapier_is_file(p1)) {
        free(p0);
        return p1;
    }
    free(p1);
    return p0;
}

static char *fonts_path(void) {
    char *home = rapier_home();
    if (!home) return NULL;
    char *p = rapier_path_join(home, ".config/fontconfig/fonts.conf");
    free(home);
    return p;
}

static int hex_nibble(unsigned char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static uint8_t hex_byte(const char *s) {
    int hi = hex_nibble((unsigned char)s[0]);
    int lo = hex_nibble((unsigned char)s[1]);
    if (hi < 0 || lo < 0) return 0;
    return (uint8_t)((hi << 4) | lo);
}

static void rgb(const char *value, double out[3]) {
    if (!value || strlen(value) < 7) {
        out[0] = 0.0;
        out[1] = 0.0;
        out[2] = 0.0;
        return;
    }
    out[0] = (double)hex_byte(value + 1);
    out[1] = (double)hex_byte(value + 3);
    out[2] = (double)hex_byte(value + 5);
}

static uint8_t clamp_round_u8(double v) {
    double r = round(v);
    if (r <= 0.0) return 0;
    if (r >= 255.0) return 255;
    return (uint8_t)r;
}

static void mix_color(const char *a, const char *b, double share, char out[8]) {
    double ra[3], rb[3];
    rgb(a, ra);
    rgb(b, rb);
    uint8_t c0 = clamp_round_u8(ra[0] * share + rb[0] * (1.0 - share));
    uint8_t c1 = clamp_round_u8(ra[1] * share + rb[1] * (1.0 - share));
    uint8_t c2 = clamp_round_u8(ra[2] * share + rb[2] * (1.0 - share));
    snprintf(out, 8, "#%02x%02x%02x", (unsigned)c0, (unsigned)c1, (unsigned)c2);
}

static double luminance(const char *value) {
    double c[3];
    rgb(value, c);
    double l[3];
    for (int i = 0; i < 3; i++) {
        double x = c[i] / 255.0;
        if (x <= 0.04045) {
            l[i] = x / 12.92;
        } else {
            l[i] = pow((x + 0.055) / 1.055, 2.4);
        }
    }
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
}

static double contrast(const char *a, const char *b) {
    double x = luminance(a);
    double y = luminance(b);
    double hi = (x > y) ? x : y;
    double lo = (x < y) ? x : y;
    return (hi + 0.05) / (lo + 0.05);
}

static void readable(const char *ink, const char *paper, double share, char out[8]) {
    char tmp[8];
    while (share < 1.0) {
        mix_color(ink, paper, share, tmp);
        if (contrast(tmp, paper) >= 4.5) break;
        share += 0.05;
        if (share > 1.0) share = 1.0;
    }
    mix_color(ink, paper, share, out);
}

static bool is_hex_color(const char *v) {
    if (!v || strlen(v) != 7 || v[0] != '#') return false;
    for (int i = 1; i < 7; i++) {
        if (hex_nibble((unsigned char)v[i]) < 0) return false;
    }
    return true;
}

static bool is_ws(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static void trim_slice(const char *s, size_t len, size_t *out_start, size_t *out_end) {
    size_t a = 0;
    while (a < len && is_ws((unsigned char)s[a])) a++;
    size_t b = len;
    while (b > a && is_ws((unsigned char)s[b - 1])) b--;
    *out_start = a;
    *out_end = b;
}

static char *lowercase_dup(const char *s) {
    char *out = rapier_strdup(s);
    if (!out) return NULL;
    for (size_t i = 0; out[i]; i++) {
        unsigned char c = (unsigned char)out[i];
        if (c >= 'A' && c <= 'Z') out[i] = (char)(c + ('a' - 'A'));
    }
    return out;
}

typedef struct {
    char *key;
    char *val;
} KvPair;

static const char *kv_get(const KvPair *pairs, size_t count, const char *key) {
    for (size_t i = 0; i < count; i++) {
        if (strcmp(pairs[i].key, key) == 0) return pairs[i].val;
    }
    return "";
}

static char *kv_color(const KvPair *pairs, size_t count, const char *const *keys, size_t keys_len) {
    for (size_t i = 0; i < keys_len; i++) {
        const char *v = kv_get(pairs, count, keys[i]);
        if (is_hex_color(v)) return lowercase_dup(v);
    }
    return NULL;
}

ThemePalette *theme_palette(void) {
    char *path = colors_path();
    if (!path) return NULL;

    size_t raw_len = 0;
    uint8_t *raw_bytes = rapier_read_file(path, &raw_len);
    if (!raw_bytes) {
        free(path);
        return NULL;
    }
    if (raw_len > 65536) raw_len = 65536;
    for (size_t i = 0; i < raw_len; i++) {
        if (raw_bytes[i] == 0) raw_bytes[i] = 0xFF;
    }

    KvPair *pairs = NULL;
    size_t count = 0;
    size_t cap = 0;

    const char *text = (const char *)raw_bytes;
    size_t pos = 0;
    while (pos < raw_len) {
        size_t nl = pos;
        while (nl < raw_len && text[nl] != '\n') nl++;
        size_t line_end = nl;
        if (line_end > pos && text[line_end - 1] == '\r') line_end--;

        const char *line = text + pos;
        size_t line_len = line_end - pos;
        pos = (nl < raw_len) ? (nl + 1) : raw_len;

        const char *eq = (const char *)memchr(line, '=', line_len);
        if (!eq) continue;

        size_t k_raw_len = (size_t)(eq - line);
        size_t ks = 0, ke = 0;
        trim_slice(line, k_raw_len, &ks, &ke);
        while (ks < ke && (line[ks] == '"' || line[ks] == '\'')) ks++;
        while (ke > ks && (line[ke - 1] == '"' || line[ke - 1] == '\'')) ke--;
        if (ks >= ke || line[ks] == '#') continue;

        char *key = rapier_strndup(line + ks, ke - ks);
        if (!key) continue;

        bool exists = false;
        for (size_t i = 0; i < count; i++) {
            if (strcmp(pairs[i].key, key) == 0) {
                exists = true;
                break;
            }
        }
        if (exists) {
            free(key);
            continue;
        }

        const char *vpart = eq + 1;
        size_t vpart_len = line_len - k_raw_len - 1;
        size_t vs = 0, ve = 0;
        trim_slice(vpart, vpart_len, &vs, &ve);
        const char *vtrim = vpart + vs;
        size_t vtrim_len = ve - vs;

        char *val = NULL;
        if (vtrim_len > 0 && (vtrim[0] == '"' || vtrim[0] == '\'')) {
            char q = vtrim[0];
            size_t end_q = 1;
            while (end_q < vtrim_len && vtrim[end_q] != q) end_q++;
            val = rapier_strndup(vtrim + 1, end_q - 1);
        } else if (vtrim_len > 0 && vtrim[0] == '#') {
            size_t end_w = 0;
            while (end_w < vtrim_len && !is_ws((unsigned char)vtrim[end_w])) end_w++;
            val = rapier_strndup(vtrim, end_w);
        } else {
            size_t end_c = 0;
            while (end_c < vtrim_len && vtrim[end_c] != '#') end_c++;
            size_t cs = 0, ce = 0;
            trim_slice(vtrim, end_c, &cs, &ce);
            val = rapier_strndup(vtrim + cs, ce - cs);
        }

        if (!val) {
            free(key);
            continue;
        }

        if (count == cap) {
            size_t ncap = cap ? cap * 2 : 16;
            KvPair *np = (KvPair *)realloc(pairs, ncap * sizeof(KvPair));
            if (!np) {
                free(key);
                free(val);
                continue;
            }
            pairs = np;
            cap = ncap;
        }
        pairs[count].key = key;
        pairs[count].val = val;
        count++;
    }
    free(raw_bytes);

    static const char *const BG_KEYS[3] = {"background", "bg", "color0"};
    static const char *const FG_KEYS[3] = {"foreground", "fg", "color7"};
    static const char *const INK_KEYS[1] = {"bright_foreground"};
    static const char *const ACCENT_KEYS[1] = {"accent"};
    static const char *const SEL_KEYS[3] = {"selection", "selection_background", "color8"};

    char *background = kv_color(pairs, count, BG_KEYS, 3);
    char *foreground = kv_color(pairs, count, FG_KEYS, 3);
    if (!background || !foreground) {
        free(background);
        free(foreground);
        for (size_t i = 0; i < count; i++) {
            free(pairs[i].key);
            free(pairs[i].val);
        }
        free(pairs);
        free(path);
        return NULL;
    }

    const char *m_raw = kv_get(pairs, count, "mode");
    if (!m_raw[0]) m_raw = kv_get(pairs, count, "theme_type");
    char *mode = lowercase_dup(m_raw);
    if (!mode || (strcmp(mode, "light") != 0 && strcmp(mode, "dark") != 0)) {
        free(mode);
        bool is_light = false;
        const char *slash = strrchr(path, '/');
        if (slash) {
            char *parent = (slash == path) ? rapier_strdup("/") : rapier_strndup(path, (size_t)(slash - path));
            if (parent) {
                char *lm = rapier_path_join(parent, "light.mode");
                if (lm) {
                    struct stat st;
                    if (stat(lm, &st) == 0) is_light = true;
                    free(lm);
                }
                free(parent);
            }
        }
        if (!is_light) {
            double c[3];
            rgb(background, c);
            if (c[0] + c[1] + c[2] > 382.0) is_light = true;
        }
        mode = rapier_strdup(is_light ? "light" : "dark");
    }
    free(path);

    char *ink = kv_color(pairs, count, INK_KEYS, 1);
    if (!ink) ink = rapier_strdup(foreground);
    char *accent = kv_color(pairs, count, ACCENT_KEYS, 1);
    char *selection = kv_color(pairs, count, SEL_KEYS, 3);

    for (size_t i = 0; i < count; i++) {
        free(pairs[i].key);
        free(pairs[i].val);
    }
    free(pairs);

    ThemePalette *pal = (ThemePalette *)calloc(1, sizeof(ThemePalette));
    if (!pal || !mode || !ink) {
        free(mode);
        free(background);
        free(foreground);
        free(ink);
        free(accent);
        free(selection);
        free(pal);
        return NULL;
    }
    pal->mode = mode;
    pal->background = background;
    pal->foreground = foreground;
    pal->ink = ink;
    pal->accent = accent;
    pal->selection = selection;
    return pal;
}

static bool is_valid_font_char(unsigned char c) {
    return (c >= 'a' && c <= 'z') ||
           (c >= 'A' && c <= 'Z') ||
           (c >= '0' && c <= '9') ||
           c == ' ' || c == '.' || c == '_' || c == '-';
}

char *theme_font(void) {
    char *fpath = fonts_path();
    if (!fpath) return rapier_strdup("");
    bool exists = rapier_is_file(fpath);
    free(fpath);
    if (!exists) return rapier_strdup("");

    int pipefd[2];
    if (pipe2(pipefd, O_CLOEXEC) != 0) return rapier_strdup("");

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        return rapier_strdup("");
    }
    if (pid == 0) {
        close(pipefd[0]);
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            dup2(devnull, STDERR_FILENO);
            if (devnull > 2) close(devnull);
        }
        dup2(pipefd[1], STDOUT_FILENO);
        if (pipefd[1] != STDOUT_FILENO) close(pipefd[1]);
        char *argv[] = {"fc-match", "monospace", "-f", "%{family}", NULL};
        execvp("fc-match", argv);
        _exit(127);
    }

    close(pipefd[1]);
    Buf out;
    buf_init(&out);
    uint8_t chunk[256];
    for (;;) {
        ssize_t n = read(pipefd[0], chunk, sizeof(chunk));
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        if (out.len < 4096) {
            if (!buf_push_bytes(&out, chunk, (size_t)n)) break;
        }
    }
    close(pipefd[0]);

    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}

    if (!out.data || out.len == 0) {
        buf_free(&out);
        return rapier_strdup("");
    }

    size_t comma = 0;
    while (comma < out.len && out.data[comma] != ',') comma++;

    size_t fs = 0, fe = 0;
    trim_slice(out.data, comma, &fs, &fe);
    size_t flen = fe - fs;

    if (flen == 0 || flen > 80) {
        buf_free(&out);
        return rapier_strdup("");
    }
    for (size_t i = 0; i < flen; i++) {
        if (!is_valid_font_char((unsigned char)out.data[fs + i])) {
            buf_free(&out);
            return rapier_strdup("");
        }
    }
    char *family = rapier_strndup(out.data + fs, flen);
    buf_free(&out);
    return family ? family : rapier_strdup("");
}

static bool push_rule(Buf *out, bool *has_rules, const char *rule) {
    if (!rule) return false;
    if (*has_rules) {
        if (!buf_push_char(out, '\n')) return false;
    }
    if (!buf_push_str(out, rule)) return false;
    *has_rules = true;
    return true;
}

char *theme_css(const ThemePalette *palette, const char *font) {
    Buf out;
    buf_init(&out);
    bool has_rules = false;

    if (palette) {
        bool light = (palette->mode && strcmp(palette->mode, "light") == 0);
        const char *bg = palette->background ? palette->background : "#000000";
        const char *fg = palette->foreground ? palette->foreground : "#ffffff";
        const char *ink_val = palette->ink ? palette->ink : fg;

        const double steps_light[6] = {0.03, 0.055, 0.10, 0.14, 0.23, 0.05};
        const double steps_dark[6] = {0.05, 0.07, 0.10, 0.11, 0.165, 0.11};
        const double *steps = light ? steps_light : steps_dark;

        char surface[8], surface2[8], hover[8], border[8], focus[8], inset[8];
        mix_color(fg, bg, steps[0], surface);
        mix_color(fg, bg, steps[1], surface2);
        mix_color(fg, bg, steps[2], hover);
        mix_color(fg, bg, steps[3], border);
        mix_color(fg, bg, steps[4], focus);
        mix_color(fg, bg, steps[5], inset);

        double bg_rgb[3];
        rgb(bg, bg_rgb);
        unsigned r = (unsigned)(uint8_t)bg_rgb[0];
        unsigned g = (unsigned)(uint8_t)bg_rgb[1];
        unsigned b = (unsigned)(uint8_t)bg_rgb[2];

        char text_sec[8], text_muted[8], text_subtle[8];
        readable(fg, bg, light ? 0.73 : 0.63, text_sec);
        readable(fg, bg, light ? 0.62 : 0.53, text_muted);
        readable(fg, bg, light ? 0.61 : 0.52, text_subtle);

        const char *scope = light ? "body.light" : "body:not(.light)";

        char *r1 = rapier_fmt(
            "%s{"
            "--color-bg:%s;"
            "--color-surface:%s;"
            "--color-surface-2:%s;"
            "--color-surface-hover:%s;"
            "--color-border:%s;"
            "--color-border-focus:%s;"
            "--color-inset:%s;"
            "--color-line:%s;"
            "--color-scrim:color-mix(in srgb,%s %d%%,transparent);"
            "--color-text:%s;"
            "--color-icon:%s;"
            "--color-text-secondary:%s;"
            "--color-text-muted:%s;"
            "--color-text-subtle:%s;"
            "--format-toolbar-bg:rgba(%u,%u,%u,%s);"
            "--color-pop-affirm:%s;"
            "--color-pop-affirm-ink:%s"
            "}",
            scope, bg, surface, surface2, hover, border, focus, inset, fg,
            surface, light ? 60 : 80, fg, fg, text_sec, text_muted, text_subtle,
            r, g, b, light ? ".65" : ".75", fg, bg
        );
        push_rule(&out, &has_rules, r1);
        free(r1);

        char *r2 = light
            ? rapier_fmt("html.rapier-boot-light{background:%s}html.rapier-boot-light body{background:var(--color-bg);color:var(--color-text)}", bg)
            : rapier_fmt("html:not(.rapier-boot-light){background:%s}", bg);
        push_rule(&out, &has_rules, r2);
        free(r2);

        if (light) {
            char *r3 = rapier_fmt("body.light .md-render{--md-heading-color:%s;--md-heading-muted-color:%s}", ink_val, ink_val);
            push_rule(&out, &has_rules, r3);
            free(r3);
        }

        char card_surf[8], notes_page[8];
        mix_color(fg, bg, light ? 0.0 : 0.03, card_surf);
        mix_color(fg, bg, light ? 0.14 : 0.10, notes_page);
        char *cards = rapier_fmt("--color-surface-2:%s;--color-surface:%s;--color-text:%s", bg, card_surf, ink_val);
        if (cards) {
            char *r4 = rapier_fmt("%s .rapier-notes-surface{--notes-page:%s;%s}%s .rapier-notes-lift{%s}",
                                  scope, notes_page, cards, scope, cards);
            push_rule(&out, &has_rules, r4);
            free(r4);
            free(cards);
        }

        if (palette->accent && palette->accent[0]) {
            const char *accent = palette->accent;
            const char *a_ink = light ? "#000000" : "#ffffff";
            double share = light ? 0.5 : 0.2;
            char mtmp[8];
            while (share < 1.0) {
                mix_color(a_ink, accent, share, mtmp);
                if (contrast(mtmp, bg) >= 4.5) break;
                share += 0.05;
            }
            char text_col[8];
            mix_color(a_ink, accent, share < 1.0 ? share : 1.0, text_col);
            const char *on = (luminance(accent) > 0.179) ? "#000000" : "#ffffff";
            const char *focus_col = light ? text_col : accent;
            char *r5 = rapier_fmt(
                ":root[style*=\"--color-accent: %s;\" i] %s{--color-accent:%s;--color-accent-foreground:%s;--color-accent-text:%s;--color-focus:%s}",
                DEFAULT_ACCENT, scope, accent, on, text_col, focus_col
            );
            push_rule(&out, &has_rules, r5);
            free(r5);
        }

        if (palette->selection && palette->selection[0]) {
            char *r6 = rapier_fmt(
                "%s :not(.rapier-draw-label-input)::selection,%s .source-mode--code .source-textarea:not(.rapier-check-emphasis)::selection{background:%s}",
                scope, scope, palette->selection
            );
            push_rule(&out, &has_rules, r6);
            free(r6);
        }
    }

    if (font && font[0]) {
        char *rf = rapier_fmt(
            "#editor-blocks .md-render{--md-font-mono:var(--rapier-doc-mono-face,'%s','Geist Mono',monospace)}#source-mode{--font-mono:'%s','Geist Mono',monospace}",
            font, font
        );
        push_rule(&out, &has_rules, rf);
        free(rf);
    }

    return buf_detach(&out);
}

ThemeSignature theme_signature(void) {
    ThemeSignature sig;
    memset(&sig, 0, sizeof(sig));
    sig.count = 2;

    char *paths[2];
    paths[0] = colors_path();
    paths[1] = fonts_path();

    for (size_t i = 0; i < 2; i++) {
        struct stat st;
        if (paths[i] && stat(paths[i], &st) == 0) {
            sig.items[i].present = true;
            sig.items[i].dev = (uint64_t)st.st_dev;
            sig.items[i].ino = (uint64_t)st.st_ino;
            sig.items[i].size = (uint64_t)st.st_size;
            sig.items[i].mtime_sec = (int64_t)st.st_mtim.tv_sec;
            sig.items[i].mtime_nsec = (int64_t)st.st_mtim.tv_nsec;
        } else {
            sig.items[i].present = false;
        }
        free(paths[i]);
    }
    return sig;
}

bool theme_signature_equals(const ThemeSignature *a, const ThemeSignature *b) {
    if (a == b) return true;
    if (!a || !b) return false;
    if (a->count != b->count) return false;
    for (size_t i = 0; i < a->count && i < 4; i++) {
        if (a->items[i].present != b->items[i].present) return false;
        if (a->items[i].present) {
            if (a->items[i].dev != b->items[i].dev ||
                a->items[i].ino != b->items[i].ino ||
                a->items[i].size != b->items[i].size ||
                a->items[i].mtime_sec != b->items[i].mtime_sec ||
                a->items[i].mtime_nsec != b->items[i].mtime_nsec) {
                return false;
            }
        }
    }
    return true;
}
