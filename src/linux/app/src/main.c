#include "browser.h"
#include "desktop.h"
#include "files.h"
#include "install.h"
#include "outside.h"
#include "shortcut.h"
#include "window.h"
#include <errno.h>
#include <glib-unix.h>
#include <locale.h>
#include <string.h>
#include <sys/mman.h>

#define VERSION_LINE "Rapier " RAPIER_VERSION " (" RAPIER_BUILD ")"
#define AGAIN 75

static const char USAGE[] = "Usage: rapier-linux [--online] [--new | --notes | --draw | --paint | --jxl] [FILE... | -]";
static const char HELP[] = VERSION_LINE " — Markdown editor, notes, drawing and painting, offline.\n\n%s\n\n"
    "  FILE...      open these files (.md, .markdown, .txt, .rapier.html)\n"
    "  -            open the text on standard input as a new document\n"
    "  --new        open a new document\n"
    "  --notes      open Notes; --draw, --paint and --jxl open drawing, painting and the JPEG XL converter\n"
    "  --online     let the app use the network (it starts offline)\n"
    "  --install    add Rapier to your app launcher and make it open Markdown\n"
    "  --uninstall  remove the launcher entry (documents stay)\n"
    "  --licenses   print the included license notices\n"
    "  --version    print the version\n"
    "  -h, --help   print this help\n";

__asm__(".section .rodata\n.balign 16\nrapier_app:\n.incbin \"" RAPIER_APP "\"\nrapier_app_end:\n.previous\n");
extern const char rapier_app[], rapier_app_end[];

gboolean window_online, window_shown;
static gboolean stopping;
static int status;

static void say_error(GApplicationCommandLine *line, const char *text) {
    g_application_command_line_printerr(line, "Rapier: %s\n", text);
    if (!g_application_command_line_getenv(line, "TERM")) desktop_tell("Rapier could not open it", text);
}

static void fail(const char *text) {
    g_printerr("Rapier: %s\n", text);
    if (!isatty(STDERR_FILENO)) desktop_tell("Rapier could not start", text);
    status = 1;
    g_application_quit(g_application_get_default());
}

static char *why_not_text(const char *data, gsize length, const char *name) {
    if (length >= 2 && (!memcmp(data, "\xFF\xFE", 2) || !memcmp(data, "\xFE\xFF", 2)))
        return g_strdup_printf("could not open %s: it is UTF-16 text; Rapier opens UTF-8.", name);
    if (memchr(data, 0, length)) return g_strdup_printf("could not open %s: it is not text (it has a NUL byte).", name);
    const char *end;
    if (!g_utf8_validate(data, (gssize)length, &end) && data + length - end > 3) return g_strdup_printf("could not open %s: it is not UTF-8 text.", name);
    return NULL;
}

static gboolean is_binary(const char *path) {
    static const char *const kinds[] = {".docx", ".pdf", ".textpack", ".zip", ".ora", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".heic", ".heif",
                                        ".bmp", ".tif", ".tiff", ".jxl", ".ico", ".jp2", ".cr2", ".dng"};
    g_autofree char *lower = g_ascii_strdown(path, -1);
    for (guint i = 0; i < G_N_ELEMENTS(kinds); i++)
        if (g_str_has_suffix(lower, kinds[i])) return TRUE;
    return FALSE;
}

static char *why_not_open(const char *path) {
    if (!g_utf8_validate(path, -1, NULL)) {
        g_autofree char *shown = g_filename_display_name(path);
        return g_strdup_printf("cannot open %s: the name is not valid UTF-8. Rename the file, then open it again.", shown);
    }
    if (g_file_test(path, G_FILE_TEST_IS_DIR)) return g_strdup_printf("%s is a folder; open a file in it.", path);
    auto_fd fd = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    struct stat st;
    if (fd < 0) {
        g_autofree char *folder = g_path_get_dirname(path);
        if (errno == ENOENT) return NULL;
        if (errno == ENOTDIR) return g_strdup_printf("could not open %s: %s is a file.", path, folder);
        return g_strdup_printf("could not open %s: %s.", path, errno == EACCES || errno == EPERM ? "no permission to read it" : g_strerror(errno));
    }
    if (fstat(fd, &st) || !S_ISREG(st.st_mode)) return g_strdup_printf("could not open %s: it is not a file.", path);
    if (is_binary(path)) return NULL;
    static char head[1 << 16];
    gssize got = read(fd, head, sizeof head);
    return got < 0 ? NULL : why_not_text(head, (gsize)got, path);
}

