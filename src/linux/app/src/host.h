#ifndef RAPIER_HOST_H
#define RAPIER_HOST_H

#include "app_env.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct Host Host;

Host *host_launch(const char *app_dir, const char *browser_path, bool online,
                  const char *const *paths, size_t paths_len,
                  EventQueue *events, char **err_out);
bool host_run(Host *h, EventQueue *events, char **err_out);
void host_close_folder(Host *h);
void host_free(Host *h);

typedef struct {
    char *session;
    int64_t context;
} QuitOwner;

typedef struct {
    uint64_t sequence;
    bool has_pending;
    QuitOwner *pending;
    size_t pending_len;
    size_t pending_cap;
} QuitCheckpoints;

void quit_checkpoints_init(QuitCheckpoints *q);
void quit_checkpoints_free(QuitCheckpoints *q);
uint64_t quit_checkpoints_begin(QuitCheckpoints *q, const QuitOwner *owners, size_t owners_len);
void quit_checkpoints_cancel(QuitCheckpoints *q);
bool quit_checkpoints_ready(const QuitCheckpoints *q, uint64_t sequence);
bool quit_checkpoints_complete(QuitCheckpoints *q, uint64_t sequence, const char *session,
                               bool has_context, int64_t context, bool kept);

typedef struct {
    uint32_t slot;
    const char *path;
} KeptSlot;

typedef char *(*HostKeptLookupFn)(uint32_t slot, void *userdata);

uint32_t host_starting_slot(const char *path, const KeptSlot *kept, size_t kept_len);
uint32_t host_next_slot(const char *path, const uint32_t *open_slots, size_t open_len,
                        HostKeptLookupFn kept_fn, void *userdata);
char *host_free_copy_name(const char *folder, const char *name);

typedef struct {
    bool file;
    bool imported;
    bool unsaved;
    bool given_text;
    bool opening;
    bool others_waiting;
    bool view_open;
} HostHolding;

typedef enum {
    HOST_ROUTE_FILE = 0,
    HOST_ROUTE_NEW_DOCUMENT = 1
} HostRoute;

typedef enum {
    HOST_PLACE_THIS_WINDOW = 0,
    HOST_PLACE_OWN_WINDOW = 1
} HostPlace;

HostPlace host_goes_to(HostHolding window, HostRoute route);

#endif
