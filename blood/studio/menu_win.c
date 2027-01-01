#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
#include <stdint.h>
#include <string.h>

// ui/win/ui_win.h returns NULL for a headless surface. Blood owns the HWND
// and pumps its messages on this thread, including during native menu tracking.
extern void *blood_win_hwnd_for_host(uint64_t host);

// Build off-window, attach once, then deliver at most one selection when
// the pump returns. Losing focus cancels a selection. Detach on project close.
enum MenuPhase { Detached, Building, Ready, Pending };
// Keep native command IDs out of the range of standard dialog commands.
enum { FirstCommand = 0x4300, MaxCommands = 32 };
static struct {
    enum MenuPhase phase;
    HWND window;
    HMENU bar, groups[3];
    HMENU owners[MaxCommands];
    uint32_t count, enabled, pending;
} menu;

static int active(HWND window) {
    return window && window == menu.window && GetActiveWindow() == window &&
        IsWindowVisible(window) && IsWindowEnabled(window) && GetMenu(window) == menu.bar;
}

static int allowed(uint32_t tag) {
    return tag && tag <= menu.count && (menu.enabled & (1u << (tag - 1)));
}

static int mnemonic(WPARAM key) {
    return key == 'f' || key == 'F' || key == 'v' || key == 'V' || key == 'h' || key == 'H';
}

static LRESULT CALLBACK menu_proc(HWND window, UINT msg, WPARAM wp, LPARAM lp,
                                  UINT_PTR id, DWORD_PTR data) {
    (void)data;
    if (msg == WM_NCDESTROY) {
        RemoveWindowSubclass(window, menu_proc, id);
        // Windows destroys the attached menu with its window.
        if (window == menu.window) memset(&menu, 0, sizeof menu);
    } else if (msg == WM_KILLFOCUS || (msg == WM_ACTIVATE && LOWORD(wp) == WA_INACTIVE)) {
        if (menu.phase == Pending) menu.phase = Ready;
    } else if (msg == WM_COMMAND && !lp && !HIWORD(wp) &&
               LOWORD(wp) >= FirstCommand && LOWORD(wp) < FirstCommand + menu.count) {
        // Native menus send WM_COMMAND with no control HWND or accelerator
        // flag. Match the ID against the original popup before queuing it.
        uint32_t index = LOWORD(wp) - FirstCommand;
        if (menu.phase == Ready && active(window) && allowed(index + 1) &&
            !(GetMenuState(menu.owners[index], LOWORD(wp), MF_BYCOMMAND) & (MF_DISABLED | MF_GRAYED))) {
            menu.phase = Pending;
            menu.pending = index + 1;
        }
        return 0;
    } else if (((msg == WM_SYSCHAR && (lp & (1L << 29)) && mnemonic(wp)) ||
                ((msg == WM_KEYDOWN || msg == WM_KEYUP) && wp == VK_F10) ||
                (msg == WM_SYSCOMMAND && (wp & 0xfff0u) == SC_KEYMENU &&
                 (!lp || mnemonic((WPARAM)lp)))) &&
               active(window) && !(GetKeyState(VK_CONTROL) & 0x8000) && !(GetKeyState(VK_SHIFT) & 0x8000)) {
        // Blood handles a menu-less host. DefWindowProc also sends SC_KEYMENU
        // back through this subclass when processing WM_SYSCHAR or F10.
        // Leave AltGr, Alt+Space, Shift+F10 and all Ctrl chords with Blood.
        return DefWindowProcW(window, msg, wp, lp);
    }
    return DefSubclassProc(window, msg, wp, lp);
}

void clawcut_menu_remove(void) {
    if (menu.window) {
        RemoveWindowSubclass(menu.window, menu_proc, 1);
        if (GetMenu(menu.window) == menu.bar) SetMenu(menu.window, NULL);
    }
    if (menu.bar) DestroyMenu(menu.bar);
    memset(&menu, 0, sizeof menu);
}

int32_t clawcut_menu_add(uint32_t tag, uint32_t group, uint32_t divider,
                         const uint8_t *bytes, size_t length) {
    static const WCHAR *names[] = { L"&File", L"&View", L"&Help" };
    if (menu.phase != Detached && menu.phase != Building) return 0;
    if (tag != menu.count + 1 || tag > MaxCommands || group >= 3 || !bytes || !length ||
        length > 512 || memchr(bytes, 0, length)) return 0;
    WCHAR title[513];
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)bytes,
                                (int)length, title, 512);
    if (!n) return 0;
    title[n] = 0;
    if (menu.phase == Detached) {
        menu.bar = CreateMenu();
        if (!menu.bar) return 0;
        menu.phase = Building;
    }
    HMENU popup = menu.groups[group];
    if (!popup) {
        popup = CreatePopupMenu();
        if (!popup) return 0;
        if (!AppendMenuW(menu.bar, MF_POPUP, (UINT_PTR)popup, names[group])) {
            DestroyMenu(popup);
            return 0;
        }
        menu.groups[group] = popup;
    } else if (divider && !AppendMenuW(popup, MF_SEPARATOR, 0, NULL)) return 0;
    if (!AppendMenuW(popup, MF_STRING | MF_GRAYED, FirstCommand + menu.count, title)) return 0;
    menu.owners[menu.count] = popup;
    menu.count++;
    return 1;
}

void clawcut_menu_attach(uint64_t host) {
    if (menu.phase != Building) return;
    HWND window = blood_win_hwnd_for_host(host);
    if (!window || GetMenu(window) || !SetWindowSubclass(window, menu_proc, 1, 0)) {
        clawcut_menu_remove();
        return;
    }
    menu.window = window;
    RECT before, after, outer;
    int resize = !IsZoomed(window) && !IsIconic(window) &&
        GetClientRect(window, &before) && GetWindowRect(window, &outer);
    if (!SetMenu(window, menu.bar)) {
        clawcut_menu_remove();
        return;
    }
    menu.phase = Ready;
    // Blood sized the standard window without a menu. Retain that drawing
    // area when space permits, including on displays with non-default DPI.
    if (resize && GetClientRect(window, &after) && before.bottom > after.bottom) {
        MONITORINFO monitor = { .cbSize = sizeof monitor };
        if (!GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &monitor)) return;
        LONG height = outer.bottom - outer.top + before.bottom - after.bottom;
        if (height > monitor.rcWork.bottom - monitor.rcWork.top) return;
        LONG top = outer.top;
        if (top + height > monitor.rcWork.bottom) top = monitor.rcWork.bottom - height;
        SetWindowPos(window, NULL, outer.left, top, outer.right - outer.left, height,
                     SWP_NOACTIVATE | SWP_NOZORDER);
    }
}

void clawcut_menu_enable(uint32_t mask) {
    if (menu.phase != Ready && menu.phase != Pending) return;
    if (mask == menu.enabled) return;
    menu.enabled = mask;
    for (uint32_t i = 0; i < menu.count; ++i)
        EnableMenuItem(menu.owners[i], FirstCommand + i, MF_BYCOMMAND | (allowed(i + 1) ? MF_ENABLED : MF_GRAYED));
}

uint32_t clawcut_menu_take(void) {
    if (menu.phase != Pending) return 0;
    menu.phase = Ready;
    return active(menu.window) && allowed(menu.pending) ? menu.pending : 0;
}
