// Launch Services supplies neither a useful cwd nor a developer's PATH.
// Keep the broker as the main process. It owns the picker, session and window.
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

        char **args = calloc(argc + 4, sizeof(char *));
        if (!args) return 1;
        args[0] = (char *)python.fileSystemRepresentation;
        args[1] = "-B";
        args[2] = "-m";
        args[3] = "backend.studio";
        for (int i = 1; i < argc; i++) args[i + 3] = argv[i];
        execv(args[0], args);
        perror("Cannot launch Clawcut Blood");
        return 1;
    }
}
