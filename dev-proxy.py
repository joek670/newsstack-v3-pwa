#!/usr/bin/env python3
"""News Stack v3 (PWA) — local stand-in for worker.js.

Serves the app and the same two proxy endpoints the Cloudflare Worker serves,
so you can run and test the whole thing on a laptop without a Cloudflare
account. Python standard library only, like app.py.

    python dev-proxy.py
    # then open http://127.0.0.1:8765 and set PROXY_BASE to
    # "http://127.0.0.1:8765" in config.js

Endpoints:
    GET /fetch?url=...    feed bytes with CORS headers
    GET /article?url=...  {"text":..., "status":..., "chars":...}
    GET /health           {"ok": true}
    everything else       static files from this directory

This is a development convenience. It is not the deployment target: a phone on
cellular cannot reach your laptop, which is the whole reason worker.js exists.
"""
import http.server
import ipaddress
import json
import os
import re
import socket
import socketserver
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from email.utils import format_datetime
from xml.sax.saxutils import escape as _xml_escape

PORT = int(os.getenv("PORT", "8765"))
ROOT = os.path.dirname(os.path.abspath(__file__))

# The hosts /fetch will talk to, read out of feeds.js so there is one list and
# not two that drift. worker.js keeps its own copy because a Worker has no file
# to read at request time; this one stays honest by construction.
#
# Without it this process is a general-purpose proxy on loopback, and loopback
# is not a boundary: it answers every page in the developer's browser.
FEED_HOSTS = frozenset(
    m.lower() for m in re.findall(
        r"https?://([A-Za-z0-9.-]+)",
        open(os.path.join(ROOT, "feeds.js"), encoding="utf-8").read(),
    )
)

# Only the app itself, served by this same process, may use the proxy
# endpoints. Answering "*" let any site the developer visited read arbitrary
# URLs through here while it was running.
ALLOWED_ORIGINS = frozenset(
    "%s://%s:%d" % (scheme, host, PORT)
    for scheme in ("http",)
    for host in ("localhost", "127.0.0.1")
)


def feed_host_allowed(host):
    host = (host or "").lower()
    return any(host == h or host.endswith("." + h) for h in FEED_HOSTS)

UA = "Mozilla/5.0 (compatible; NewsStack/3.0; +https://github.com/joek670/newsstack-v3)"
FEED_ACCEPT = ("application/rss+xml, application/atom+xml, application/xml;q=0.9, "
               "text/xml;q=0.9, */*;q=0.5")
HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5"

CONTENT_MAX_BYTES = 3_000_000
CONTENT_MAX_CHARS = 20_000
CONTENT_MIN_CHARS = 400
TIMEOUT = 25

NO_CONTENT_HOSTS = {
    "www.reddit.com", "reddit.com", "old.reddit.com",
    # A YouTube item is the video itself; its page has no article text.
    "www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be",
}
NON_HTML_PATH = re.compile(r"\.(?:pdf|zip|gz|tar|mp3|mp4|m4a|epub|png|jpe?g|gif)$", re.I)

TAGS = re.compile(r"<[^>]*>")
SENTENCE_END = re.compile(r"[.!?\"')\]]\s*$")
JUNK_LINE = re.compile(
    r"sign up for|subscribe to|newsletter|follow us on|all rights reserved|"
    r"share this (?:article|story)|read more at|advertisement|"
    r"©|terms of (?:use|service)|privacy policy|cookie (?:policy|settings)|"
    r"click here|related stories|more from",
    re.I,
)
JUNK_LINE_MAX = 200
ARTICLE_TAG = re.compile(r"<article\b[^>]*>(.*?)</article\s*>", re.I | re.DOTALL)
MAIN_TAG = re.compile(r"<main\b[^>]*>(.*?)</main\s*>", re.I | re.DOTALL)
BODY_TAG = re.compile(r"<body\b[^>]*>(.*)", re.I | re.DOTALL)
LDJSON = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script\s*>',
    re.I | re.DOTALL,
)

