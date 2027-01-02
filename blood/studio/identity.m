#import <AppKit/AppKit.h>

// The development window runs as a standalone executable outside an app bundle.
void clawcut_window_identity(const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        NSImage *icon = [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:length]];
        if (icon) NSApp.applicationIconImage = icon;
    }
}
