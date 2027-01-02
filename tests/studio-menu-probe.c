// Run against the relocated editor on Windows. Only address the window
// belonging to the disposable project launched by studio_smoke.py.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static HWND editor;

static BOOL CALLBACK find_window(HWND hwnd, LPARAM pid) {
    DWORD owner = 0;
    GetWindowThreadProcessId(hwnd, &owner);
    if (owner != (DWORD)pid || !IsWindowVisible(hwnd) || !GetMenu(hwnd)) return TRUE;
    editor = hwnd;
    return FALSE;
}

static void press(UINT key) {
    LPARAM scan = (LPARAM)MapVirtualKeyW(key, MAPVK_VK_TO_VSC) << 16;
    assert(PostMessageW(editor, WM_KEYDOWN, key, scan | 1));
    assert(PostMessageW(editor, WM_KEYUP, key, scan | (LPARAM)0xc0000001u));
}

// A visible window can still be inactive when started from a console.
// Check the owning thread's input queue before posting navigation keys.
static void wait_for_menu(DWORD thread, int open) {
    ULONGLONG deadline = GetTickCount64() + 2000;
    GUITHREADINFO info = { .cbSize = sizeof info };
    do {
        assert(GetGUIThreadInfo(thread, &info));
        if (info.hwndActive == editor && !!(info.flags & GUI_INMENUMODE) == open) {
            if (!open || info.hwndMenuOwner == editor) return;
        }
        Sleep(10);
    } while (GetTickCount64() < deadline);
    fprintf(stderr, "Expected menu open=%d, active=%d, focus=%d, menu owner=%d, flags=%lu\n",
            open, info.hwndActive == editor, info.hwndFocus == editor,
            info.hwndMenuOwner == editor, info.flags);
    PostMessageW(editor, WM_CANCELMODE, 0, 0);
    exit(1);
}

int main(int argc, char **argv) {
    assert(argc == 3);
    DWORD pid = strtoul(argv[1], NULL, 10);
    assert(pid);
    EnumWindows(find_window, (LPARAM)pid);
    assert(editor);
    DWORD thread = GetWindowThreadProcessId(editor, NULL);
    assert(thread);
    GUITHREADINFO info = { .cbSize = sizeof info };
    assert(GetGUIThreadInfo(thread, &info));
    if (info.hwndActive != editor) SetForegroundWindow(editor);
    wait_for_menu(thread, 0);
    if (!strcmp(argv[2], "export")) {
        // Up wraps from the first command to Export. VK_END leaves the
        // first command highlighted in the native Windows menu loop.
        assert(PostMessageW(editor, WM_SYSCHAR, 'f', (1L << 29) | 1));
        wait_for_menu(thread, 1);
        press(VK_UP);
        press(VK_RETURN);
        wait_for_menu(thread, 0);
    } else {
        assert(!strcmp(argv[2], "cancel"));
        press(VK_ESCAPE);
    }
    return 0;
}
