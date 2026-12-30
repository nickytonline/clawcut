// Launch Services supplies neither a useful cwd nor a developer's PATH.
// Blood owns the window and resolves the media worker relative to itself.
#import <Foundation/Foundation.h>
#include <unistd.h>

int main(int argc, char **argv) {
    @autoreleasepool {
        NSString *resources = NSBundle.mainBundle.resourcePath;
        NSString *bin = [resources stringByAppendingPathComponent:@"bin"];
        NSString *python = [bin stringByAppendingPathComponent:@"python3"];
        if (!python || [bin containsString:@":"]) return 1;

        NSMutableArray *paths = [NSMutableArray arrayWithObjects:bin, @"/usr/bin", @"/bin",
                                  @"/usr/sbin", @"/sbin", nil];
        // Explicitly installed optional tools (OpenShell, Docker, Whisper).
        for (NSString *path in [NSProcessInfo.processInfo.environment[@"PATH"] componentsSeparatedByString:@":"]) {
            if (path.isAbsolutePath && ![paths containsObject:path]) [paths addObject:path];
        }
        unsetenv("NODE_OPTIONS");
        unsetenv("NODE_PATH");
        unsetenv("PYTHONHOME");
        unsetenv("PYTHONPATH");
        unsetenv("TCLLIBPATH");
        if (setenv("PATH", [paths componentsJoinedByString:@":"].fileSystemRepresentation, 1) ||
            setenv("CLAWCUT_PYTHON", python.fileSystemRepresentation, 1) ||
            setenv("PYTHONDONTWRITEBYTECODE", "1", 1) ||
            setenv("TCL_LIBRARY", [resources stringByAppendingPathComponent:@"lib/tcl9.0"].fileSystemRepresentation, 1) ||
            setenv("TK_LIBRARY", [resources stringByAppendingPathComponent:@"lib/tk9.0"].fileSystemRepresentation, 1)) return 1;

        argv[0] = (char *)[resources stringByAppendingPathComponent:@"app/out/clawcut-native"].fileSystemRepresentation;
        execv(argv[0], argv);
        perror("Cannot launch Clawcut Blood");
        return 1;
    }
}
