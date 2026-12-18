"""Local dev server for Hoop Tally.

Same as `python3 -m http.server`, but tells the browser not to cache files,
so you always see your latest changes when you refresh.

Usage:  python3 serve.py        then open http://localhost:8774
It also prints a second address that a phone on the same Wi-Fi can open.
"""
import functools
import http.server
import os
import socket

PORT = 8774


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def lan_ip():
    """This Mac's address on the local network (e.g. 192.168.1.23).

    "Connecting" a UDP socket sends nothing; it just makes the OS pick the
    network interface it would use, and we read that interface's address.
    """
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(NoCacheHandler, directory=here)
    ip = lan_ip()
    print(f"On this Mac:   http://localhost:{PORT}")
    if ip:
        print(f"On your phone: http://{ip}:{PORT}   (phone must be on the same Wi-Fi)")
    print("Ctrl+C to stop")
    # "0.0.0.0" means: accept connections from other devices on the network, not just this Mac.
    http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler).serve_forever()
