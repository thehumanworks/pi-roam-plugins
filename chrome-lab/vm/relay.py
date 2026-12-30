"""One Chrome native connection at a time, tied to a single live owner viewer.

The SSH pipe speaks length-prefixed Chrome messages as well. Only this fixed
bridge is invoked. It never interprets strings as commands or opens a TCP port.
"""
import os
import select
import socket
import struct
import sys
from pathlib import Path

SOCKET = Path('/run/chrome-lab/extension')
LIMIT = 128 * 1024


def send(data):
    sys.stdout.buffer.write(struct.pack('<I', len(data)) + data)
    sys.stdout.buffer.flush()


def frame(read):
    def exact(n):
        result = bytearray()
        while len(result) < n:
            part = read(n - len(result))
            if not part:
                raise EOFError
            result.extend(part)
        return result

    header = exact(4)
    length, = struct.unpack('<I', header)
    if not 0 < length <= LIMIT:
        raise ValueError
    data = exact(length)
    return header, data


def serve(server):
    # Unbuffered so select doesn't miss a second frame in a single SSH packet.
    pipe = os.fdopen(0, 'rb', buffering=0)

    def from_pi(size):
        result = bytearray()
        while len(result) < size:
            chunk = pipe.read(size - len(result))
            if not chunk:
                raise SystemExit
            result.extend(chunk)
        return result

    send(b'{"type":"ready"}')
    while True:
        ready, _, _ = select.select([pipe, server], [], [])
        if pipe in ready:
            # No native caller. Discard stale requests, never replay to another port.
            frame(from_pi)
            continue
        client, _ = server.accept()
        with client:
            client.settimeout(5)
            stream = client.makefile('rb', buffering=0)
            try:
                while True:
                    readable, _, _ = select.select([pipe, client], [], [])
                    if pipe in readable:
                        header, data = frame(from_pi)
                        client.sendall(header + data)
                    if client in readable:
                        _, data = frame(stream.read)
                        send(data)
            except (OSError, EOFError, ValueError):
                pass
            finally:
                stream.close()
        send(b'{"type":"end"}')


if __name__ == '__main__':
    import fcntl
    with open(SOCKET.with_suffix('.lock'), 'a') as lock, socket.socket(socket.AF_UNIX) as server:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        os.umask(0o077)
        SOCKET.unlink(missing_ok=True)
        server.bind(str(SOCKET))
        server.listen(1)
        try:
            serve(server)
        finally:
            SOCKET.unlink(missing_ok=True)
