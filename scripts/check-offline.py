"""After npm run build, run with Python Playwright and Chromium installed."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from os import environ
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        return super().translate_path(path.replace("/varc/", "/", 1) if path.startswith("/varc/") else path)

    def log_message(self, *args):
        pass


def check(browser, url):
    context = browser.new_context(viewport={"width": 393, "height": 852})
    page = context.new_page()
    page.set_default_timeout(5000)
    page.goto(url)
    page.wait_for_function("document.documentElement.dataset.offline === 'ready'")
    assert page.evaluate("navigator.serviceWorker.controller.scriptURL") == url + "sw.js"
    assert page.locator('link[rel=manifest]').evaluate("el => el.href") == url + "manifest.webmanifest"

    context.set_offline(True)
    response = page.reload()
    assert response.from_service_worker
    page.locator("#demo").click()
    page.wait_for_selector("#review")
    assert page.locator(".coach").count()
    for name in ["sample-day.gpx", "sample-apple-health.zip", "sample-oura-readiness.csv"]:
        assert page.evaluate("p => fetch(p).then(r => r.ok)", "fixtures/" + name)
    assert page.evaluate("""() => fetch('fixtures/sample-coach.webm', {headers:{Range:'bytes=0-9'}})
        .then(async r => r.status === 206 && (await r.arrayBuffer()).byteLength === 10)""")
    for focus in ("rhythm","shape","timing"):
        for suffix in ("","-repeat"):
            name=f"coach/{focus}{suffix}.mp3"
            assert page.evaluate("""async url=>{
                const res=await fetch(url,{headers:{Range:'bytes=10-19'}})
                if(res.status!==206 || (await res.arrayBuffer()).byteLength!==10)return false
                const clip=new Audio(url)
                return new Promise(resolve=>{
                    clip.oncanplay=()=>resolve(clip.duration>4)
                    clip.onerror=()=>resolve(false)
                    setTimeout(()=>resolve(false),4000)
                })
            }""",name),name
    assert not page.evaluate("() => fetch('/api/crew').then(() => true, () => false)")
    context.close()


if __name__ == "__main__":
    dist = Path(__file__).resolve().parents[1] / "dist"
    base = "/varc/" if '"/varc/assets/' in (dist / "index.html").read_text() else "/"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=dist)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path=environ.get("CHROMIUM"))
                check(browser, f"http://127.0.0.1:{server.server_port}{base}")
                browser.close()
                print(f"Offline install, reload, replay, six audio files, fixtures and API exclusion passed at {base}")
        finally:
            server.shutdown()
