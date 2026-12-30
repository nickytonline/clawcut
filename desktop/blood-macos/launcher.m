// Launch Services supplies neither a useful cwd nor a developer's PATH.
// Blood owns the window and resolves the media worker relative to itself.
#import <Foundation/Foundation.h>
#include <unistd.h>

int main(int argc, char **argv) {
    @autoreleasepool {
        NSString *resources = NSBundle.mainBundle.resourcePath;
        NSString *bin = [resources stringByAppendingPathComponent:@"bin"];
        if (!bin || [bin containsString:@":"]) return 1;

        NSMutableArray *paths = [NSMutableArray arrayWithObjects:bin, @"/usr/bin", @"/bin",
                                  @"/usr/sbin", @"/sbin", nil];
        // Optional developer tools (OpenShell, Docker, Node, Whisper).
        for (NSString *path in [NSProcessInfo.processInfo.environment[@"PATH"] componentsSeparatedByString:@":"]) {
            if (path.isAbsolutePath && ![paths containsObject:path]) [paths addObject:path];
        }
        unsetenv("NODE_OPTIONS");
        unsetenv("NODE_PATH");
        unsetenv("PYTHONHOME");
        unsetenv("PYTHONPATH");
        unsetenv("CLAWCUT_PYTHON");
        if (setenv("PATH", [paths componentsJoinedByString:@":"].fileSystemRepresentation, 1)) return 1;

        argv[0] = (char *)[resources stringByAppendingPathComponent:@"app/out/clawcut-native"].fileSystemRepresentation;
        execv(argv[0], argv);
        perror("Cannot launch Clawcut Blood");
        return 1;
    }
}
