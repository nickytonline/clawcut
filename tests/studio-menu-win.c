// A real Win32 window and HMENU. Substitute just the Blood host lookup.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include "../blood/studio/menu_win.c"

static HWND editor;
void *blood_win_hwnd_for_host(uint64_t host) { return host == 1 ? editor : NULL; }

static int entered;
static int select_last;
static UINT highlighted;

static void dispatch_pending(void) {
    MSG msg;
    while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&msg);
}

static LRESULT CALLBACK host_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_TIMER) abort();
    if (msg == WM_MENUSELECT && lp && !(HIWORD(wp) & MF_POPUP)) {
        highlighted = LOWORD(wp);
        if (select_last && highlighted == GetMenuItemID((HMENU)lp, 2)) {
            select_last = 0;
            assert(PostMessageW(hwnd, WM_KEYDOWN, VK_RETURN, 1));
        }
    }
    // The pinned host suppresses menu handling, including the nested
    // SC_KEYMENU sent by DefWindowProcW on Alt+F.
    if (msg == WM_SYSCHAR || (msg == WM_SYSCOMMAND && (wp & 0xfff0u) == SC_KEYMENU)) return 0;
    if (msg == WM_ENTERMENULOOP) {
        entered++;
        if (!select_last) {
            PostMessageW(hwnd, WM_KEYDOWN, VK_ESCAPE, 1);
            PostMessageW(hwnd, WM_KEYDOWN, VK_ESCAPE, 1);
        }
    }
    if (msg == WM_INITMENUPOPUP && select_last) {
        assert((HMENU)wp == GetSubMenu(GetMenu(hwnd), 0));
        // Windows leaves the highlight on the first command for VK_END.
        // Up wraps to the last command, as in the installed-editor probe.
        assert(PostMessageW(hwnd, WM_KEYDOWN, VK_UP, 1));
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void items(void) {
    const uint8_t save[] = "Save\tCtrl+S";
    const uint8_t open[] = "Open project\xe2\x80\xa6\tCtrl+O";
    const uint8_t logs[] = "Project logs\tCtrl+Shift+L";
    assert(clawcut_menu_add(1, 0, 0, save, sizeof save - 1));
    assert(clawcut_menu_add(2, 1, 0, logs, sizeof logs - 1));
    assert(clawcut_menu_add(3, 0, 1, open, sizeof open - 1));
    assert(!clawcut_menu_add(5, 0, 0, save, sizeof save - 1));
    assert(!clawcut_menu_add(4, 3, 0, save, sizeof save - 1));
    assert(!clawcut_menu_add(4, 0, 0, save, sizeof save));
}

int main(void) {
    WNDCLASSW wc = { .lpfnWndProc = host_proc, .hInstance = GetModuleHandleW(NULL),
                     .lpszClassName = L"ClawcutMenuTest" };
    assert(RegisterClassW(&wc));
    editor = CreateWindowExW(0, wc.lpszClassName, L"Clawcut menu test", WS_OVERLAPPEDWINDOW,
                             50, 50, 400, 300, NULL, NULL, wc.hInstance, NULL);
    assert(editor && !GetMenu(editor));
    items();
    clawcut_menu_attach(0);
    assert(!GetMenu(editor));
    HMENU existing = CreateMenu();
    assert(SetMenu(editor, existing));
    items();
    clawcut_menu_attach(1);
    assert(GetMenu(editor) == existing);
    assert(SetMenu(editor, NULL));
    DestroyMenu(existing);
    RECT before, after;
    assert(GetClientRect(editor, &before));
    items();
    clawcut_menu_attach(1);
    assert(GetClientRect(editor, &after) && before.bottom == after.bottom);
    HMENU bar = GetMenu(editor);
    assert(bar && GetMenuItemCount(bar) == 2);
    HMENU file = GetSubMenu(bar, 0);
    HMENU view = GetSubMenu(bar, 1);
    assert(GetMenuItemCount(file) == 3);
    UINT save = GetMenuItemID(file, 0);
    UINT open = GetMenuItemID(file, 2);
    UINT logs = GetMenuItemID(view, 0);
    assert(save != open && save != logs && open != logs);
    WCHAR title[64];
    assert(GetMenuStringW(file, 2, title, 64, MF_BYPOSITION) > 0);
    assert(wcscmp(title, L"Open project\u2026\tCtrl+O") == 0);
    clawcut_menu_enable(7);
    SendMessageW(editor, WM_COMMAND, save, 0);
    assert(!clawcut_menu_take());
    ShowWindow(editor, SW_SHOWNOACTIVATE);
    SetActiveWindow(editor);
    assert(GetActiveWindow() == editor);
    assert(SetTimer(editor, 1, 5000, NULL));
    SendMessageW(editor, WM_SYSCHAR, 'f', 1L << 29);
    dispatch_pending();
    assert(entered == 1 && !clawcut_menu_take());
    // Exercise the actual notification Windows emits when tracking ends.
    select_last = 1;
    SendMessageW(editor, WM_SYSCHAR, 'f', 1L << 29);
    dispatch_pending();
    fprintf(stderr, "Menu loops: %d, last selection: %u, expected: %u, active: %d, phase: %d\n",
            entered, highlighted, open, GetActiveWindow() == editor, menu.phase);
    assert(entered == 2 && highlighted == open);
    assert(clawcut_menu_take() == 3);
    KillTimer(editor, 1);
    SendMessageW(editor, WM_COMMAND, save, (LPARAM)editor);
    SendMessageW(editor, WM_COMMAND, MAKEWPARAM(save, 1), 0);
    SendMessageW(editor, WM_COMMAND, IDOK, 0);
    assert(!clawcut_menu_take());
    SendMessageW(editor, WM_COMMAND, save, 0);
    SendMessageW(editor, WM_COMMAND, logs, 0);
    assert(clawcut_menu_take() == 1 && !clawcut_menu_take());
    clawcut_menu_enable(2);
    assert(GetMenuState(file, 0, MF_BYPOSITION) & MF_GRAYED);
    assert(!(GetMenuState(view, 0, MF_BYPOSITION) & MF_GRAYED));
    SendMessageW(editor, WM_COMMAND, save, 0);
    SendMessageW(editor, WM_COMMAND, FirstCommand + 3, 0);
    assert(!clawcut_menu_take());
    SendMessageW(editor, WM_COMMAND, logs, 0);
    assert(clawcut_menu_take() == 2);
    SendMessageW(editor, WM_COMMAND, logs, 0);
    SendMessageW(editor, WM_KILLFOCUS, 0, 0);
    assert(!clawcut_menu_take());
    SendMessageW(editor, WM_COMMAND, logs, 0);
    clawcut_menu_enable(0);
    assert(!clawcut_menu_take());
    clawcut_menu_remove();
    assert(!GetMenu(editor) && !IsMenu(bar));
    items();
    clawcut_menu_attach(1);
    clawcut_menu_enable(7);
    SendMessageW(editor, WM_COMMAND, GetMenuItemID(GetSubMenu(GetMenu(editor), 0), 2), 0);
    assert(clawcut_menu_take() == 3);
    DestroyWindow(editor);
    assert(!clawcut_menu_take() && menu.phase == Detached);
    clawcut_menu_remove();
    return 0;
}