SKIP_ELEMENTS = {
    "script", "style", "noscript", "svg", "canvas", "template", "iframe",
    "nav", "header", "footer", "aside", "form", "button", "select", "option",
    "figcaption", "picture", "video", "audio",
}
BLOCK_ELEMENTS = {
    "p", "div", "section", "article", "main", "li", "tr", "blockquote", "pre",
    "h1", "h2", "h3", "h4", "h5", "h6", "br", "hr", "td", "dd", "dt",
}
JUNK_ATTR = re.compile(
    r"(?:^|[\s_-])(?:share|social|newsletter|subscribe|promo|advert|related|"
    r"comment|cookie|banner|breadcrumb|sidebar|menu|nav|paywall|popup|modal)",
    re.I,
)

import html as html_mod
from html.parser import HTMLParser


class _TextExtractor(HTMLParser):
    """Collect visible text, keeping block boundaries as newlines."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self._skip_depth = 0
        self._skip_tag = None

    def handle_starttag(self, tag, attrs):
        if self._skip_depth:
            if tag == self._skip_tag:
                self._skip_depth += 1
            return
        if tag in SKIP_ELEMENTS:
            self._skip_tag = tag
            self._skip_depth = 1
            return
        joined = " ".join(v or "" for k, v in attrs if k in ("class", "id", "role"))
        if joined and JUNK_ATTR.search(joined):
            self._skip_tag = tag
            self._skip_depth = 1
            return
        if tag in BLOCK_ELEMENTS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self._skip_depth:
            if tag == self._skip_tag:
                self._skip_depth -= 1
                if not self._skip_depth:
                    self._skip_tag = None
            return
        if tag in BLOCK_ELEMENTS:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self._skip_depth and data.strip():
            self.parts.append(data)

    def text(self):
        return "".join(self.parts)


def public_url(url):
    parts = urllib.parse.urlparse(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    try:
        infos = socket.getaddrinfo(parts.hostname, None)
    except OSError:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            return False
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_multicast or ip.is_reserved or ip.is_unspecified):
            return False
    return True


class GuardedRedirects(urllib.request.HTTPRedirectHandler):
    """Re-check every hop, not just the URL the caller named.

    urlopen follows redirects on its own. A host that passes public_url() can
    answer 302 http://169.254.169.254/ and the check that was made before the
    request has nothing to say about where the bytes actually came from.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not public_url(newurl):
            raise urllib.error.HTTPError(newurl, 403, "redirect to non-public host",
                                         headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_opener = urllib.request.build_opener(GuardedRedirects)


def fetch(url, accept, max_bytes):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept": accept, "Accept-Language": "en-US,en;q=0.9",
    })
    with _opener.open(req, timeout=TIMEOUT) as resp:
        return resp.read(max_bytes), resp.headers.get("Content-Type", "")


# --------------------------------------------------------------------------
# YouTube: the same videos.list -> RSS conversion worker.js does, so the two
# YOUTUBE feeds also work here. Set YOUTUBE_API_KEY in this process's
# environment; without it they report blocked, as they do on the worker.
# --------------------------------------------------------------------------
YT_API = "https://www.googleapis.com/youtube/v3"
YT_CATEGORY_NAMES = {
    "10": "Music", "17": "Sports", "20": "Gaming", "24": "Entertainment",
    "25": "News & Politics", "28": "Science & Technology",
}
_XML_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _x(value):
    text = "" if value is None else str(value)
    return _XML_CTRL.sub("", _xml_escape(text, {'"': "&quot;", "'": "&apos;"}))


