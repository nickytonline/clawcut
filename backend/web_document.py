"""Extract inert text and candidate links from bounded OpenShell responses. No I/O."""
from html.parser import HTMLParser
import base64
import re


class Document(HTMLParser):
    hidden = {"script", "style", "noscript", "template", "svg", "iframe", "object"}

    def __init__(self):
        super().__init__()
        self.skip = None
        self.title = []
        self.text = []
        self.links = []
        self.assets = []
        self.link = None
        self.in_title = False
        self.parent_media = None
        self.base = ""

    def handle_starttag(self, tag, attrs):
        if self.skip:
            return
        if tag in self.hidden:
            self.skip = tag
            return
        a = {k: v or "" for k, v in attrs}
        if tag == "title":
            self.in_title = True
        if tag == "base" and not self.base:
            self.base = a.get("href", "")[:2048]
        if tag == "a":
            self.link = None
            if a.get("href") and len(self.links) < 200:
                self.link = {"href": a["href"], "label": "", "result": "result__a" in a.get("class", "").split()}
                self.links.append(self.link)
        if tag in ("audio", "video"):
            self.parent_media = tag
            self.asset(a.get("poster"), "image", a.get("title"))
        if tag in ("img", "source", "video", "audio"):
            kind = "image" if tag == "img" else self.parent_media or "image"
            label = a.get("alt") or a.get("title")
            self.asset(a.get("src") or a.get("data-src"), kind, label)
            for item in a.get("srcset", "").split(",")[:8]:
                if item.strip():
                    self.asset(item.split()[0], kind, label)
        if tag == "meta" and (a.get("property") or a.get("name")) in ("og:image", "twitter:image", "og:video", "og:audio"):
            self.asset(a.get("content"), (a.get("property") or a["name"]).split(":")[1], None)

    def asset(self, href, kind, label):
        if href and len(href) <= 2048 and len(self.assets) < 100:
            self.assets.append({"href": href, "kind": kind, "label": (label or "")[:160]})

    def handle_endtag(self, tag):
        if self.skip:
            if self.skip == tag:
                self.skip = None
            return
        if tag == "title":
            self.in_title = False
        if tag == "a":
            self.link = None
        if tag in ("video", "audio"):
            self.parent_media = None

    def handle_data(self, data):
        if self.skip:
            return
        (self.title if self.in_title else self.text).append(data)
        if self.link is not None:
            self.link["label"] = (self.link["label"] + " " + data)[:160]


def extract_document(job):
    content = base64.b64decode(job["data"], validate=True)
    if len(content) > 1024 * 1024:
        raise ValueError("Page too large")
    source = content.decode("utf-8", errors="replace")
    page = Document()
    if job["plain"]:
        page.text.append(source)
    else:
        page.feed(source)
        page.close()

    def clean(items, limit):
        return re.sub(r"\s+", " ", " ".join(items)).strip()[:limit]

    return dict(title=clean(page.title, 240), text=clean(page.text, 12000),
                base=page.base, links=page.links, assets=page.assets)
