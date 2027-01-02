// Platform bridge only. The Blood worker chooses the operation, validates
// the result and owns all project and export destinations.
#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <fcntl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

// Ask File Provider to materialize only the selected skill. Keep this
// opt-in local to the short-lived picker, away from the editor and Agent.
static void downloadSkill(NSURL *url) {
    struct stat info;
    if (lstat(url.fileSystemRepresentation, &info)) return;
    if (S_ISDIR(info.st_mode)) {
        NSArray *children = [NSFileManager.defaultManager contentsOfDirectoryAtURL:url
            includingPropertiesForKeys:nil options:NSDirectoryEnumerationSkipsHiddenFiles error:nil];
        for (NSURL *child in children) downloadSkill(child);
    } else if (S_ISREG(info.st_mode) && (info.st_flags & SF_DATALESS)) {
        int fd = open(url.fileSystemRepresentation, O_RDONLY | O_NONBLOCK | O_NOFOLLOW_ANY);
        if (fd < 0) return;
        char first;
        (void)read(fd, &first, 1);
        close(fd);
    }
}

static NSColor *color(NSString *hex, NSColor *fallback) {
    unsigned rgb;
    if (hex.length != 7 || ![hex hasPrefix:@"#"] ||
        ![[NSScanner scannerWithString:[hex substringFromIndex:1]] scanHexInt:&rgb]) return fallback;
    return [NSColor colorWithSRGBRed:(rgb >> 16)/255.0 green:((rgb >> 8)&255)/255.0
                               blue:(rgb&255)/255.0 alpha:1];
}

static NSAttributedString *label(NSString *text, NSDictionary *style, CGFloat size, BOOL sub) {
    NSString *family = style ? style[@"family"] : @"Arial";
    NSString *weight = sub ? @"Regular" : style ? style[@"weight"] : @"Bold";
    BOOL bold = [weight isEqual:@"Bold"], semi = [weight isEqual:@"Semibold"];
    NSFontManager *manager = NSFontManager.sharedFontManager;
    NSFontTraitMask traits = [style[@"italic"] boolValue] ? NSItalicFontMask : 0;
    NSFont *font = [manager fontWithFamily:family traits:traits | (bold ? NSBoldFontMask : 0)
                                   weight:bold ? 9 : semi ? 8 : 5 size:size];
    if (!font || [family isEqual:@"System"]) {
        font = [NSFont systemFontOfSize:size weight:bold ? NSFontWeightBold : semi ? NSFontWeightSemibold : NSFontWeightRegular];
        if (traits) font = [manager convertFont:font toHaveTrait:traits];
    }
    NSMutableParagraphStyle *paragraph = [NSMutableParagraphStyle new];
    paragraph.alignment = NSTextAlignmentCenter;
    paragraph.lineSpacing = round(size * .16);
    return [[NSAttributedString alloc] initWithString:text attributes:@{
        NSFontAttributeName:font, NSParagraphStyleAttributeName:paragraph,
        NSForegroundColorAttributeName:color(style[sub ? @"subtitleColor" : @"color"], NSColor.whiteColor)
    }];
}