static Item *read_input(GApplicationCommandLine *line) {
    g_autoptr(GInputStream) input = g_application_command_line_get_stdin(line);
    g_autoptr(GOutputStream) kept = g_memory_output_stream_new_resizable();
    if (!input || g_output_stream_splice(kept, input, G_OUTPUT_STREAM_SPLICE_CLOSE_TARGET, NULL, NULL) < 0) return NULL;
    g_autoptr(GBytes) text = g_memory_output_stream_steal_as_bytes(G_MEMORY_OUTPUT_STREAM(kept));
    gsize size;
    const char *data = g_bytes_get_data(text, &size);
    g_autofree char *why = size > FILES_LIMIT ? g_strdup("the file is larger than 64 MiB") : why_not_text(data ? data : "", size, "standard input");
    if (why) return say_error(line, why), NULL;
    Item *item = item_new(ITEM_TEXT, NULL);
    item->text = g_steal_pointer(&text);
    item->folder = g_strdup(g_application_command_line_get_cwd(line));
    return item;
}

static Item *read_argument(GApplicationCommandLine *line, const char *word, gboolean literal) {
    static const char *const views[] = {"--notes", "--draw", "--paint", "--jxl", NULL};
    if (!literal && !strcmp(word, "--new")) return item_new(ITEM_NEW, NULL);
    if (!literal && !strcmp(word, "-")) return read_input(line);
    gboolean note = g_str_has_prefix(word, "--note=");
    if (!literal && (note || g_strv_contains(views, word))) {
        g_autofree char *view = g_strconcat(note ? "n/" : "v/", word + (note ? 7 : 2), NULL);
        return item_new(ITEM_VIEW, view);
    }
    g_autoptr(GFile) file = g_application_command_line_create_file_for_arg(line, word);
    g_autofree char *path = g_file_get_path(file), *why = path ? why_not_open(path) : g_strdup_printf("could not open %s: it is not a file.", word);
    if (!why) return item_new(ITEM_FILE, path);
    say_error(line, why);
    return NULL;
}

static void on_gone(void) {
    if (window_shown || stopping) g_application_quit(g_application_get_default());
    else fail("the browser closed before Rapier's window opened. If Rapier is open, close it and try again.");
}

static gboolean on_too_long(gpointer data) {
    (void)data;
    if (!window_shown) fail("the browser did not show Rapier's page within 60 seconds.");
    return G_SOURCE_REMOVE;
}

static gboolean on_signal(gpointer data) {
    (void)data;
    stopping = TRUE;
    windows_quit(TRUE);
    return G_SOURCE_CONTINUE;
}

static void start(GApplication *app, GQueue *items) {
    g_autoptr(GError) error = NULL;
    g_autofree char *folder = files_place("");
    g_application_hold(app);
    if (g_mkdir_with_parents(folder, 0755)) {
        g_autofree char *why = g_strdup_printf("cannot write in %s: %s.", folder, g_strerror(errno));
        return fail(why);
    }
    files_clear_cache();
    install_window_icon();
    if (!browser_start(window_online, folder, window_event, on_gone, &error)) return fail(error->message);
    g_unix_signal_add(SIGTERM, on_signal, NULL);
    g_unix_signal_add(SIGINT, on_signal, NULL);
    g_unix_signal_add(SIGHUP, on_signal, NULL);
    g_timeout_add_seconds(60, on_too_long, NULL);
    windows_start(items);
}

static int on_command_line(GApplication *app, GApplicationCommandLine *line) {
    static gboolean started;
    if (started && windows_leaving()) return AGAIN;
    int count;
    gboolean literal = FALSE, asked = FALSE;
    g_auto(GStrv) words = g_application_command_line_get_arguments(line, &count);
    g_auto(GQueue) items = G_QUEUE_INIT;
    for (int i = 1; i < count; i++) {
        if (!literal && !strcmp(words[i], "--")) literal = TRUE;
        else if (!literal && !strcmp(words[i], "--online")) window_online = window_online || !started;
        else {
            Item *item = read_argument(line, words[i], literal);
            if (item) g_queue_push_tail(&items, item);
            asked = TRUE;
        }
    }
    if (asked && g_queue_is_empty(&items)) return 2;
    const char *token = g_application_command_line_getenv(line, "XDG_ACTIVATION_TOKEN");
    if (token) g_setenv("XDG_ACTIVATION_TOKEN", token, TRUE);
    if (!started) {
        started = TRUE;
        if (!asked) g_queue_push_tail(&items, item_new(ITEM_WINDOW, NULL));
        start(app, &items);
        return status;
    }
    if (!asked) windows_front();
    for (Item *item; (item = g_queue_pop_head(&items));) windows_open(item);
    return 0;
}

