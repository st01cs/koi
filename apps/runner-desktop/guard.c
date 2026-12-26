// A detached group leader. Only signal our own group, never a PID read from disk.
#include <sys/event.h>
#include <sys/wait.h>
#include <signal.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 3 || getpgrp() != getpid() || argv[2][0] != '/') return 125;
    pid_t owner = atoi(argv[1]);
    if (owner <= 1 || getppid() != owner) return 125;
    int queue = kqueue();
    struct kevent event;
    EV_SET(&event, owner, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
    if (queue < 0 || kevent(queue, &event, 1, NULL, 0, NULL) || getppid() != owner) return 125;
    // The service only writes the gate after recording our group durably.
    char gate;
    if (read(STDIN_FILENO, &gate, 1) != 1 || gate != '1' || getppid() != owner) return 125;
    pid_t child = fork();
    if (child < 0) return 125;
    if (!child) {
        close(queue);
        execv(argv[2], &argv[2]);
        _exit(126);
    }
    close(0); close(1); close(2);
    for (;;) {
        int status;
        pid_t ended = waitpid(child, &status, WNOHANG);
        if (ended == child && getppid() == owner)
            return WIFEXITED(status) ? WEXITSTATUS(status) : 125;
        struct timespec tick = {0, 100000000};
        if (ended < 0 || kevent(queue, NULL, 0, &event, 1, &tick) != 0 || getppid() != owner) {
            kill(0, SIGKILL);
            return 125;
        }
    }
}