// Layout in design units so wraps do not move between preview and export.
static int card(NSDictionary *data) {
    NSInteger w = [data[@"width"] integerValue], h = [data[@"height"] integerValue];
    if (MIN(w,h) < 1 || MAX(w,h) > 3840) return 2;
    NSDictionary *clip = data[@"clip"], *style = clip[@"cardStyle"];
    NSString *title = clip[@"card"], *sub = clip[@"subtitle"];
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
        pixelsWide:w pixelsHigh:h bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    if (!bitmap) return 1;
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
    [color(style[@"background"], color(@"#151824", nil)) setFill];
    NSRectFill(NSMakeRect(0,0,w,h));
    CGFloat scale = MIN(w,h)/1080.0;
    CGContextScaleCTM(NSGraphicsContext.currentContext.CGContext, scale, scale);
    CGFloat width = w/scale, height = h/scale;
    NSSize bounds = NSMakeSize(.8*width, CGFLOAT_MAX);
    NSStringDrawingOptions options = NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading;
    CGFloat initial = MIN(512, MAX(1, style ? [style[@"size"] doubleValue] : 78));
    CGFloat size = initial;
    for (;;) {
        NSAttributedString *a = label(title, style, size, NO);
        NSAttributedString *b = sub.length ? label(sub, style, MAX(1, MIN(512, [style[@"subtitleSize"] doubleValue])*size/initial), YES) : nil;
        CGFloat top = ceil([a boundingRectWithSize:bounds options:options].size.height);
        CGFloat bottom = b ? ceil([b boundingRectWithSize:bounds options:options].size.height) : 0;
        CGFloat total = top + bottom + (b ? round(size*.54) : 0);
        if (total <= height*.84 || size <= 1) {
            CGFloat y = floor((height-total)/2);
            [a drawWithRect:NSMakeRect(.1*width, y+total-top, bounds.width, top) options:options];
            [b drawWithRect:NSMakeRect(.1*width, y, bounds.width, bottom) options:options];
            break;
        }
        size = MAX(1, MIN(size-1,floor(size*height*.84/total)));
    }
    [NSGraphicsContext restoreGraphicsState];
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return [png writeToFile:data[@"path"] atomically:YES] ? 0 : 1;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSData *input = [NSData dataWithContentsOfFile:@(argv[1])];
        if (!input || input.length > 1024*1024) return 2;
        NSDictionary *data = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
        NSString *op = data[@"op"];
        if ([op isEqual:@"card"]) return card(data);
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp activate];
        NSString *result = @"";
        if ([op isEqual:@"revealMovie"]) {
            if ([NSWorkspace.sharedWorkspace selectFile:data[@"message"] inFileViewerRootedAtPath:@""])
                result = @"yes";
        } else if ([op isEqual:@"downloadSkill"]) {
            if (setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS,
                              IOPOL_MATERIALIZE_DATALESS_FILES_ON)) return 1;
            downloadSkill([NSURL fileURLWithPath:data[@"message"]]);
            result = @"yes";
        } else if ([op isEqual:@"trashSkill"]) {
            NSURL *folder = [NSURL fileURLWithPath:data[@"message"] isDirectory:YES];
            if ([NSFileManager.defaultManager trashItemAtURL:folder resultingItemURL:nil error:nil])
                result = @"yes";
        } else if ([op isEqual:@"transcript"]) {
            NSOpenPanel *panel = NSOpenPanel.openPanel;
            panel.allowedContentTypes = @[UTTypePlainText];
            panel.message = @"Load timestamped text";
            if ([panel runModal] == NSModalResponseOK) result = panel.URL.path;
        } else if ([op isEqual:@"skill"]) {
            NSOpenPanel *panel = NSOpenPanel.openPanel;
            panel.canChooseFiles = YES;
            panel.canChooseDirectories = YES;
            panel.resolvesAliases = NO;
            panel.message = @"Choose a folder containing SKILL.md or a Markdown file";
            if ([panel runModal] == NSModalResponseOK) result = panel.URL.path;
        } else if ([op isEqual:@"confirm"]) {
            NSAlert *alert = [NSAlert new];
            alert.messageText = @"Export video";
            alert.informativeText = data[@"message"];
            [alert addButtonWithTitle:@"Cancel"];
            [alert addButtonWithTitle:@"Continue"];
            if ([alert runModal] == NSAlertSecondButtonReturn) result = @"yes";
        } else if ([op isEqual:@"save"]) {
            NSSavePanel *panel = NSSavePanel.savePanel;
            panel.title = @"Export video";
            panel.nameFieldStringValue = data[@"message"];
            if ([panel runModal] == NSModalResponseOK) result = panel.URL.path;
        } else if ([op isEqual:@"file"] || [op isEqual:@"new"] || [op isEqual:@"folder"] ||
                   [op isEqual:@"projects"] || [op isEqual:@"library"] || [op isEqual:@"logs"]) {
            NSOpenPanel *panel = NSOpenPanel.openPanel;
            panel.canChooseFiles = [op isEqual:@"file"];
            panel.canChooseDirectories = !panel.canChooseFiles;
            panel.canCreateDirectories = !panel.canChooseFiles && ![op isEqual:@"folder"];
            if (!panel.canChooseFiles && [data[@"message"] length])
                panel.directoryURL = [NSURL fileURLWithPath:data[@"message"] isDirectory:YES];
            if ([op isEqual:@"logs"]) panel.prompt = @"Choose folder";
            panel.message = [op isEqual:@"logs"] ? @"Choose a folder for the log export" :
                [op isEqual:@"library"] ? @"Choose an empty folder or a Clawcut global assets library" :
                [op isEqual:@"projects"] ? @"Choose the Clawcut projects folder" : panel.canChooseFiles ?
                @"Add media" : [op isEqual:@"new"] ? @"Choose an empty project folder" : @"Open project folder";
            if ([panel runModal] == NSModalResponseOK) result = panel.URL.path;
        } else return 2;
        NSData *reply = [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingFragmentsAllowed error:NULL];
        [NSFileHandle.fileHandleWithStandardOutput writeData:reply];
        return 0;
    }
}
