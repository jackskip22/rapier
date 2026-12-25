#include "hosts.h"
#include <string.h>

static const char *const services[] = {
    "rapier.website", ".rapier.website",
    "api.github.com",
    "login.microsoftonline.com", "graph.microsoft.com", ".files.1drv.com", ".up.1drv.com", ".sharepoint.com", ".microsoftpersonalcontent.com", "api.onedrive.com",
};
static const char *const sign_ins[] = {"github.com", "login.microsoftonline.com"};
static const char *const never[] = {"google.com", ".google.com", "gvt1.com", ".gvt1.com", "content-autofill.googleapis.com"};

static char *place_of(const char *url) {
    if (!url || !g_str_has_prefix(url, "https://")) return NULL;
    const char *from = url + strlen("https://");
    g_autofree char *place = g_ascii_strdown(from, (gssize)strcspn(from, "/?#"));
    char *port = strchr(place, ':');
    gsize name = port ? (gsize)(port - place) : strlen(place);
    if (!name || place[0] == '.' || place[name - 1] == '.' || strspn(place, "abcdefghijklmnopqrstuvwxyz0123456789.-") != name) return NULL;
    if (port && (!port[1] || strspn(port + 1, "0123456789") != strlen(port + 1))) return NULL;
    if (port && !strcmp(port, ":443")) *port = 0;
    return g_steal_pointer(&place);
}

static gboolean among(const char *place, const char *const *names, gsize count) {
    for (gsize i = 0; i < count; i++)
        if (names[i][0] == '.' ? g_str_has_suffix(place, names[i]) : !strcmp(place, names[i])) return TRUE;
    return FALSE;
}

gboolean hosts_reach(const char *url, const char *storage) {
    g_autofree char *place = place_of(url), *own = place_of(storage), *name = place ? g_strndup(place, strcspn(place, ":")) : NULL;
    if (!place || among(name, never, G_N_ELEMENTS(never))) return FALSE;
    if (among(place, services, G_N_ELEMENTS(services))) return TRUE;
    g_autofree char *under = own ? g_strconcat(".", own, NULL) : NULL;
    return own && (!strcmp(place, own) || g_str_has_suffix(place, under));
}

gboolean hosts_sign_in(const char *url) {
    g_autofree char *place = place_of(url);
    return place && among(place, sign_ins, G_N_ELEMENTS(sign_ins));
}
