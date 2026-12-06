"""Bridge a controlling PTY to stdio; fd 3 carries resize requests and acknowledgements."""
import errno
import fcntl
import os
import pty
import select
import struct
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


pid, master = pty.fork()
if pid == 0:
    os.close(3)
    os.execv(sys.argv[1], sys.argv[1:])
try:
    bridge(master)
finally:
    os.close(master)
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status)
sys.exit(code if code >= 0 else 128 - code)
