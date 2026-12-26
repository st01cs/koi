#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

int main(int argc, char **argv) {
    uid_t uid;
    gid_t gid;
    pid_t pid;
    socklen_t len = sizeof(pid);
    if (argc != 3 || getpeereid(3, &uid, &gid) || uid != getuid() ||
        getsockopt(3, SOL_LOCAL, LOCAL_PEERPID, &pid, &len) || len != sizeof(pid)) return 1;
    char process[PROC_PIDPATHINFO_MAXSIZE], expected[PATH_MAX];
    if (proc_pidpath(pid, process, sizeof(process)) <= 0) return 1;
    for (int i = 1; i < argc; ++i) {
        if (realpath(argv[i], expected) && strcmp(process, expected) == 0) {
            puts(i == 1 ? "gui" : "cli");
            return 0;
        }
    }
    return 1;
}
