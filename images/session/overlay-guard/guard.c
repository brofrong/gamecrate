// Не даёт оверлею Steam навсегда остановить игру. LD_PRELOAD ставит cg-game-exit.
//
// Оверлей внутри игры берёт готовые кадры у gameoverlayui: ждёт в потоке кадров, без таймаута, пока
// через сокет придёт дескриптор нужного кадра. Игра при старте меняет окно вывода — оверлей
// подключается заново, gameoverlayui на разрыве выбрасывает кадры прошлого подключения, и если нужный
// был среди них, он не придёт никогда: окно чёрное, игра висит. Поэтому ждём недолго и говорим
// оверлею, что кадра нет: игра рисует дальше, а он появится со следующим своим кадром.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <poll.h>
#include <stdatomic.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#define WAIT_MS 250
#define SOCKET_PREFIX "/tmp/steam_chrome_overlay_"

typedef ssize_t (*recvmsg_fn)(int, struct msghdr *, int);

static _Atomic(recvmsg_fn) next_recvmsg;
/** После потерянного кадра не ждём, пока не придёт новый: иначе пауза была бы на каждом кадре. */
static atomic_int wait_ms = WAIT_MS;

static int waits_for_frame(int fd, const struct msghdr *message) {
  if (message->msg_iovlen != 1 || message->msg_iov[0].iov_len != sizeof(int) ||
      message->msg_controllen == 0)
    return 0;
  struct sockaddr_un peer = {0};
  socklen_t size = sizeof peer;
  return getpeername(fd, (struct sockaddr *)&peer, &size) == 0 && peer.sun_family == AF_UNIX &&
         strncmp(peer.sun_path, SOCKET_PREFIX, sizeof SOCKET_PREFIX - 1) == 0;
}

/** Номер кадра больше нужного — единственный ответ, на котором оверлей не просит следующий. */
static ssize_t no_frame(struct msghdr *message, int error) {
  int handle = INT_MAX;
  memcpy(message->msg_iov[0].iov_base, &handle, sizeof handle);
  errno = error;
  return -1;
}

static void report(const char *line) {
  if (write(STDERR_FILENO, line, strlen(line)) < 0) return;
}

ssize_t recvmsg(int fd, struct msghdr *message, int flags) {
  recvmsg_fn next = atomic_load(&next_recvmsg);
  if (next == NULL) {
    next = (recvmsg_fn)dlsym(RTLD_NEXT, "recvmsg");
    atomic_store(&next_recvmsg, next);
  }
  if (!waits_for_frame(fd, message)) return next(fd, message, flags);

  struct pollfd ready = {.fd = fd, .events = POLLIN};
  int polled = poll(&ready, 1, atomic_load(&wait_ms));
  if (polled < 0) return -1;
  if (polled == 0) {
    if (atomic_exchange(&wait_ms, 0) != 0) report("[cg-overlay-guard] overlay frame lost\n");
    return no_frame(message, EAGAIN);
  }
  ssize_t got = next(fd, message, flags);
  // Конец потока оверлей не различает и крутится в цикле; на ECONNRESET он закрывает сокет.
  if (got == 0) return no_frame(message, ECONNRESET);
  if (got > 0) atomic_store(&wait_ms, WAIT_MS);
  return got;
}
