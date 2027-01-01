#import <AppKit/AppKit.h>

// Public C binding from ui/mac/ui_abi.h. A headless surface has no NSWindow.
extern void *blood_mac_nswindow(uint64_t host);

// One main window per project. AppKit can call targets from inside Blood's
// event pump, so never re-enter the editor. A menu is ready, has one pending
// selection until the pump returns, or is detached on project/window close.
@interface ClawcutMenu : NSObject <NSMenuItemValidation>
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) NSMutableArray<NSMenuItem *> *owned;
@property(nonatomic) uint32_t enabled;
@property(nonatomic) uint32_t pending;
@end

static ClawcutMenu *activeMenu;

@implementation ClawcutMenu
- (void)lostFocus:(NSNotification *)note {
    self.pending = 0;
}

- (BOOL)canDispatch {
    NSWindow *window = self.window;
    return self == activeMenu && window && NSApp.keyWindow == window && window.isVisible &&
        NSApp.isActive && !window.attachedSheet && !NSApp.modalWindow;
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
    return [self canDispatch] && !self.pending && item.target == self && item.menu &&
        item.tag > 0 && item.tag <= 32 && (self.enabled & (1u << (item.tag - 1)));
}

- (void)choose:(NSMenuItem *)sender {
    if ([self validateMenuItem:sender]) self.pending = (uint32_t)sender.tag;
}
@end

void clawcut_menu_remove(void) {
    @autoreleasepool {
        ClawcutMenu *previous = activeMenu;
        activeMenu = nil;
        if (!previous) return;
        [NSNotificationCenter.defaultCenter removeObserver:previous];
        for (NSMenuItem *item in previous.owned.reverseObjectEnumerator) {
            [item.menu removeItem:item];
        }
    }
}

void clawcut_menu_install(uint64_t host, const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        clawcut_menu_remove();
        NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
        NSMenu *bar = NSApp.mainMenu;
        if (!window || !bar || !bytes || !length || length > 16384) return;
        NSData *data = [NSData dataWithBytes:bytes length:length];
        NSArray *labels = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![labels isKindOfClass:NSArray.class] || !labels.count || labels.count > 32) return;
        for (NSDictionary *label in labels) {
            if (![label isKindOfClass:NSDictionary.class] ||
                ![@[@"File", @"View", @"Help"] containsObject:label[@"group"]] ||
                ![label[@"title"] isKindOfClass:NSString.class] || ![label[@"title"] length] ||
                ![label[@"key"] isKindOfClass:NSString.class] || [label[@"key"] length] > 1 ||
                ![label[@"divider"] isKindOfClass:NSNumber.class] ||
                ![label[@"shift"] isKindOfClass:NSNumber.class]) return;
        }
        ClawcutMenu *target = [ClawcutMenu new];
        target.window = window;
        target.owned = [NSMutableArray array];
        NSMutableDictionary<NSString *, NSMenu *> *groups = [NSMutableDictionary dictionary];
        NSInteger tag = 0;
        for (NSDictionary *label in labels) {
            NSString *group = label[@"group"];
            NSMenu *menu = groups[group];
            BOOL first = !menu;
            if (first) {
                // Blood leaves the parent item's title empty. The visible
                // name belongs to its submenu (including the stock View).
                for (NSMenuItem *top in bar.itemArray) {
                    if ([top.submenu.title isEqualToString:group]) { menu = top.submenu; break; }
                }
                if (!menu) {
                    NSMenuItem *top = [[NSMenuItem alloc] initWithTitle:group action:NULL keyEquivalent:@""];
                    top.submenu = menu = [[NSMenu alloc] initWithTitle:group];
                    NSInteger index = [group isEqual:@"File"] ? MIN(1, bar.numberOfItems) : bar.numberOfItems;
                    [bar insertItem:top atIndex:index];
                    [target.owned addObject:top];
                }
                groups[group] = menu;
            }
            if (menu.numberOfItems && (first || [label[@"divider"] boolValue])) {
                NSMenuItem *line = NSMenuItem.separatorItem;
                [menu addItem:line];
                [target.owned addObject:line];
            }
            NSString *key = label[@"key"];
            BOOL shift = [label[@"shift"] boolValue];
            NSMenuItem *item = [menu addItemWithTitle:label[@"title"] action:@selector(choose:)
                                        keyEquivalent:shift ? key.uppercaseString : key];
            item.target = target;
            item.tag = ++tag;
            if (shift)
                item.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
            [target.owned addObject:item];
        }
        [NSNotificationCenter.defaultCenter addObserver:target selector:@selector(lostFocus:)
            name:NSWindowDidResignKeyNotification object:window];
        [NSNotificationCenter.defaultCenter addObserver:target selector:@selector(lostFocus:)
            name:NSApplicationDidResignActiveNotification object:NSApp];
        activeMenu = target;
    }
}

void clawcut_menu_enable(uint32_t mask) {
    activeMenu.enabled = mask;
}

uint32_t clawcut_menu_take(void) {
    @autoreleasepool {
        uint32_t tag = activeMenu.pending;
        if (!tag) return 0;
        activeMenu.pending = 0;
        return [activeMenu canDispatch] && (activeMenu.enabled & (1u << (tag - 1))) ? tag : 0;
    }
}
