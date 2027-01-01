#import <AppKit/AppKit.h>

// The bundle launches a second executable. Give that process the same Dock
// artwork when it runs from the app bundle or directly from the checkout.
void clawcut_window_identity(const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        NSImage *logo = [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:length]];
        if (!logo) return;
        NSImage *icon = [[NSImage alloc] initWithSize:NSMakeSize(512, 512)];
        [icon lockFocus];
        [logo drawInRect:NSMakeRect(36, 104.75, 440, 302.5)];
        [icon unlockFocus];
        NSApp.applicationIconImage = icon;
    }
}
