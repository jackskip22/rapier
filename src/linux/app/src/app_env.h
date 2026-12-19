#ifndef RAPIER_APP_ENV_H
#define RAPIER_APP_ENV_H

#include "json.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define RAPIER_ORIGIN "https://rapier.local"
#define RAPIER_NEW_DOCUMENT "rapier:new"
#define RAPIER_STDIN_DOCUMENT "rapier:stdin:"
#define RAPIER_VIEW_PREFIX "rapier:view:"
#define RAPIER_NOTE_PREFIX "rapier:note:"
#define RAPIER_THEME_CHANGED "rapier:theme"
#define RAPIER_SLOT_PREFIX "rapier:slot:"
#define RAPIER_FOCUS "rapier:focus"
#define RAPIER_PAGE "https://rapier.local/rapier.html"
#define RAPIER_USAGE "Usage: rapier-linux [--online] [--new | --notes | --draw | --paint | --jxl] [FILE... | -]"

typedef enum {
    DESKTOP_DARK = 0,
    DESKTOP_CONTRAST = 1
} DesktopSettingKind;

typedef struct {
    DesktopSettingKind kind;
    bool enabled;
} DesktopSetting;

typedef enum {
    EVENT_CDP = 0,
    EVENT_THEME,
    EVENT_DESKTOP,
    EVENT_OPEN,
    EVENT_PICKED,
    EVENT_ATTACHMENT_OPENED,
    EVENT_ATTACHMENT_AVAILABILITY,
    EVENT_QUIT,
    EVENT_TERMINATE,
    EVENT_SPAWN_FALLBACK,
    EVENT_EXIT
} RapierEventKind;

typedef struct {
    RapierEventKind kind;
    JsonValue *cdp;
    DesktopSetting desktop;
    char *open_path;
    struct {
        uint64_t id;
        bool ok;
        char *value;
    } picked;
    struct {
        char *session;
        bool has_context;
        int64_t context;
        char *id;
        char *completion;
        bool ok;
        bool opened;
        char *error;
    } attachment;
    bool attachment_available;
    uint64_t quit_sequence;
} RapierEvent;

typedef struct EventQueue EventQueue;

void rapier_event_free_fields(RapierEvent *ev);
EventQueue *event_queue_new(void);
EventQueue *event_queue_retain(EventQueue *q);
void event_queue_release(EventQueue *q);
void event_queue_close(EventQueue *q);
bool event_queue_push(EventQueue *q, RapierEvent ev);
bool event_queue_pop(EventQueue *q, int timeout_ms, RapierEvent *out);

char *rapier_home(void);
char *rapier_data_dir(void);
char *rapier_writable_or_fallback(const char *wanted, const char *what);
char *rapier_instance_dir(void);
char *rapier_which(const char *name);
void rapier_random_hex(size_t num_bytes, char *out_hex);
char *rapier_random_hex_alloc(size_t num_bytes);
char *rapier_current_exe(void);

const char *rapier_view_of(const char *path);
char *rapier_launch_fragment(const char *path);
const char *rapier_display_platform(char **err_out);

typedef enum {
    CLI_ACTION_RUN = 0,
    CLI_ACTION_UNINSTALL,
    CLI_ACTION_VERSION,
    CLI_ACTION_THEME_CHANGED,
    CLI_ACTION_HELP,
    CLI_ACTION_INSTALL,
    CLI_ACTION_LICENSES,
    CLI_ACTION_ERROR
} CliAction;

typedef struct {
    CliAction action;
    bool online;
    char **raw_items;
    bool *item_is_literal;
    size_t items_len;
    char *error;
} CliParsed;

CliParsed rapier_parse_cli(int argc, const char *const *argv);
void rapier_cli_parsed_free(CliParsed *p);

#endif
