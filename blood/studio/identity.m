#import <AppKit/AppKit.h>

// The bundle launches a second executable. Give that process the same Dock
// artwork when it runs from the app bundle or directly from the checkout.
void clawcut_window_identity(const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        NSImage *icon = [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:length]];
        if (icon) NSApp.applicationIconImage = icon;
    }
}

// The editor can override its own window appearance. Read the application
// appearance so switching back to Use system follows the desktop again.
int32_t clawcut_system_dark(void) {
    @autoreleasepool {
        NSAppearanceName match = [NSApp.effectiveAppearance
            bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
        return [match isEqualToString:NSAppearanceNameDarkAqua];
    }
}
