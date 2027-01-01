// Exercise AppKit without taking focus from a running editor. Only window
// activation and the Blood host handle are doubles; NSMenu dispatch is real.
#import <AppKit/AppKit.h>
#include <assert.h>
#include "../blood/studio/menu.m"

@interface MenuTestApp : NSApplication
@property(nonatomic) NSWindow *focused;
@end
@implementation MenuTestApp
- (BOOL)isActive { return YES; }
- (NSWindow *)keyWindow { return self.focused; }
@end

@interface MenuTestWindow : NSWindow
@end
@implementation MenuTestWindow
- (BOOL)isVisible { return YES; }
@end

static NSWindow *editor;
void *blood_mac_nswindow(uint64_t host) {
    return host == 1 ? (__bridge void *)editor : NULL;
}

static NSEvent *chord(NSString *key, BOOL shift) {
    return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
        modifierFlags:NSEventModifierFlagCommand | (shift ? NSEventModifierFlagShift : 0)
        timestamp:0 windowNumber:editor.windowNumber context:nil characters:key
        charactersIgnoringModifiers:key isARepeat:NO keyCode:shift ? 37 : 1];
}

int main(void) {
    @autoreleasepool {
        MenuTestApp *app = (MenuTestApp *)[MenuTestApp sharedApplication];
        editor = [[MenuTestWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 200)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
        NSMenu *bar = [NSMenu new];
        app.mainMenu = bar;
        // Blood's stock parent items have no title.
        for (NSString *name in @[@"App", @"Edit", @"View", @"Window"]) {
            NSMenuItem *top = [NSMenuItem new];
            [bar addItem:top];
            top.submenu = [[NSMenu alloc] initWithTitle:name];
        }
        NSMenu *view = [bar itemAtIndex:2].submenu;
        NSMenuItem *full = [view addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"];
        const uint8_t labels[] =
            "[{\"group\":\"File\",\"title\":\"Save\",\"key\":\"s\",\"shift\":false,\"divider\":false},"
            "{\"group\":\"View\",\"title\":\"Project logs\",\"key\":\"l\",\"shift\":true,\"divider\":false}]";
        clawcut_menu_install(1, labels, sizeof(labels)-1);
        assert(bar.numberOfItems == 5 && [bar itemAtIndex:3].submenu == view);
        assert(view.numberOfItems == 3 && [view itemAtIndex:1].isSeparatorItem);
        NSMenu *file = [bar itemAtIndex:1].submenu;
        NSMenuItem *save = [file itemAtIndex:0];
        clawcut_menu_enable(3);
        [file update];
        assert(!save.enabled);
        app.focused = editor;
        [file update];
        assert(save.enabled);
        [file performActionForItemAtIndex:0];
        assert(clawcut_menu_take() == 1 && clawcut_menu_take() == 0);
        assert([file performKeyEquivalent:chord(@"s", NO)]);
        assert(clawcut_menu_take() == 1);
        assert([view performKeyEquivalent:chord(@"L", YES)]);
        assert(clawcut_menu_take() == 2);
        clawcut_menu_enable(2);
        [file update];
        assert(!save.enabled);
        [file performActionForItemAtIndex:0];
        assert(clawcut_menu_take() == 0);
        clawcut_menu_enable(3);
        [file update];
        [file performActionForItemAtIndex:0];
        [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidResignKeyNotification object:editor];
        assert(clawcut_menu_take() == 0);
        [file performActionForItemAtIndex:0];
        clawcut_menu_install(1, labels, sizeof(labels)-1);
        assert(clawcut_menu_take() == 0 && save.menu == nil && bar.numberOfItems == 5);
        clawcut_menu_remove();
        assert(bar.numberOfItems == 4 && view.numberOfItems == 1 && [view itemAtIndex:0] == full);
        clawcut_menu_install(0, labels, sizeof(labels)-1);
        assert(bar.numberOfItems == 4);
    }
}
