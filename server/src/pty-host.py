"""Bridge a controlling PTY to stdio; fd 3 carries resize requests and acknowledgements."""
import errno
import fcntl
import os
import pty
import signal
import time
import select
import struct
import subprocess
import sys
import termios


def write_all(fd, data):
    while data:
        data = data[os.write(fd, data):]


def bridge(master):
    control = b""
    keystrokes = bytearray()
    os.set_blocking(master, False)
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    while True:
        readers = [master, 3]
        if len(keystrokes) < 65536:
            readers.append(0)
        ready, writable, _ = select.select(readers, [master] if keystrokes else [], [])
        if writable:
            try:
                del keystrokes[:os.write(master, keystrokes)]
            except BlockingIOError:
                pass
        for fd in ready:
            try:
                data = os.read(fd, 16384)
            except OSError as error:
                if fd == master and error.errno == errno.EIO:
                    return
                raise
            if not data:
                return
            if fd == master:
                write_all(1, data)
            elif fd == 0:
                keystrokes.extend(data)
            else:
                control += data
                while len(control) >= 4:
                    rows, cols = struct.unpack("!HH", control[:4])
                    control = control[4:]
                    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                    os.write(3, b"1")


class Shutdown(Exception):
    pass


def stop(signum, frame):
    raise Shutdown()


def signal_groups(groups, sig):
    for group in groups:
        try:
            os.killpg(group, sig)
        except ProcessLookupError:
            pass


def session_groups(leader):
    # Interactive job control puts background jobs in separate process groups.
    groups = {leader}
    try:
        rows = subprocess.check_output(["/bin/ps", "-axo", "pid="], timeout=0.4)
        for row in rows.split():
            process = int(row)
            try:
                if os.getsid(process) == leader:
                    groups.add(os.getpgid(process))
            except (ProcessLookupError, PermissionError):
                pass
    except (OSError, subprocess.SubprocessError):
        pass
    return groups


# Signals received while forkpty establishes the child session must be handled
# by the supervisor after it owns both the master and the process-group ID.
signals = {signal.SIGHUP, signal.SIGTERM}
previous = signal.pthread_sigmask(signal.SIG_BLOCK, signals)
pid, master = pty.fork()
if pid == 0:
    signal.pthread_sigmask(signal.SIG_SETMASK, previous)
    os.close(3)
    os.execv(sys.argv[1], sys.argv[1:])
for sig in signals:
    signal.signal(sig, stop)
try:
    signal.pthread_sigmask(signal.SIG_SETMASK, previous)
    bridge(master)
except Shutdown:
    pass
finally:
    signal.pthread_sigmask(signal.SIG_BLOCK, signals)
    groups = session_groups(pid)
    try:
        foreground = os.tcgetpgrp(master)
        if foreground > 0:
            groups.add(foreground)
    except OSError:
        pass
    os.close(master)
    signal_groups(groups, signal.SIGHUP)
    time.sleep(0.15)
    signal_groups(groups, signal.SIGKILL)
    _, status = os.waitpid(pid, 0)
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
