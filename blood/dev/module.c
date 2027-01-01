// The development executable owns the window and exports the Blood runtime.
// Calls only happen on the UI thread, between turns of the event loop.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#ifndef _WIN32
#include <dlfcn.h>
#endif

typedef uint64_t (*Frame)(uint64_t);
static Frame current;

uint64_t clawcut_active(void) { return current != NULL; }
uint64_t clawcut_step(uint64_t state) { return current(state); }

// Try the first turn before publishing the module. An incompatible hot box
// returns zero without taking ownership. Previous generations may still own
// string literals, so keep accepted images mapped until the host restarts.
uint64_t clawcut_reload(const uint8_t *path, size_t length, uint64_t state) {
#ifdef _WIN32
    return 0;
#else
    char name[4096];
    if (!length || length >= sizeof(name) || memchr(path, 0, length)) return 0;
    memcpy(name, path, length);
    name[length] = 0;
    void *module = dlopen(name, RTLD_NOW | RTLD_LOCAL);
    Frame next = module ? (Frame)dlsym(module, "clawcut_frame") : NULL;
    if (!next) fprintf(stderr, "Could not load the editor frame: %s\n", dlerror());
    uint64_t code = next ? next(state) : 0;
    if (code) current = next;
    else if (module) dlclose(module);
    return code;
#endif
}
