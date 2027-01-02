// An optional desktop bridge lives beside the executable. Never search the
// working directory or require ATK at startup. Calls are on the UI thread.
#include <stdint.h>
#include <string.h>
#include <limits.h>
#include <unistd.h>
#include <dlfcn.h>
#include <sys/stat.h>

typedef struct {
    int32_t (*open)(const char *, uint64_t);
    void (*update)(const void *, uint64_t, const char *, uint64_t, uint64_t, uint32_t, uint32_t, uint32_t);
    uint64_t (*action)(uint32_t);
    void (*close)(void);
} Bridge;
static Bridge bridge;
static uint64_t generation, current;

static int load_bridge(void) {
    // GObject classes and the ATK utility vtable outlive individual windows.
    if (bridge.open) return 1;
    char path[PATH_MAX];
    ssize_t len = readlink("/proc/self/exe", path, sizeof(path));
    if (len <= 0 || (size_t)len >= sizeof(path) || path[0] != '/') return 0;
    path[len] = 0;
    char *name = strrchr(path, '/') + 1;
    static const char library[] = "libblood-atspi.so";
    if ((size_t)(name-path) > sizeof(path)-sizeof(library)) return 0;
    memcpy(name, library, sizeof(library));
    struct stat st;
    if (lstat(path, &st) != 0 || !S_ISREG(st.st_mode)) return 0;
    void *h = dlopen(path, RTLD_LOCAL | RTLD_NOW);
    if (!h) return 0;
    Bridge loaded = {
        .open = dlsym(h, "atspi_v1_open"),
        .update = dlsym(h, "atspi_v1_update"),
        .action = dlsym(h, "atspi_v1_action"),
        .close = dlsym(h, "atspi_v1_close"),
    };
    if (!loaded.open || !loaded.update || !loaded.action || !loaded.close) {
        dlclose(h);
        return 0;
    }
    bridge = loaded;
    return 1;
}
uint64_t blood_atspi_open(const char *name, uint64_t size) {
    if (current || generation == UINT64_MAX || !load_bridge() || !bridge.open(name, size)) return 0;
    current = ++generation;
    return current;
}
void blood_atspi_update(uint64_t owner, const void *nodes, uint64_t count, const char *text,
                         uint64_t size, uint64_t focus, uint32_t active, uint32_t head, uint32_t anchor) {
    if (owner && owner == current) bridge.update(nodes, count, text, size, focus, active, head, anchor);
}
uint64_t blood_atspi_action(uint64_t owner, uint32_t event) {
    return owner && owner == current ? bridge.action(event) : 0;
}
void blood_atspi_close(uint64_t owner) {
    if (owner && owner == current) {
        bridge.close();
        current = 0;
    }
}