static gboolean is_option(const char *word) {
    static const char *const options[] = {"-", "--online", "--new", "--notes", "--draw", "--paint", "--jxl", NULL};
    return g_strv_contains(options, word) || (g_str_has_prefix(word, "--note=") && shortcut_valid(word + 7));
}

static gboolean hold_input(void) {
    static char part[1 << 16];
    int kept = memfd_create("rapier-input", MFD_CLOEXEC);
    gsize all = 0;
    for (gssize got; kept >= 0 && all <= FILES_LIMIT && (got = read(STDIN_FILENO, part, sizeof part)); all += (gsize)MAX(got, 0)) {
        if (got < 0 && errno == EINTR) continue;
        if (got < 0 || write(kept, part, (gsize)got) != got) return FALSE;
    }
    return kept >= 0 && !lseek(kept, 0, SEEK_SET) && dup2(kept, STDIN_FILENO) == STDIN_FILENO;
}

int main(int count, char **words) {
    setlocale(LC_ALL, "");
    signal(SIGPIPE, SIG_IGN);
    g_autoptr(GBytes) data = g_bytes_new_static(rapier_app, (gsize)(rapier_app_end - rapier_app));
    g_autoptr(GError) error = NULL;
    g_autoptr(GResource) resource = g_resource_new_from_data(data, &error);
    if (!resource) return g_printerr("Rapier: %s\n", error->message), 1;
    g_resources_register(resource);
    const char *first = count > 1 ? words[1] : "";
    if (!strcmp(first, "--version")) return g_print("%s\n", VERSION_LINE), 0;
    if (!strcmp(first, "--help") || !strcmp(first, "-h")) return g_print(HELP, USAGE), 0;
    if (!strcmp(first, "--theme-changed")) return 0;
    if (!strcmp(first, "--uninstall")) return install_remove(), 0;
    if (!strcmp(first, "--licenses")) {
        g_autoptr(GBytes) text = g_resources_lookup_data("/app/LICENSES.txt", G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
        return fwrite(g_bytes_get_data(text, NULL), 1, g_bytes_get_size(text), stdout) ? 0 : 1;
    }
    if (!strcmp(first, "--install")) {
        if (!install_app(&error)) return g_printerr("Rapier: %s\n", error->message), 1;
        g_autofree char *missing = browser_missing();
        if (missing) g_print("%s\n", missing);
        return 0;
    }
    gboolean held = FALSE;
    for (int i = 1; i < count && strcmp(words[i], "--"); i++) {
        if (*words[i] == '-' && !is_option(words[i]))
            return g_printerr("Rapier: unknown option %s\n%s\nrapier-linux --help lists every option.\n", words[i], USAGE), 2;
        if (!held && !strcmp(words[i], "-") && !(held = hold_input())) return 2;
    }
    int result = AGAIN;
    for (int tries = 0; result == AGAIN && tries < 200; tries++) {
        if (tries) g_usleep(50000);
        g_autoptr(GApplication) app = g_application_new("website.rapier.linux", G_APPLICATION_HANDLES_COMMAND_LINE | G_APPLICATION_SEND_ENVIRONMENT);
        g_signal_connect(app, "command-line", G_CALLBACK(on_command_line), NULL);
        g_clear_error(&error);
        if (!g_application_register(app, NULL, &error)) {
            if (error->domain == G_DBUS_ERROR) continue;
            break;
        }
        gboolean remote = g_application_get_is_remote(app);
        result = g_application_run(app, count, words);
        if (result == 1 && remote) result = AGAIN;
    }
    if (error) return g_printerr("Rapier: %s\n", error->message), 1;
    return status ? status : result;
}
