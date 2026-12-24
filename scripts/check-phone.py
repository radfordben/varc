"""Run with CHROMIUM set to the executable path, or use Playwright’s default."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from os import environ
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
fixtures = root / "public/fixtures"
base = "/varc/" if '"/varc/assets/' in (dist / "index.html").read_text() else "/"

class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        return super().translate_path(path.removeprefix(base[:-1]))
    def log_message(self, *args):
        pass

def run(browser, url, width):
    context = browser.new_context(viewport={"width": width,"height": 852}, has_touch=True, is_mobile=width<700)
    page = context.new_page()
    page.set_default_timeout(6000)
    errors=[]
    page.on("pageerror",lambda e: errors.append(e))
    page.add_init_script("""
        let done, denied, first=Date.now()-5000;
        window.DeviceMotionEvent=class { static requestPermission() {return Promise.resolve('denied')} };
        Object.defineProperty(navigator,'geolocation',{value:{
            watchPosition(ok,bad){ done=ok;denied=bad;return 1 },
            clearWatch(){}
        }});
        window.fix=(i,accuracy=10)=>done({timestamp:first+i*1000,coords:{
            latitude:39+i/10000,longitude:-105,altitude:3000-i,accuracy,speed:11
        }});
        window.loseGPS=()=>denied({code:3,message:''});
    """)
    def snap(name):
        page.evaluate('document.fonts.ready')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (name,width)
        if environ.get("SCREENSHOTS"):
            page.screenshot(path=f"/tmp/{name}-{width}.png")
    def nav(name):
        page.locator(f'nav [data-page={name}]').click()
    click=page.click
    try:
        page.goto(url)
        page.wait_for_function("document.querySelector('#offline')?.textContent==='Offline ready'")
        context.set_offline(True)
        snap("session")
        click("#demo")
        page.wait_for_selector("#review")
        page.wait_for_selector('[data-page="friends"]')
        snap("review")
        page.select_option("#run-select","0")
        click("#replay-link")
        click("#play-run")
        page.wait_for_function("document.querySelector('#scrub').valueAsNumber > 0")
        click("#play-run")
        click("#next-turn")
        assert "Turn " in page.inner_text("#turn-label")
        snap("replay")
        click("#prev-turn")
        page.locator(".coach").evaluate("el => el.scrollIntoView()")
        snap("coach")
        click('[data-run="1"]')
        assert page.input_value("#run-select") == "1"
        nav("imports")
        click("#sample-apple-health")
        page.wait_for_selector("#review")
        assert "Watch track · Present" in page.inner_text("#review")
        nav("imports")
        click("#sample-oura-ready")
        page.wait_for_selector("#review")
        assert "Oura · Readiness" in page.inner_text("#review")
        click("#units")
        assert "mph" in page.inner_text(".day")
        click("#journal-link")
        page.select_option("#effort","9")
        assert "Rest" in page.inner_text("[data-drill]")
        page.fill("#note","Soft snow. <left> & right.")
        click("#log")
        page.wait_for_selector("#result:not(:empty)")
        page.reload()
        nav("logbook")
        assert "0 days" in page.inner_text(".day")
        snap("logbook")
        click('[data-open="0"]')
        page.wait_for_selector("#review")
        assert page.input_value("#note")=="Soft snow. <left> & right."
        assert page.input_value("#effort")=="9"
        assert "mph" in page.inner_text(".day")
        with page.expect_download() as d:
            click("#save")
        assert d.value.suggested_filename=="varc-session.json"
        nav("logbook")
        page.once("dialog", lambda d: d.accept())
        click("[data-remove]")
        page.wait_for_selector("text=Your first day")
        nav("imports")
        snap("imports")
        page.set_input_files("#session",d.value.path())
        page.wait_for_selector("#review")
        assert page.input_value("#note")=="Soft snow. <left> & right."
        assert page.input_value("#effort")=="9"
        nav("imports")
        page.set_input_files("#gpx",fixtures/"sample-day.gpx")
        page.wait_for_selector("#review")
        assert "2 runs" in page.inner_text(".summary")
        nav("imports")
        page.set_input_files("#apple",fixtures/"sample-apple-health.zip")
        page.wait_for_selector("#review")
        assert "Watch track · Present" in page.inner_text("#review")
        nav("imports")
        page.set_input_files("#oura",fixtures/"sample-oura-heartrate.csv")
        page.wait_for_selector("#review")
        assert "Watch track · Present" in page.inner_text("#review")
        nav("video")
        page.set_input_files("#choose-clip",fixtures/"sample-coach.webm")
        page.wait_for_function("document.querySelector('#clip')?.readyState>=1")
        page.select_option("#rate","0.5")
        assert page.eval_on_selector("#clip","v=>v.playbackRate")==0.5
        click('[data-step="0.1"]')
        page.wait_for_function("document.querySelector('#clip').currentTime>0")
        snap("video")
        click(".brand")
        click("#record")
        click("#gps-only")
        page.evaluate("fix(0);fix(1,80);fix(2);fix(2);loseGPS()")
        page.wait_for_selector("text=Retrying GPS",state="visible")
        page.evaluate("fix(3);fix(4)")
        page.wait_for_selector("text=4 GPS fixes")
        snap("record")
        page.reload()
        click("#recover")
        page.wait_for_selector("#review")
        click("#log")
        page.wait_for_selector("#result:not(:empty)")
        page.reload()
        page.wait_for_selector("#demo")
        assert not page.locator("#recover").count()
        click("#record")
        click("#gps-only")
        page.evaluate("fix(0); fix(1); fix(2)")
        click("#stop")
        page.wait_for_selector("#review")
        assert page.text_content("#review h1") == "Live ski session"
        assert "No ski run detected" in page.inner_text("#review")
        click("#new")
        page.once("dialog", lambda d: d.accept())
        click("#discard")
        page.wait_for_selector("#recover",state="detached")
        assert not errors,errors
        print(f"{width}px passed",flush=True)
    except Exception:
        print(page.inner_text("body")[:750],errors,flush=True)
        raise
    finally:
        context.close()

with ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=dist)) as server:
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=environ.get("CHROMIUM"))
            for width in (393,320,1280):
                run(browser,f"http://127.0.0.1:{server.server_port}{base}",width)
            browser.close()
    finally:
        server.shutdown()
