#!/usr/bin/env python3
"""A static server for the harness: python -I perf/serve.py DIR PORT
http.server's listen backlog is 5, and a page that asks for twenty scripts at once gets ERR_CONNECTION_REFUSED on Windows now and then
(a run that loses a script says nothing about the page); this one queues 256."""
import functools, http.server, sys
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256
    daemon_threads = True
d, port = sys.argv[1], int(sys.argv[2])
Server(('127.0.0.1', port), functools.partial(Quiet, directory=d)).serve_forever()
