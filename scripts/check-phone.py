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
    page.on("dialog",lambda d: d.accept())
    page.on("pageerror",lambda e: errors.append(e))
    page.add_init_script("""
        let done, denied, first;
        const play=HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play=function(){
          if(this instanceof Audio)window.drill=this;
          return play.call(this)
        };
        window.DeviceMotionEvent=class { static requestPermission() {return Promise.resolve('denied')} };
        Object.defineProperty(navigator,'geolocation',{value:{
            watchPosition(ok,bad){ first=Date.now()-5000;window.injectFix=done=ok;denied=bad;return 1 },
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
        page.wait_for_selector(".coach")
        assert "+37 pts vs run 1" in page.inner_text(".score-line")
        snap("review")
        assert page.locator(".drill").bounding_box()["y"] < 700
        click("[data-listen]")
        page.wait_for_function("window.drill?.currentTime>0 && !drill.paused")
        click("[data-listen]")
        assert page.evaluate("drill.paused")
        page.select_option("#focus","timing")
        assert "pairs" in page.inner_text(".evidence")
        page.select_option("#focus","shape")
        assert "heading" in page.inner_text(".evidence")
        page.locator("#turn-chart").press("ArrowRight")
        assert "Turn 2 " in page.inner_text("#turn-value")
        page.locator(".turns").evaluate("el=>el.scrollIntoView({block:'center'})")
        snap("shape")
        click("#turn-replay")
        assert "Turn 2 " in page.inner_text("#turn-label")
        assert page.locator(".track.following").count()
        click("#zoom")
        click('.view-switch [data-view="coach"]')
        page.select_option("#run-select","0")
        click("#replay-link")
        page.wait_for_selector('[data-page="friends"]')
        click("#zoom")
        assert page.locator(".track.following").count()
        click("#play-run")
        page.wait_for_function("document.querySelector('#scrub').valueAsNumber > 0")
        click("#play-run")
        click("#next-turn")
        assert "Turn " in page.inner_text("#turn-label")
        page.locator("#replay").evaluate("el=>el.scrollIntoView({block:'center'})")
        snap("replay")
        click("#prev-turn")
        click('[data-run="1"]')
        assert page.input_value("#run-select") == "1"
        click("#next-turn")
        position=page.input_value("#scrub")
        click('.view-switch [data-view="coach"]')
        assert page.input_value("#focus") == "shape"
        snap("coach")
        click("#replay-link")
        assert page.input_value("#scrub")==position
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
        assert "Rest" in page.inner_text("#next")
        click('.view-switch [data-view="coach"]')
        assert "Rest" in page.inner_text("[data-drill]")
        assert not page.locator("[data-listen]").count()
        click("#journal-link")
        page.fill("#note","Soft snow. <left> & right.")
        click("#log")
        page.wait_for_selector("#result:not(:empty)")
        page.reload()
        nav("logbook")
        assert "0 days" in page.inner_text(".day")
        snap("logbook")
        click('[data-open="0"]')
        page.wait_for_selector("#review")
        assert page.input_value("#focus")=="shape"
        click("#journal-link")
        assert page.input_value("#note")=="Soft snow. <left> & right."
        assert page.input_value("#effort")=="9"
        assert "mph" in page.inner_text(".day")
        with page.expect_download() as d:
            click("#save")
        assert d.value.suggested_filename=="varc-session.json"
        nav("logbook")
        click("[data-remove]")
        page.wait_for_selector("text=Your first day")
        nav("imports")
        snap("imports")
        page.set_input_files("#session",d.value.path())
        page.wait_for_selector("#review")
        assert page.input_value("#focus")=="shape"
        click("#journal-link")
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
        nav("imports")
        page.set_input_files("#workouts",fixtures/"sample-apple-health.zip")
        page.wait_for_selector("#workout-list")
        click("#workout-open")
        page.wait_for_selector(".coach")
        assert "Apple Watch" in page.text_content("#review h1")
        assert "2 runs" in page.inner_text(".summary")
        nav("imports")
        page.set_input_files("#watch-day",fixtures/"sample-watch.json")
        page.wait_for_selector(".coach")
        assert "2 runs" in page.inner_text(".summary")
        nav("imports")
        page.set_input_files("#gpx",fixtures/"sample-oura.json")
        page.wait_for_selector(".error")
        assert not page.locator("#app[inert]").count()
        nav("video")
        page.set_input_files("#choose-clip",fixtures/"sample-coach.webm")
        page.wait_for_function("document.querySelector('#clip')?.readyState>=1")
        page.select_option("#rate","0.5")
        assert page.eval_on_selector("#clip","v=>v.playbackRate")==0.5
        click('[data-step="0.1"]')
        page.wait_for_function("document.querySelector('#clip').currentTime>0")
        click("#loop-start")
        assert page.is_enabled("#loop-end")
        page.locator("#clip").evaluate("v=>v.currentTime=0.6")
        click("#loop-end")
        page.wait_for_function("!document.querySelector('#clip').paused")
        page.wait_for_function("document.querySelector('#clip').currentTime>0.35")
        page.wait_for_function("document.querySelector('#clip').currentTime<0.3")
        snap("video")
        click("#loop-clear")
        assert page.is_disabled("#loop-end")
        click(".brand")
        click("#record")
        click("#gps-only")
        page.evaluate("fix(0);fix(1,80);fix(2);fix(2);loseGPS()")
        page.wait_for_selector("text=Retrying GPS",state="visible")
        page.evaluate("fix(3);fix(4)")
        page.wait_for_selector("text=4 GPS fixes")
        click("#pause")
        assert "paused" in page.inner_text("#live")
        assert page.is_disabled("#voice-on")
        click("#pause")
        page.evaluate("fix(5)")
        page.wait_for_selector("text=5 GPS fixes")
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
        click("#discard")
        page.wait_for_selector("#recover",state="detached")
        click("#record")
        click("#gps-only")
        click("#voice-on")
        page.wait_for_function("window.drill?.currentTime>0 && !drill.paused")
        page.evaluate("""async()=>{
            const points=(await (await fetch("fixtures/sample-day.json")).json()).geo;
            const realNow=Date.now;
            Date.now=()=>realNow()+502000;
            const end=Date.now()-1500;
            for(const p of points.slice(0,501)){
                injectFix({timestamp:end+p.t-points[500].t,coords:{latitude:p.lat,longitude:p.lon,
                  accuracy:5,altitude:p.altitudeM,speed:p.speedMps}})
            }
            const p=points[500];
            window.goDown=()=>injectFix({timestamp:end+1000,coords:{latitude:p.lat-0.0001,
              longitude:p.lon,accuracy:5,altitude:p.altitudeM-2,speed:10}})
        }""")
        page.wait_for_selector("#cue:not(:empty)")
        assert "shape" in page.inner_text("#cue").lower()
        assert "1 run ·" in page.inner_text("#live-stats")
        assert "shape.mp3" in page.evaluate("drill.src")
        page.wait_for_function("!drill.paused && drill.currentTime>0")
        snap("lift")
        page.evaluate("goDown()")
        page.wait_for_function("drill.paused && !document.querySelector('#cue').textContent")
        click("#stop")
        page.wait_for_selector(".coach")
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
