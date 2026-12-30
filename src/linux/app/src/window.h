#pragma once
#include "folder.h"
#include "json.h"
#include <gio/gio.h>

#define WINDOW_ORIGIN "https://rapier.local"
#define WINDOW_PAGE WINDOW_ORIGIN "/rapier.html"

typedef enum { ITEM_WINDOW, ITEM_NEW, ITEM_TEXT, ITEM_FILE, ITEM_VIEW } ItemKind;

typedef struct {
    ItemKind kind;
    char *path;
    char *folder;
    GBytes *text;
    guint slot;
} Item;

typedef struct {
    char *path, *authority, *version;
} Bound;

typedef struct Opening Opening;
typedef struct Saving Saving;
typedef struct Outside Outside;

typedef struct {
    char *target, *session;
    gint64 context;
    gboolean ready, listening, recovering;
    guint slot;
    GQueue items;
    Opening *opening;
    gint64 offered_id;
    Bound *offered, *bound;
    Saving *saving;
    GPtrArray *receipts;
    Outside *outside;
    Folder *folder;
    char *folder_token;
    char *beside;
    char *put_in;
    guint untitled;
    gboolean dirty, has_text, in_view;
    gboolean asked;
    gint64 closing;
    gboolean unheard, again, leaving;
    char *wanted;
} Window;

extern GPtrArray *windows;
extern gboolean window_online, window_shown;

Item *item_new(ItemKind kind, const char *path);
void item_free(Item *item);
Bound *bound_new(const char *path, const char *authority, const char *version);
void bound_free(Bound *bound);
G_DEFINE_AUTOPTR_CLEANUP_FUNC(Bound, bound_free)

void windows_start(GQueue *items);
void windows_open(Item *item);
void windows_front(void);
void windows_quit(gboolean ending);
void windows_quit_cancel(void);
gboolean windows_leaving(void);
gboolean window_alive(const Window *w);

void window_event(const char *session, const char *method, const Json *params);
void window_run(Window *w, const char *script);
void window_send(Window *w, const char *channel, const char *text);
void window_tell(Window *w, const char *event, const char *detail);
void window_answer(Window *w, const char *id, const char *result);
void window_refuse(Window *w, const char *id, const char *message, const char *code);
void window_label(Window *w);
void window_keep(Window *w);
void window_bind(Window *w, Bound *bound);
void window_close_checked(Window *w);
void window_kept(Window *w, gint64 checkpoint, gboolean kept);

void request_handle(Window *w, const Json *message);