def _yt_get(path, params):
    query = dict(params, key=os.environ.get("YOUTUBE_API_KEY", ""))
    url = YT_API + path + "?" + urllib.parse.urlencode(query)
    try:
        raw, _ = fetch(url, "application/json", 4_000_000)
        return {"ok": True, "data": json.loads(raw.decode("utf-8"))}
    except urllib.error.HTTPError as e:
        reason = ""
        try:
            err = json.loads(e.read().decode("utf-8")).get("error", {})
            reason = (err.get("errors") or [{}])[0].get("reason") or err.get("status", "")
        except Exception:
            pass
        return {"ok": False, "status": e.code, "reason": reason}
    except Exception as e:
        return {"ok": False, "status": 0, "reason": type(e).__name__}


def youtube_feed_xml(title, videos, note=""):
    items = []
    for v in videos:
        s = v.get("snippet") or {}
        views = int((v.get("statistics") or {}).get("viewCount") or 0)
        parts = [s.get("channelTitle") or "", "%s views" % format(views, ",") if views else "", note]
        summary = " \u00b7 ".join(p for p in parts if p)
        if s.get("description"):
            summary += " \u2014 " + s["description"][:400]
        pub = ""
        if s.get("publishedAt"):
            when = datetime.fromisoformat(s["publishedAt"].replace("Z", "+00:00"))
            pub = "<pubDate>%s</pubDate>" % format_datetime(when, usegmt=True)
        items.append(
            "<item><title>%s</title><link>https://www.youtube.com/watch?v=%s</link>"
            '<guid isPermaLink="false">yt:%s</guid>%s<description>%s</description></item>'
            % (_x(s.get("title")), urllib.parse.quote(v.get("id") or "", safe=""),
               _x(v.get("id")), pub, _x(summary)))
    return ('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>'
            "<title>%s</title><link>https://www.youtube.com/</link><description>%s</description>"
            "%s</channel></rss>" % (_x(title), _x(title), "".join(items)))


