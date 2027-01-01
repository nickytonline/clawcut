// Run against the relocated editor on Windows. Only address the window
// belonging to the disposable project launched by studio_smoke.py.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <assert.h>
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

int main(int argc, char **argv) {
    assert(argc == 3);
    DWORD pid = strtoul(argv[1], NULL, 10);
    assert(pid);
    EnumWindows(find_window, (LPARAM)pid);
    assert(editor);
    if (!strcmp(argv[2], "export")) {
        // Alt+F, End, Return selects the last item of the native File menu.
        assert(PostMessageW(editor, WM_SYSCHAR, 'f', (1L << 29) | 1));
        press(VK_END);
        press(VK_RETURN);
    } else {
        assert(!strcmp(argv[2], "cancel"));
        press(VK_ESCAPE);
    }
    return 0;
}
