#include <Security/Security.h>
#include <mach/message.h>
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

// Bind the socket to the original process incarnation, not just its recyclable PID.
// This short-lived helper never returns signing metadata to either client.
static int signed_peer(const char *path) {
    audit_token_t token;
    socklen_t len = sizeof(token);
    if (getsockopt(3, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &len) || len != sizeof(token)) return 0;
    CFDataRef audit = CFDataCreate(NULL, (const UInt8 *)&token, len);
    if (!audit) return 0;
    CFDictionaryRef attrs = CFDictionaryCreate(NULL, (const void **)&kSecGuestAttributeAudit,
        (const void **)&audit, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    SecCodeRef guest, self;
    SecStaticCodeRef expected;
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, strlen(path), false);
    CFDictionaryRef actualInfo, expectedInfo, selfInfo;
    if (!attrs || !url || SecCodeCopyGuestWithAttributes(NULL, attrs, 0, &guest) ||
        SecCodeCheckValidity(guest, 0, NULL) || SecCodeCopySelf(0, &self) ||
        SecStaticCodeCreateWithPath(url, 0, &expected) ||
        SecCodeCopySigningInformation((SecStaticCodeRef)guest, kSecCSSigningInformation, &actualInfo) ||
        SecCodeCopySigningInformation(expected, 0, &expectedInfo) ||
        SecCodeCopySigningInformation((SecStaticCodeRef)self, kSecCSSigningInformation, &selfInfo)) return 0;
    CFTypeRef actual = CFDictionaryGetValue(actualInfo, kSecCodeInfoUnique);
    CFTypeRef pinned = CFDictionaryGetValue(expectedInfo, kSecCodeInfoUnique);
    CFTypeRef team = CFDictionaryGetValue(selfInfo, kSecCodeInfoTeamIdentifier);
    CFTypeRef guestTeam = CFDictionaryGetValue(actualInfo, kSecCodeInfoTeamIdentifier);
    return actual && pinned && CFEqual(actual, pinned) && (!team || (guestTeam && CFEqual(team, guestTeam)));
}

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
        if (realpath(argv[i], expected) && strcmp(process, expected) == 0 && signed_peer(expected)) {
            puts(i == 1 ? "gui" : "cli");
            return 0;
        }
    }
    return 1;
}