def youtube_feed(target):
    """(status, payload, upstream) for a feeds.js YouTube URL. Mirrors worker.js."""
    parts = urllib.parse.urlparse(target)
    if parts.path != "/youtube/v3/videos":
        return 403, {"error": "host not allowed"}, None
    if not os.environ.get("YOUTUBE_API_KEY"):
        return 502, {"error": "YOUTUBE_API_KEY is not set", "upstreamStatus": 401}, 401
    q = urllib.parse.parse_qs(parts.query)

    def first(key):
        return (q.get(key) or [""])[0]

    if first("chart") != "mostPopular":
        return 400, {"error": "only chart=mostPopular is supported"}, None
    region = first("regionCode").upper() if re.fullmatch(r"[A-Za-z]{2}", first("regionCode")) else "US"
    category = first("videoCategoryId") if re.fullmatch(r"\d{1,3}", first("videoCategoryId")) else ""
    try:
        max_results = str(min(50, max(1, int(first("maxResults") or 25))))
    except ValueError:
        max_results = "25"
    label = "YouTube trending%s (%s)" % (
        (" \u2014 " + YT_CATEGORY_NAMES.get(category, "category " + category)) if category else "",
        region)

    chart = {"part": "snippet,statistics", "chart": "mostPopular",
             "regionCode": region, "maxResults": max_results}
    if category:
        chart["videoCategoryId"] = category
    got = _yt_get("/videos", chart)
    videos = got["data"].get("items", []) if got["ok"] else None
    note = ""

    chart_missing = ((not got["ok"] and (got["reason"] == "videoChartNotFound" or got["status"] == 404))
                     or (got["ok"] and not videos))
    if category and chart_missing:
        hour = int(datetime.now(timezone.utc).timestamp()) // 3600 * 3600
        since = datetime.fromtimestamp(hour - 86400, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        found = _yt_get("/search", {
            "part": "id", "type": "video", "order": "viewCount", "publishedAfter": since,
            "regionCode": region, "videoCategoryId": category, "maxResults": max_results,
        })
        if not found["ok"]:
            got, videos = found, None
        else:
            ids = [i["id"]["videoId"] for i in found["data"].get("items", [])
                   if isinstance(i.get("id"), dict) and i["id"].get("videoId")]
            videos = []
            if ids:
                got = _yt_get("/videos", {"part": "snippet,statistics", "id": ",".join(ids)})
                videos = got["data"].get("items", []) if got["ok"] else None
                if videos is not None:
                    rank = {vid: n for n, vid in enumerate(ids)}
                    videos.sort(key=lambda v: rank.get(v.get("id"), len(ids)))
            note = "most viewed in the last 24h"

    if videos is None:
        status = got["status"] or 502
        reason = (": " + got["reason"]) if got["reason"] else ""
        return 502, {"error": "youtube %d%s" % (status, reason), "upstreamStatus": status}, status
    return 200, youtube_feed_xml(label, videos, note).encode("utf-8"), 200


def ldjson_body(doc):
    for blob in LDJSON.findall(doc):
        try:
            data = json.loads(blob.strip())
        except (ValueError, TypeError):
            continue
        stack = [data]
        while stack:
            node = stack.pop()
            if isinstance(node, list):
                stack.extend(node)
            elif isinstance(node, dict):
                body = node.get("articleBody")
                if isinstance(body, str) and len(body) >= CONTENT_MIN_CHARS:
                    return body
                stack.extend(v for v in node.values() if isinstance(v, (dict, list)))
    return ""


def densest_region(doc):
    for pattern in (ARTICLE_TAG, MAIN_TAG):
        matches = pattern.findall(doc)
        if matches:
            best = max(matches, key=len)
            if len(TAGS.sub("", best)) >= CONTENT_MIN_CHARS:
                return best
    m = BODY_TAG.search(doc)
    return m.group(1) if m else doc


def readable_lines(text):
    out = []
    for line in text.splitlines():
        line = re.sub(r"\s+", " ", line).strip()
        if not line:
            continue
        if len(line) < 60 and not SENTENCE_END.search(line):
            continue
        if len(line) < 25:
            continue
        if len(line) <= JUNK_LINE_MAX and JUNK_LINE.search(line):
            continue
        out.append(line)
    return out


def extract_article(raw, ctype):
    m = re.search(rb'charset=["\']?\s*([A-Za-z0-9_.:-]+)', raw[:4096], re.I)
    enc = (m.group(1).decode("ascii", "replace") if m else None)
    if not enc and "charset=" in ctype:
        enc = ctype.split("charset=")[-1].strip().strip('"\'')
    try:
        doc = raw.decode(enc or "utf-8", "replace")
    except (LookupError, TypeError):
        doc = raw.decode("utf-8", "replace")

    body = ldjson_body(doc)
    if body:
        lines = readable_lines(html_mod.unescape(TAGS.sub(" ", body)).replace("\r", "\n"))
    else:
        parser = _TextExtractor()
        try:
            parser.feed(densest_region(doc))
            parser.close()
        except Exception:
            return ""
        lines = readable_lines(parser.text())

    seen, kept = set(), []
    for line in lines:
        if line in seen:
            continue
        seen.add(line)
        kept.append(line)
    text = "\n\n".join(kept).strip()
    if len(text) > CONTENT_MAX_CHARS:
        cut = text.rfind("\n\n", 0, CONTENT_MAX_CHARS)
        text = text[: cut if cut > CONTENT_MAX_CHARS // 2 else CONTENT_MAX_CHARS]
    return text.strip()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def _allowed_origin(self):
        origin = self.headers.get("Origin")
        return origin if origin in ALLOWED_ORIGINS else None

    def end_headers(self):
        origin = self._allowed_origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Expose-Headers",
                         "X-Newsstack-Upstream, X-Newsstack-Type")
        super().end_headers()

    def _json(self, code, payload, extra=None):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def _origin_ok(self):
        """A cross-origin caller is refused outright, not merely denied the
        CORS header: without this the response is still fetched and still
        costs whatever the upstream costs, it is only unreadable."""
        origin = self.headers.get("Origin")
        return origin is None or origin in ALLOWED_ORIGINS

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/health":
            return self._json(200, {"ok": True, "service": "newsstack-dev-proxy"})
        if parsed.path in ("/fetch", "/article"):
            if not self._origin_ok():
                return self._json(403, {"error": "origin not allowed"})
            qs = urllib.parse.parse_qs(parsed.query)
            target = (qs.get("url") or [""])[0]
            if not target:
                return self._json(400, {"error": "missing url parameter"})
            if not public_url(target):
                return self._json(403, {"error": "host not allowed"})
            # /fetch returns the upstream bytes verbatim, so it is held to the
            # feed list exactly as worker.js holds it. /article is not: an
            # aggregator entry links wherever the submitter linked, and it
            # answers with extracted text rather than the response.
            if parsed.path == "/fetch":
                if not feed_host_allowed(urllib.parse.urlparse(target).hostname):
                    return self._json(403, {"error": "host not allowed"})
                return self._fetch(target)
            return self._article(target)
        return super().do_GET()

    def _fetch(self, target):
        if (urllib.parse.urlparse(target).hostname or "").lower() == "www.googleapis.com":
            return self._youtube(target)
        try:
            raw, ctype = fetch(target, FEED_ACCEPT, 16_000_000)
        except urllib.error.HTTPError as e:
            return self._json(502, {"error": "HTTP %d" % e.code, "upstreamStatus": e.code},
                              {"X-Newsstack-Upstream": str(e.code)})
        except Exception as e:
            return self._json(502, {"error": "%s: %s" % (type(e).__name__, e),
                                    "upstreamStatus": 0})
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/xml; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("X-Newsstack-Upstream", "200")
        self.send_header("X-Newsstack-Type", ctype or "")
        self.end_headers()
        self.wfile.write(raw)

    def _youtube(self, target):
        status, payload, upstream = youtube_feed(target)
        if status != 200:
            extra = {"X-Newsstack-Upstream": str(upstream)} if upstream else None
            return self._json(status, payload, extra)
        self.send_response(200)
        self.send_header("Content-Type", "application/rss+xml; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("X-Newsstack-Upstream", "200")
        self.send_header("X-Newsstack-Type", "application/rss+xml")
        self.end_headers()
        self.wfile.write(payload)

    def _article(self, target):
        host = (urllib.parse.urlparse(target).hostname or "").lower()
        path = urllib.parse.urlparse(target).path or ""
        if host in NO_CONTENT_HOSTS or NON_HTML_PATH.search(path):
            return self._json(200, {"text": "", "status": "skipped", "chars": 0})
        try:
            raw, ctype = fetch(target, HTML_ACCEPT, CONTENT_MAX_BYTES)
        except urllib.error.HTTPError as e:
            status = "blocked" if e.code in (401, 403, 429) else "error"
            return self._json(200, {"text": "", "status": status, "chars": 0})
        except Exception:
            return self._json(200, {"text": "", "status": "error", "chars": 0})
        low = (ctype or "").lower()
        if low and "html" not in low and "xml" not in low:
            return self._json(200, {"text": "", "status": "skipped", "chars": 0})
        text = extract_article(raw, low)
        if len(text) < CONTENT_MIN_CHARS:
            return self._json(200, {"text": "", "status": "empty", "chars": 0})
        return self._json(200, {"text": text, "status": "ok", "chars": len(text)})

    def log_message(self, format, *args):  # noqa: A002 - signature fixed by base class
        sys.stderr.write("%s\n" % (format % args))


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    with Server(("127.0.0.1", PORT), Handler) as httpd:
        print("News Stack v3 dev proxy on http://127.0.0.1:%d" % PORT)
        print("Set PROXY_BASE to \"http://127.0.0.1:%d\" in config.js" % PORT)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
