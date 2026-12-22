// Тест guard.c: повторяет цикл ожидания из gameoverlayrenderer.so (Vulkan, приём дескриптора кадра).
// Запуск — test.sh: с библиотекой в LD_PRELOAD должен пройти, без неё — зависнуть.
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

static int failures;

static void check(int ok, const char *what) {
  printf("%s %s\n", ok ? "ok  " : "FAIL", what);
  failures += !ok;
}

static long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000L + t.tv_nsec / 1000000;
}

static void connect_pair(const char *path, int *client, int *server) {
  struct sockaddr_un address = {.sun_family = AF_UNIX};
  strncpy(address.sun_path, path, sizeof address.sun_path - 1);
  unlink(path);
  int listener = socket(AF_UNIX, SOCK_STREAM, 0);
  if (bind(listener, (void *)&address, sizeof address) || listen(listener, 1)) exit(3);
  *client = socket(AF_UNIX, SOCK_STREAM, 0);
  if (connect(*client, (void *)&address, sizeof address)) exit(3);
  *server = accept(listener, NULL, NULL);
  close(listener);
}

static void send_handle(int fd, int handle) {
  char control[CMSG_SPACE(sizeof(int))] = {0};
  struct iovec iov = {&handle, sizeof handle};
  struct msghdr message = {
      .msg_iov = &iov, .msg_iovlen = 1, .msg_control = control, .msg_controllen = sizeof control};
  struct cmsghdr *header = CMSG_FIRSTHDR(&message);
  header->cmsg_level = SOL_SOCKET;
  header->cmsg_type = SCM_RIGHTS;
  header->cmsg_len = CMSG_LEN(sizeof(int));
  int out = 1;
  memcpy(CMSG_DATA(header), &out, sizeof out);
  if (sendmsg(fd, &message, 0) != sizeof handle) exit(3);
}

static int receive(int *fd, int *handle) {
  char control[32] = {0};
  struct iovec iov = {handle, sizeof *handle};
  struct msghdr message = {
      .msg_iov = &iov, .msg_iovlen = 1, .msg_control = control, .msg_controllen = sizeof control};
  if (*fd == -1) return 0;
  while (1) {
    ssize_t got = recvmsg(*fd, &message, MSG_CMSG_CLOEXEC);
    if (got > 0) {
      int passed;
      memcpy(&passed, CMSG_DATA(CMSG_FIRSTHDR(&message)), sizeof passed);
      return passed;
    }
    // Оверлей смотрит errno и при got == 0, хотя там он от прошлого вызова.
    if (errno == EINTR) continue;
    if (errno == ECONNRESET) {
      close(*fd);
      *fd = -1;
    }
    return 0;
  }
}

/** 1 — картинка есть, 0 — кадр без оверлея. */
static int present(int *fd, int wanted) {
  int handle = 0, passed;
  do passed = receive(fd, &handle);
  while (handle < wanted);
  if (handle > wanted) return 0;
  if (passed > 0) close(passed);
  return 1;
}

int main(void) {
  alarm(5);
  int client, server;
  char path[64];
  snprintf(path, sizeof path, "/tmp/steam_chrome_overlay_uid1000_spid%d", getpid());

  connect_pair(path, &client, &server);
  send_handle(server, 30);
  send_handle(server, 31);
  check(present(&client, 31) == 1, "sent frame is received, older one is skipped");

  long start = now_ms();
  check(present(&client, 32) == 0, "lost frame is given up");
  long first = now_ms() - start;
  check(first >= 200 && first < 1000, "the first wait is short, but not zero");

  start = now_ms();
  for (int i = 0; i < 100; i++) present(&client, 32);
  check(now_ms() - start < 200, "next frames do not wait for the lost one");

  send_handle(server, 33);
  check(present(&client, 33) == 1, "overlay comes back with a new frame");

  errno = EINTR;
  close(server);
  check(present(&client, 34) == 0 && client == -1, "closed connection is dropped");
  unlink(path);

  snprintf(path, sizeof path, "/tmp/cg-other-%d", getpid());
  connect_pair(path, &client, &server);
  if (fork() == 0) {
    usleep(500000);
    send_handle(server, 1);
    _exit(0);
  }
  check(present(&client, 1) == 1, "other sockets wait as before");
  unlink(path);
  return failures != 0;
}
