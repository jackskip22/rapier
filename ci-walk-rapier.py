#!/usr/bin/env python3
import json, os, re, subprocess, sys, time, xml.etree.ElementTree as ET
from pathlib import Path

pkg = os.environ["CI_DEBUG_PKG"]
play_bundle = os.environ.get("CI_PLAY_BUNDLE") == "1"
require_four_sync = os.environ.get("CI_REQUIRE_FOUR_SYNC", "false").lower() == "true"
upgrade_phase = os.environ.get("CI_UPGRADE_PHASE", "")
walk_part = os.environ.get("CI_WALK_PART", "all")

class PartSkip(Exception):
    pass

out = Path("ci-out")
(out / "logs").mkdir(parents=True, exist_ok=True)
shots = out / "screenshots"
shots.mkdir(parents=True, exist_ok=True)
ndjson = Path(os.environ.get("CI_RESULTS_NDJSON", str(out / "logs" / "results.ndjson")))
shot_prefix = os.environ.get("CI_SHOT_PREFIX", "")
test_prefix = os.environ.get("CI_TEST_PREFIX", "")

def run(cmd, check=True, timeout=60):
    return subprocess.run(cmd, capture_output=True, text=True, check=check, timeout=timeout)

def adb(*args, check=True, timeout=60):
    return run(["adb", *args], check=check, timeout=timeout)

def shot(name):
    p = shots / (shot_prefix + name)
    with p.open("wb") as fh:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=fh, check=True)
    return p

def dump_ui():
    for _ in range(3):
        adb("shell", "rm", "-f", "/sdcard/ui.xml", check=False)
        adb("shell", "uiautomator", "dump", "/sdcard/ui.xml", check=False)
        xml = adb("shell", "cat", "/sdcard/ui.xml", check=False).stdout
        if "<hierarchy" in xml:
            return xml
        time.sleep(0.5)
    return ""

CONTAINER_CLASSES = {
    "android.webkit.WebView",
    "android.app.Dialog",
    "android.widget.FrameLayout",
    "android.widget.LinearLayout",
    "android.view.ViewGroup",
}

def parse_nodes(xml_text):
    try:
        root = ET.fromstring(xml_text[xml_text.index("<"):])
    except Exception:
        return []
    nodes = []
    for node in root.iter("node"):
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.attrib.get("bounds", ""))
        if not m:
            continue
        x1, y1, x2, y2 = map(int, m.groups())
        if x2 <= x1 or y2 <= y1:
            continue
        nodes.append({
            "cls": node.attrib.get("class", ""),
            "res": node.attrib.get("resource-id", ""),
            "desc": node.attrib.get("content-desc", ""),
            "text": node.attrib.get("text", ""),
            "enabled": node.attrib.get("enabled", "true") == "true",
            "clickable": node.attrib.get("clickable", "false") == "true",
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "area": (x2 - x1) * (y2 - y1),
            "cx": (x1 + x2) // 2,
            "cy": (y1 + y2) // 2,
        })
    return nodes

def find_node(xml_text, *, res_id=None, desc=None, text=None, contains=None, prefer_top=False, on_screen=False):
    nodes = parse_nodes(xml_text)
    if on_screen:
        nodes = [n for n in nodes if 60 <= n["cy"] <= 2280 and 10 <= n["cx"] <= 1070]
    rank = (lambda n: (n["y1"], n["area"])) if prefer_top else (lambda n: n["area"])
    if res_id:
        matches = [n for n in nodes if n["res"] == res_id or n["res"].endswith("/" + res_id)]
        if matches:
            return min(matches, key=rank)
    leaf_nodes = [n for n in nodes if n["cls"] not in CONTAINER_CLASSES]
    if desc:
        dl = desc.lower()
        matches = [n for n in leaf_nodes if n["desc"].lower() == dl or n["text"].lower() == dl]
        if matches:
            return min(matches, key=rank)
    if text:
        tl = text.lower()
        matches = [n for n in leaf_nodes if n["text"].lower() in (tl,) or n["text"].lower().startswith(tl + " v") or n["desc"].lower() == tl]
        if matches:
            return min(matches, key=rank)
    if contains:
        cl = contains.lower()
        matches = [n for n in leaf_nodes if cl in n["text"].lower() or cl in n["desc"].lower()]
        if matches:
            return min(matches, key=rank)
    return None

def dismiss_system_dialog(xml_text):
    for n in parse_nodes(xml_text):
        if n["res"] in ("android:id/aerr_close", "android:id/aerr_wait"):
            adb("shell", "input", "tap", str(n["cx"]), str(n["cy"]), check=False)
            time.sleep(0.6)
            return True
    return False

def wait_for_node(timeout=25, **kw):
    deadline = time.time() + timeout
    last_xml = ""
    while time.time() < deadline:
        last_xml = dump_ui()
        if dismiss_system_dialog(last_xml):
            continue
        n = find_node(last_xml, **kw)
        if n:
            return n, last_xml
        time.sleep(0.8)
    return None, last_xml

def tap(node, settle=0.6):
    adb("shell", "input", "tap", str(node["cx"]), str(node["cy"]))
    if settle:
        time.sleep(settle)

CDP_JS = r"""
const [port, expr] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find(t => t.type === 'page') || list[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
const logs = []; let id = 0; const wait = new Map();
const send = (method, params = {}) => new Promise(r => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({id: i, method, params})); });
ws.onmessage = e => { const m = JSON.parse(e.data);
  if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
  else if (m.method === 'Log.entryAdded') logs.push({src: 'log', level: m.params.entry.level, text: m.params.entry.text, url: m.params.entry.url, line: m.params.entry.lineNumber});
  else if (m.method === 'Console.messageAdded') logs.push({src: 'console', level: m.params.message.level, text: m.params.message.text, url: m.params.message.url, line: m.params.message.line});
  else if (m.method === 'Runtime.exceptionThrown') logs.push({src: 'exception', text: JSON.stringify(m.params.exceptionDetails).slice(0, 2000)}); };
await new Promise(r => ws.onopen = r);
await send('Log.enable'); await send('Console.enable'); await send('Runtime.enable');
await new Promise(r => setTimeout(r, 1500));
const value = (await send('Runtime.evaluate', {expression: expr, returnByValue: true})).result?.result?.value;
console.log(JSON.stringify({url: page.url, value, logs}, null, 1));
ws.close(); process.exit(0);
"""

def page_probe(label, expr="JSON.stringify({title: document.title, boot: document.getElementById('rapier-boot-failure-detail')?.textContent || '', platform: typeof globalThis.RapierPlatform, files: typeof globalThis.RapierPlatform?.files?.exportArtifact, host: typeof globalThis.RapierHost, err: String(globalThis.__rapierBootError || globalThis._rapierBootError || '')})"):
    try:
        pid_now = adb("shell", "pidof", pkg, check=False).stdout.strip().split()[0]
        sock = f"webview_devtools_remote_{pid_now}"
        adb("forward", "tcp:9333", f"localabstract:{sock}", check=False)
        js = out / "logs" / "cdp.mjs"
        js.write_text(CDP_JS)
        res = run(["node", str(js), "9333", expr], check=False, timeout=40)
        (out / "logs" / f"page-{label}.json").write_text(res.stdout + ("\n" + res.stderr if res.stderr else ""))
        return res.stdout[:3000]
    except Exception as exc:
        return f"probe failed: {exc!r}"

def record(name, status, detail="", failure=""):
    if upgrade_phase == "before":
        name, status = "upgrade-before:" + name, ("INFO" if status == "FAIL" else status)
    if test_prefix:
        name = test_prefix + name
    row = {"name": name, "status": status, "detail": detail, "failure": failure}
    with ndjson.open("a") as fh:
        fh.write(json.dumps(row) + "\n")
    print(f"[{status}] {name}: {detail}")
    if failure:
        print("  " + failure)

walk = {
    "app": "rapier",
    "package": pkg,
    "requireFourSyncButtons": require_four_sync,
}
failed = False

def fail_step(name, message, xml_text=""):
    global failed
    failed = failed or upgrade_phase != "before"
    walk["fatal"] = message
    try:
        (out / "logs" / "logcat-crash.txt").write_text(adb("logcat", "-b", "crash", "-d", check=False, timeout=20).stdout)
    except Exception as log_exc:
        (out / "logs" / "logcat-crash.txt").write_text(f"crash buffer unavailable: {log_exc}\n")
    if xml_text:
        safe = re.sub(r"[^a-zA-Z0-9_-]+", "_", name)
        (out / "logs" / f"rapier-ui-fail-{safe}.xml").write_text(xml_text)
    try:
        shot(f"rapier-fail-{re.sub(r'[^a-zA-Z0-9_-]+', '_', name)}.png")
    except Exception:
        pass
    record(name, "FAIL", f"pkg={pkg}", message)

try:
    if not play_bundle:
        adb("shell", "pm", "clear", pkg, check=False)
    adb("shell", "pm", "grant", pkg, "android.permission.POST_NOTIFICATIONS", check=False)
    adb("logcat", "-c", check=False)
    adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity")

    settings_btn, xml = wait_for_node(40, res_id="btn-overflow", desc="settings")
    if not settings_btn:
        settings_btn, xml = wait_for_node(10, desc="notes settings")
    time.sleep(1.0)
    shot("rapier-01-launch.png")
    pid = adb("shell", "pidof", pkg, check=False).stdout.strip()
    if pid and not settings_btn and "opened in plain text" in xml:
        fail_step("walk:launch", "Full editor did not start: Rapier opened in plain text", xml)
        walk["pageAtFallback"] = page_probe("fallback")
        fb = {"fallback": True}
        try:
            adb("logcat", "-c", check=False)
            box = find_node(xml, contains="write here")
            if box:
                tap(box, settle=0.8)
            mark = "AND1save" + str(int(time.time()) % 100000)
            adb("shell", "input", "text", mark, check=False)
            time.sleep(1.0)
            btn = find_node(dump_ui(), text="save")
            fb["saveFound"] = bool(btn)
            before = adb("shell", "ls", "/sdcard/Download", check=False).stdout
            if btn:
                tap(btn, settle=0.5)
                up = False
                for _ in range(12):
                    x2 = dump_ui()
                    if "documentsui" in x2:
                        up = True
                        break
                    time.sleep(0.8)
                fb["picker"] = up
                shot("rapier-s-fallback-after-save.png")
                (out / "logs" / "save-fallback-after-tap.xml").write_text(x2)
                if up:
                    time.sleep(1.5)
                    x3 = dump_ui()
                    go = find_node(x3, res_id="container_save") or find_node(x3, res_id="button1") or find_node(x3, text="save")
                    if go:
                        tap(go, settle=4)
                    shot("rapier-s-fallback-after-picker.png")
            after = adb("shell", "ls", "/sdcard/Download", check=False).stdout
            fb["newFiles"] = [n for n in after.split() if n not in before.split()]
            fb["marked"] = any(mark in adb("shell", "cat", f"/sdcard/Download/{n}", check=False).stdout for n in fb["newFiles"])
        except Exception as exc:
            fb["error"] = repr(exc)
        (out / "logs" / "save-fallback-logcat.txt").write_text(adb("logcat", "-d", check=False, timeout=20).stdout)
        walk["save"] = [fb]
        record("walk:saveFallback", "PASS" if fb.get("marked") else "FAIL", json.dumps(fb)[:1500])
        raise SystemExit(1)
    if not pid or not settings_btn:
        fail_step("walk:launch", f"Launch failed (pid={pid!r}, settingsFound={bool(settings_btn)})", xml)
        raise SystemExit(1)
    walk["pid"] = pid
    record("walk:launch", "PASS", f"pkg={pkg} pid={pid}")
    walk["pageAtLaunch"] = page_probe("launch")
    (out / "logs" / "launch-logcat.txt").write_text(adb("logcat", "-b", "main,crash", "-d", check=False, timeout=60).stdout)
    wv = adb("shell", "dumpsys", "webviewupdate", check=False).stdout
    walk["webView"] = next((l.strip() for l in wv.splitlines() if "Current WebView package" in l), wv.strip()[:200])
    record("walk:webView", "INFO", walk["webView"])

    def mode_button(xml, res_id, word):
        return find_node(xml, res_id=res_id) or find_node(xml, text=word, on_screen=True)

    def first_tap(label, res_id, word, opened, seconds=60):
        adb("logcat", "-b", "main", "-c", check=False)
        start_pid = adb("shell", "pidof", pkg, check=False).stdout.strip()
        btn, xml = wait_for_node(10, res_id="btn-overflow", desc="settings")
        if btn:
            tap(btn, settle=1.0)
        mode = None
        for attempt in range(24):
            xml = dump_ui()
            mode = mode_button(xml, res_id, word)
            if mode:
                break
            if attempt in (8, 16):
                btn = find_node(xml, res_id="btn-overflow") or find_node(xml, desc="settings")
                if btn:
                    tap(btn, settle=1.0)
            time.sleep(0.8)
        if not mode:
            (out / "logs" / f"first-{label}-no-button.xml").write_text(xml)
            return {"step": label, "outcome": f"#{res_id} not found", "ok": False}
        page_probe(f"part-watch-{label}", "(()=>{window.__rapierPartSaid=[];if(!window.__rapierPartWatch){window.__rapierPartWatch=new MutationObserver(()=>{"
                   "const p=document.querySelector('.rapier-progress');if(!p||!p.getClientRects().length)return;const b=p.getBoundingClientRect(),y=b.top+b.height/2,"
                   "t=document.elementFromPoint(b.left+b.width/2,y);if(!t||!p.contains(t)||y<innerHeight/3||y>innerHeight*2/3)return;"
                   "const w=p.textContent.replace(/\\s+/g,' ').trim();if(w&&!window.__rapierPartSaid.includes(w))window.__rapierPartSaid.push(w);});"
                   "window.__rapierPartWatch.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});}return 'armed';})()")
        tap(mode, settle=0)
        seen, timeline, outcome = [], [], "did not open"
        for second in range(seconds):
            time.sleep(1)
            now_pid = adb("shell", "pidof", pkg, check=False).stdout.strip()
            xml = dump_ui()
            words = [n["text"] or n["desc"] for n in parse_nodes(xml) if (n["text"] or n["desc"])]
            loading = [w for w in words if re.search(r"download|loading|\d+ ?%", w, re.I)][:4]
            seen.extend(w for w in loading if w not in seen)
            timeline.append({"s": second + 1, "pid": now_pid, "loading": loading})
            if second in (0, 2, 5):
                shot(f"rapier-p-{label}-{second + 1}s.png")
            if now_pid != start_pid:
                outcome = "the app died" if not now_pid else f"the app restarted (pid {start_pid} -> {now_pid})"
                break
            if opened(xml):
                outcome = "opened"
                break
        shot(f"rapier-p-{label}-end.png")
        (out / "logs" / f"first-{label}-logcat.txt").write_text(adb("logcat", "-d", check=False, timeout=20).stdout)
        (out / "logs" / f"first-{label}-end.xml").write_text(xml)
        fatal = adb("logcat", "-d", "-s", "AndroidRuntime:E", check=False).stdout
        crashed = "FATAL EXCEPTION" in fatal and re.search(r"Process: " + re.escape(pkg) + r"(?![\w.])", fatal) is not None
        try:
            popup = json.loads(json.loads(page_probe(f"part-said-{label}", "JSON.stringify(window.__rapierPartSaid||[])")).get("value") or "[]")
        except Exception:
            popup = []
        popup_ok = label != "notes" or not play_bundle or any("Notes" in w for w in popup)
        return {"step": label, "outcome": outcome, "ok": outcome == "opened" and not crashed and popup_ok, "fatal": fatal[-1500:] if crashed else "",
                "popupSaid": popup, **({} if popup_ok else {"problem": "no popup stood mid-screen while Notes came from Google Play"}),
                "loadingWords": seen, "seconds": len(timeline), "timeline": timeline}

    def back_to_docs():
        if not adb("shell", "pidof", pkg, check=False).stdout.strip():
            adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity", check=False)
            time.sleep(3)
        for _ in range(5):
            xml = dump_ui()
            docs = mode_button(xml, "settings-docs-btn", "docs")
            if docs:
                tap(docs, settle=2.0)
                if find_node(dump_ui(), res_id="btn-overflow", desc="settings"):
                    return True
                continue
            settings = find_node(xml, res_id="btn-overflow", desc="settings") or find_node(xml, desc="notes settings")
            if settings:
                tap(settings, settle=1.0)
            else:
                adb("shell", "input", "keyevent", "KEYCODE_ESCAPE", check=False)
                time.sleep(0.8)
        return False

    notes_shown = lambda xml: bool(find_node(xml, desc="add a note") or find_node(xml, contains="rapier notes"))
    jxl_shown = lambda xml: any(n["res"].split("/")[-1].startswith("rapier-jxl") for n in parse_nodes(xml))
    walk["firstTaps"] = []
    for label, res_id, word, opened in (("notes", "settings-notes-btn", "notes", notes_shown), ("jxl", "settings-jxl-btn", "JPEG XL", jxl_shown)):
        r = first_tap(label, res_id, word, opened)
        walk["firstTaps"].append(r)
        record(f"walk:firstTap:{label}", "PASS" if r["ok"] else "FAIL", json.dumps({k: v for k, v in r.items() if k != "timeline"})[:1500])
        if not r["ok"]:
            failed = True
        back_to_docs()
    (out / "logs" / "first-taps.json").write_text(json.dumps(walk["firstTaps"], indent=2) + "\n")

    def picker_up(xml_text):
        return "documentsui" in xml_text

    def settings_open(xml_text):
        return find_node(xml_text, res_id="settings-save-btn") is not None or find_node(xml_text, desc="close settings") is not None

    def control(res_id, word, timeout=6):
        node, xml = wait_for_node(timeout, res_id=res_id)
        if not node:
            node, xml = wait_for_node(2, text=word)
        return node, xml

    def hide_keyboard():
        adb("shell", "input", "keyevent", "KEYCODE_ESCAPE", check=False)
        time.sleep(0.8)

    def front():
        top = adb("shell", "dumpsys", "activity", "activities", check=False).stdout
        line = next((l for l in top.splitlines() if "topResumedActivity" in l or "ResumedActivity" in l), "")
        if pkg not in line:
            adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity", check=False)
            time.sleep(3)
            return False
        return True

    def open_settings():
        hide_keyboard()
        walk.setdefault("broughtBack", 0)
        if not front():
            walk["broughtBack"] += 1
        for _ in range(3):
            xml = dump_ui()
            if settings_open(xml):
                return True
            btn, xml = wait_for_node(10, res_id="btn-overflow", desc="settings")
            if not btn:
                return False
            tap(btn, settle=1.0)
            node, xml = wait_for_node(6, desc="close settings")
            if node:
                return True
        (out / "logs" / "save-settings-not-open.xml").write_text(xml)
        return False

    def close_settings():
        for _ in range(3):
            xml = dump_ui()
            if not settings_open(xml):
                return
            c = find_node(xml, desc="close settings")
            if c:
                tap(c, settle=0.8)
            else:
                hide_keyboard()

    typed = {}
    ANSWERS = ("auto-save the original file", "Saved ", "Already saved", "Not saved", "Not saved yet")
    typed_seen = {}

    def seen_answers(xml, keyboard=False):
        nodes = parse_nodes(xml)
        height = max((n["y2"] for n in nodes), default=2400)
        out = []
        for n in nodes:
            words = n["text"] or n["desc"]
            if not words or not any(a in words for a in ANSWERS):
                continue
            if n["x2"] - n["x1"] < 100 or n["y2"] - n["y1"] < 24:
                continue
            low, high = (height * 0.15, height * 0.6) if keyboard else (height / 3, height * 2 / 3)
            out.append({"words": words[:160], "cy": n["cy"], "middle": low < n["cy"] < high})
        return out

    TICK_WATCH = ("(()=>{window.__rapierTicks=0;if(!window.__rapierTickWatch){window.__rapierTickWatch=new MutationObserver(()=>{"
                  "const m=document.getElementById('filename-dirty');if(m&&m.dataset.state==='saved'&&!m.hidden&&m.getClientRects().length)"
                  "window.__rapierTicks++;});window.__rapierTickWatch.observe(document.body,{subtree:true,childList:true,characterData:true,"
                  "attributes:true,attributeFilter:['data-state','hidden']});}return 'armed';})()")

    ANSWER_WATCH = ("(()=>{window.__rapierAnswersSeen=[];if(!window.__rapierAnswerWatch){const look=()=>{const h=(visualViewport||{}).height||innerHeight;"
                    "for(const el of document.querySelectorAll('.toast,[role=status],[role=alert]')){const w=el.textContent.replace(/\\s+/g,' ').trim();"
                    "if(!w||!el.getClientRects().length||el.closest('[data-rapier-transient-state=\"waiting\"]'))continue;"
                    "const b=el.getBoundingClientRect();if(b.width<40||b.height<10)continue;const x=b.left+Math.min(40,b.width/2),y=b.top+b.height/2;"
                    "el.style.pointerEvents='auto';const t=document.elementFromPoint(x,y);el.style.removeProperty('pointer-events');"
                    "const middle=!!t&&el.contains(t)&&y>h*0.15&&y<h*0.85;"
                    "if(!window.__rapierAnswersSeen.some(a=>a.words===w&&a.middle===middle))window.__rapierAnswersSeen.push({words:w.slice(0,160),cy:Math.round(y),middle,page:true});}};"
                    "window.__rapierAnswerWatch=new MutationObserver(look);window.__rapierAnswerWatch.observe(document.body,{subtree:true,childList:true,"
                    "characterData:true,attributes:true,attributeFilter:['class','hidden','open','role','data-rapier-transient-state']});}return 'armed';})()")

    def answers_noted():
        try:
            rows = json.loads(json.loads(page_probe("answers", "JSON.stringify(window.__rapierAnswersSeen||[])")).get("value") or "[]")
        except Exception:
            return []
        return [r for r in rows if any(a in r.get("words", "") for a in ANSWERS)]

    def ticks_counted():
        try:
            return int(json.loads(page_probe("ticks", "String(window.__rapierTicks||0)")).get("value") or 0)
        except Exception:
            return 0

    def tick_seen(xml):
        return any(n["res"] == "filename-dirty" and ("\u2713" in (n["text"] or "") or (n["desc"] or "").lower() == "saved"
                                                     or (n["text"] or "").lower() == "saved") for n in parse_nodes(xml))

    def chars_now():
        if not open_settings():
            return None
        node, _ = wait_for_node(4, res_id="stat-chars")
        close_settings()
        try:
            return int(node["text"].replace(",", "")) if node else None
        except ValueError:
            return None

    def edit(mark):
        standing = parse_nodes(dump_ui())
        if any("Unsaved changes to" in (n["text"] or "") for n in standing):
            close = next((n for n in standing if (n["desc"] or "").lower() == "dismiss"), None)
            if close:
                tap(close, settle=0.8)
        before = chars_now()
        lines = [n for n in parse_nodes(dump_ui()) if n["text"].strip() and n["cls"] not in CONTAINER_CLASSES
                 and n["cls"] not in ("android.widget.Button", "android.widget.EditText")
                 and 300 <= n["cy"] <= 2200 and n["x1"] < 540]
        last = max(lines, key=lambda n: n["cy"]) if lines else None
        spots = ([(last["x2"] - 4, last["cy"])] if last else []) + [(540, 420), (540, 700), (300, 900)]
        typed[mark] = False
        for x, y in spots:
            adb("shell", "input", "tap", str(x), str(y), check=False)
            time.sleep(1.2)
            adb("shell", "input", "keyevent", "KEYCODE_MOVE_END", check=False)
            seen = typed_seen.setdefault(mark, {"answers": [], "tick": False})
            if "watch" not in seen:
                seen["watch"] = page_probe("tick-watch", TICK_WATCH)[:40]
            seen["answerWatch"] = page_probe("answer-watch", ANSWER_WATCH)[:40]
            for at in range(0, len(mark), 4):
                adb("shell", "input", "text", mark[at:at + 4], check=False)
                time.sleep(0.25)
            for _ in range(10):
                xml_now = dump_ui()
                seen["answers"] += [a for a in seen_answers(xml_now, keyboard=True) if a not in seen["answers"]]
                seen["tick"] = seen["tick"] or tick_seen(xml_now)
                if seen["tick"] or any("can't auto-save" in a["words"] for a in seen["answers"]):
                    break
                time.sleep(0.6)
            seen["answers"] += [a for a in answers_noted() if a not in seen["answers"]]
            if not seen["tick"]:
                seen["ticksCounted"] = ticks_counted()
                seen["tick"] = seen["ticksCounted"] > 0
            shot(f"rapier-s-typed-{mark}.png")
            xml_now = dump_ui()
            stray = "nothing matches" in xml_now
            mark_seen = mark in xml_now
            hide_keyboard()
            if stray:
                hide_keyboard()
            after = chars_now()
            if not stray and (mark_seen or (before is not None and after is not None and after >= before + len(mark))):
                typed[mark] = True
                break
            before = after if after is not None else before
        hide_keyboard()
        return typed[mark]

    def downloads():
        names = [l for l in adb("shell", "ls", "-1", "/sdcard/Download", check=False).stdout.splitlines() if l.strip()]
        return {n: adb("shell", "md5sum", f"'/sdcard/Download/{n}'", check=False).stdout.split(" ")[0] for n in names}

    def read_download(name):
        return adb("shell", "cat", f"'/sdcard/Download/{name}'", check=False).stdout

    def picker_save(xml):
        time.sleep(1.5)
        xml = dump_ui()
        go = find_node(xml, res_id="button1") or find_node(xml, res_id="container_save") \
            or find_node(xml, text="save") or find_node(xml, contains="save")
        if not go or not go["enabled"]:
            roots = find_node(xml, desc="show roots") or find_node(xml, desc="Show roots")
            if roots:
                tap(roots, settle=1.0)
                d = find_node(dump_ui(), text="downloads")
                if d:
                    tap(d, settle=1.5)
            xml = dump_ui()
            go = find_node(xml, res_id="button1") or find_node(xml, res_id="container_save") \
                or find_node(xml, text="save") or find_node(xml, contains="save")
        xml2 = ""
        if go:
            tap(go, settle=1.0)
            xml2 = dump_ui()
            if picker_up(xml2):
                ok = find_node(xml2, res_id="button1") or find_node(xml2, text="ok") or find_node(xml2, text="replace")
                if ok:
                    tap(ok, settle=1.0)
                    xml2 = dump_ui()
        return bool(go), xml2

    def find_mediastore_id(name):
        path = f"/storage/emulated/0/Download/{name}"
        adb("shell", "content", "call", "--uri", "content://media/external/file", "--method", "scan_file", "--arg", path, check=False)
        adb("shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", f"file://{path}", check=False)
        last_rows = ""
        for _ in range(15):
            last_rows = adb("shell", "content", "query", "--uri", "content://media/external/file",
                            "--projection", "_id:_display_name:_data", check=False).stdout
            for line in last_rows.splitlines():
                if f"_display_name={name}" in line or line.rstrip().endswith(f"/{name}") or f"/{name}," in line:
                    m_id = re.search(r"_id=(\d+)", line)
                    if m_id:
                        return m_id.group(1), last_rows
            time.sleep(1)
        return None, last_rows

    def save_attempt(label, res_id, word, mark, expect_file=None):
        first = typed_seen.get(mark)
        if first is not None and not first.get("tick"):
            first["ticksBeforeSave"] = ticks_counted()
            first["tick"] = first["ticksBeforeSave"] > 0
        adb("logcat", "-c", check=False)
        if not open_settings():
            shot(f"rapier-s-{label}-no-settings.png")
            return {"step": label, "outcome": "settings did not open"}
        node, xml = control(res_id, word)
        if not node:
            (out / "logs" / f"save-{label}-settings.xml").write_text(xml)
            shot(f"rapier-s-{label}-no-control.png")
            return {"step": label, "outcome": f"control #{res_id} not found"}
        before = downloads()
        tap(node, settle=0.5)
        seen_picker = False
        line_seen = False
        xml = ""
        answers = []
        for _ in range(10):
            xml = dump_ui()
            answers += [a for a in seen_answers(xml) if a not in answers]
            line_seen = line_seen or any("auto-save the original file" in a["words"] and a["middle"] for a in answers)
            if picker_up(xml):
                seen_picker = True
                break
            if any(a["middle"] for a in answers):
                break
            time.sleep(0.8)
        shot(f"rapier-s-{label}-after-tap.png")
        (out / "logs" / f"save-{label}-after-tap.xml").write_text(xml)
        result = {"step": label, "picker": seen_picker, "lineSeen": line_seen, "typed": typed.get(mark),
                  "firstChange": typed_seen.get(mark)}
        if seen_picker:
            result["pickerSaveButton"], picker_xml = picker_save(xml)
            if picker_xml and not picker_up(picker_xml):
                answers += [a for a in seen_answers(picker_xml) if a not in answers]
            for _ in range(6):
                if any(a["middle"] for a in answers):
                    break
                answers += [a for a in seen_answers(dump_ui()) if a not in answers]
                if any(a["middle"] for a in answers):
                    break
                time.sleep(0.5)
            result["pickerStillUp"] = picker_up(dump_ui())
            shot(f"rapier-s-{label}-after-picker.png")
        else:
            time.sleep(3)
            shot(f"rapier-s-{label}-no-picker.png")
        result["answers"] = answers
        result["answerSeen"] = any(a["middle"] for a in answers)
        after = downloads()
        changed = [n for n in after if before.get(n) != after[n]]
        result["changedFiles"] = changed
        result["wroteMark"] = [n for n in changed if mark in read_download(n)]
        if expect_file:
            result["expectFile"] = expect_file
            result["expectFileHasMark"] = mark in read_download(expect_file)
        texts = [n["text"] or n["desc"] for n in parse_nodes(dump_ui()) if (n["text"] or n["desc"]) and len(n["text"] or n["desc"]) < 120]
        result["screenWords"] = [t for t in texts if "save" in t.lower() or "not" in t.lower() or "error" in t.lower() or "another app" in t.lower()][:20]
        (out / "logs" / f"save-{label}-logcat.txt").write_text(adb("logcat", "-d", check=False, timeout=20).stdout)
        return result

    def open_existing(name):
        if not open_settings():
            return "settings did not open"
        node, xml = wait_for_node(6, text="open")
        if not node:
            return "OPEN not found"
        tap(node, settle=1.5)
        for _ in range(10):
            xml = dump_ui()
            if picker_up(xml):
                break
            time.sleep(0.8)
        if not picker_up(xml):
            shot("rapier-s-open-no-picker.png")
            return "no open picker"
        listed = find_node(xml, desc="List view") or find_node(xml, res_id="sub_menu_list")
        if listed:
            tap(listed, settle=1.5)
            xml = dump_ui()
        f = find_node(xml, text=name)
        if not f:
            roots = find_node(xml, desc="show roots") or find_node(xml, desc="Show roots")
            if roots:
                tap(roots, settle=1.0)
                d = find_node(dump_ui(), text="downloads")
                if d:
                    tap(d, settle=1.5)
            f, xml = wait_for_node(8, text=name)
        shot("rapier-s-open-picker.png")
        if not f:
            (out / "logs" / "save-open-picker.xml").write_text(xml)
            adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
            return f"{name} not shown in picker"
        tap(f, settle=3)
        chosen = dump_ui()
        if picker_up(chosen):
            confirm = find_node(chosen, res_id="action_menu_open") or find_node(chosen, text="open")
            if confirm:
                tap(confirm, settle=3)
        if picker_up(dump_ui()):
            listed = find_node(dump_ui(), desc="List view") or find_node(dump_ui(), res_id="sub_menu_list")
            if listed:
                tap(listed, settle=1.5)
                f = find_node(dump_ui(), text=name)
                if f:
                    tap(f, settle=3)
        if picker_up(dump_ui()):
            f = find_node(dump_ui(), text=name)
            if f:
                tap(f, settle=0.5)
                adb("shell", "input", "keyevent", "KEYCODE_ENTER", check=False)
                time.sleep(3)
        shot("rapier-s-open-opened.png")
        if picker_up(dump_ui()):
            (out / "logs" / "save-open-stuck.xml").write_text(dump_ui())
            adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
            return "picker stayed open"
        return "opened"

    save_report = []
    try:
        if walk_part == "screens":
            raise PartSkip()
        if upgrade_phase == "before":
            adb("shell", "sh", "-c", "'printf \"# Upgrade file\\n\\nBefore the update.\\n\" > /sdcard/Download/upgrade-file.md'", check=False)
            adb("shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
                "-d", "file:///sdcard/Download/upgrade-file.md", check=False)
            close_settings()
            opened = open_existing("upgrade-file.md")
            save_report.append({"step": "upgrade-before-open", "outcome": opened})
            if opened == "opened":
                mb = "AND1old" + str(int(time.time()) % 100000)
                edit(mb)
                save_report.append(save_attempt("upgrade-before-save", "settings-save-btn", "save", mb, expect_file="upgrade-file.md"))
                close_settings()
                edit("AND1oldtail" + str(int(time.time()) % 100000))
            walk["upgradeBefore"] = save_report
            for r in save_report:
                record(f"walk:save:{r.get('step')}", "INFO", json.dumps(r)[:1500])
            (out / "logs" / "upgrade-before.json").write_text(json.dumps(save_report, indent=2) + "\n")
            raise SystemExit(0)
        if upgrade_phase == "after":
            vc = re.findall(r"versionCode=(\d+)", adb("shell", "dumpsys", "package", pkg, check=False).stdout)
            close_settings()
            shot("rapier-s-upgrade-reopened.png")
            reopened = "Upgrade file" in dump_ui() or "Before the update" in dump_ui()
            row = {"step": "upgrade-reopened", "outcome": "reopened" if reopened else "not reopened", "versionCodes": vc[:3]}
            if not reopened:
                row["opened"] = open_existing("upgrade-file.md")
            save_report.append(row)
            if reopened or row.get("opened") == "opened":
                ma = "AND1upd" + str(int(time.time()) % 100000)
                edit(ma)
                save_report.append(save_attempt("upgrade-save", "settings-save-btn", "save", ma, expect_file="upgrade-file.md"))
                close_settings()
                mc = "AND1updas" + str(int(time.time()) % 100000)
                edit(mc)
                save_report.append(save_attempt("upgrade-saveas", "settings-save-as-btn", "save as", mc))
                close_settings()
        new_outcome = "settings did not open"
        if open_settings():
            new_btn, xml = wait_for_node(6, text="new")
            if not new_btn:
                new_outcome = "NEW not found"
            else:
                tap(new_btn, settle=2.0)
                close_settings()
                hide_keyboard()
                node, xml = wait_for_node(6, contains="untitled")
                new_outcome = "untitled" if node else "no untitled document"
        shot("rapier-s-new.png")
        save_report.append({"step": "new", "outcome": new_outcome})
        m1 = "AND1one" + str(int(time.time()) % 100000)
        edit(m1)
        shot("rapier-s-0-edited.png")
        r1 = save_attempt("save", "settings-save-btn", "save", m1)
        save_report.append(r1)
        first = (r1.get("wroteMark") or [None])[0]
        m2 = "AND1two" + str(int(time.time()) % 100000)
        edit(m2)
        save_report.append(save_attempt("save-again", "settings-save-btn", "save", m2, expect_file=first))
        m3 = "AND1three" + str(int(time.time()) % 100000)
        edit(m3)
        save_report.append(save_attempt("saveas", "settings-save-as-btn", "save as", m3))
        adb("shell", "sh", "-c", "'printf \"# Owner file\\n\\nHello.\\n\" > /sdcard/Download/owner-file.md'", check=False)
        find_mediastore_id("owner-file.md")
        close_settings()
        opened = open_existing("owner-file.md")
        save_report.append({"step": "open", "outcome": opened})
        if opened == "opened":
            m4 = "AND1four" + str(int(time.time()) % 100000)
            edit(m4)
            save_report.append(save_attempt("save-opened", "settings-save-btn", "save", m4, expect_file="owner-file.md"))
        adb("shell", "sh", "-c", "'printf \"# Viewed file\\n\\nFrom Files.\\n\" > /sdcard/Download/viewed-file.md'", check=False)
        mid, rows = find_mediastore_id("viewed-file.md")
        if not mid:
            save_report.append({"step": "view", "outcome": "no MediaStore row", "rows": rows[-300:]})
        else:
            uri = f"content://media/external/file/{mid}"
            adb("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", uri, "-t", "text/markdown",
                "--grant-read-uri-permission", "-p", pkg, check=False)
            time.sleep(4)
            shot("rapier-s-view-opened.png")
            shown = "Viewed file" in dump_ui() or "From Files" in dump_ui()
            save_report.append({"step": "view", "outcome": "opened" if shown else "not shown", "uri": uri})
            m5 = "AND1five" + str(int(time.time()) % 100000)
            edit(m5)
            save_report.append(save_attempt("save-viewed", "settings-save-btn", "save", m5, expect_file="viewed-file.md"))
            m6 = "AND1six" + str(int(time.time()) % 100000)
            edit(m6)
            save_report.append(save_attempt("saveas-viewed", "settings-save-as-btn", "save as", m6))
        for label, action, grants in (("view-read", "VIEW", ["--grant-read-uri-permission"]),
                                      ("view-readwrite", "VIEW", ["--grant-read-uri-permission", "--grant-write-uri-permission"])):
            name = f"handoff-{label}.md"
            adb("shell", "sh", "-c", f"'printf \"# Handed over\\n\\n{label}.\\n\" > /sdcard/Download/{name}'", check=False)
            mid, _ = find_mediastore_id(name)
            if not mid:
                save_report.append({"step": f"handoff-{label}", "outcome": "no MediaStore row"})
                continue
            uri = f"content://media/external/file/{mid}"
            target = ["-d", uri, "-t", "text/markdown"] if action == "VIEW" else ["-t", "text/markdown", "--eu", "android.intent.extra.STREAM", uri]
            adb("shell", "am", "start", "-W", "-a", f"android.intent.action.{action}", *target, *grants, "-p", pkg, check=False)
            time.sleep(4)
            shot(f"rapier-s-handoff-{label}-opened.png")
            if "Handed over" not in dump_ui():
                save_report.append({"step": f"handoff-{label}", "outcome": "not shown", "uri": uri})
                continue
            mark = "AND1" + label.replace("-", "") + str(int(time.time()) % 100000)
            edit(mark)
            r = save_attempt(f"handoff-{label}", "settings-save-btn", "save", mark, expect_file=name)
            r["handoff"] = {"action": action, "grants": grants, "uri": uri}
            save_report.append(r)
        def resumed_here():
            top = adb("shell", "dumpsys", "activity", "activities", check=False).stdout
            line = next((l for l in top.splitlines() if "topResumedActivity" in l or "ResumedActivity" in l), "")
            return pkg in line

        back_rule = Path("ci-back-rule").read_text().strip() if Path("ci-back-rule").exists() else ""
        bname = "back-file.md"
        adb("shell", "sh", "-c", f"'printf \"# Back file\\n\\nBefore Back.\\n\" > /sdcard/Download/{bname}'", check=False)
        mid_b, _ = find_mediastore_id(bname)
        brow = {"step": "back-changed", "rule": back_rule or "unset"}
        if not mid_b:
            brow["outcome"] = "no MediaStore row"
        else:
            adb("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", f"content://media/external/file/{mid_b}",
                "-t", "text/markdown", "--grant-read-uri-permission", "-p", pkg, check=False)
            time.sleep(4)
            bmark = "AND1back" + str(int(time.time()) % 100000)
            edit(bmark)
            close_settings()
            line_b = find_node(dump_ui(), contains=bmark)
            if line_b:
                adb("shell", "input", "tap", str(line_b["x2"] - 4), str(line_b["cy"]), check=False)
                time.sleep(1.2)
                adb("shell", "input", "keyevent", "KEYCODE_MOVE_END", check=False)
                adb("shell", "input", "text", "z", check=False)
                time.sleep(1.5)
            shot("rapier-s-back-0-typing.png")
            BACK_PROBE = ("JSON.stringify({editing: [...(document.querySelector('.block-wrapper--editing')?.classList || [])].join(' '),"
                          "active: String(document.activeElement?.className || document.activeElement?.tagName || '').slice(0, 60),"
                          "dialogs: [...document.querySelectorAll('dialog[open]')].map(d => d.id),"
                          "notices: [...document.querySelectorAll('#toast-root .toast')].map(t => t.textContent.slice(0, 60)),"
                          "viewport: Math.round(visualViewport.height) + '/' + innerHeight})")
            asked, left, qmid, judged, presses = False, False, False, None, []
            for press in range(1, 5):
                ime = adb("shell", "dumpsys", "input_method", check=False).stdout
                shown = re.findall(r"\bmInputShown=(\w+)", ime)
                kb = shown[-1] == "true" if shown else bool(re.search(r"\b(mIsInputViewShown|isInputViewShown)=true", ime))
                row = {"press": press, "keyboardUp": kb, "ime": sorted({m for m in re.findall(r"\b(?:mInputShown|mIsInputViewShown|isInputViewShown)=\w+", ime)}),
                       "page": page_probe(f"back-{press}", BACK_PROBE)[:400]}
                if judged is None and not kb:
                    judged = press
                adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
                for _ in range(8):
                    time.sleep(0.6)
                    if not resumed_here():
                        left = True
                        break
                    xml_b = dump_ui()
                    q = find_node(xml_b, text="not saved")
                    if q:
                        asked = True
                        height = max((n["y2"] for n in parse_nodes(xml_b)), default=2400)
                        qmid = height / 4 < q["cy"] < height * 3 / 4
                        shot("rapier-s-back-question.png")
                        break
                row.update({"left": left, "asked": asked})
                presses.append(row)
                if not left:
                    shot(f"rapier-s-back-{press}.png")
                if left or asked:
                    break
            answered = presses[-1]["press"] if (left or asked) else None
            brow.update({"presses": presses, "judgedBack": judged, "answeredOnBack": answered, "asked": asked and answered == judged,
                         "questionMidScreen": qmid, "leftAtOnce": left and answered == judged})
            if asked:
                lv = find_node(dump_ui(), text="leave")
                brow["leaveButton"] = bool(lv)
                if lv:
                    tap(lv, settle=0.5)
                    for _ in range(10):
                        if not resumed_here():
                            left = True
                            break
                        time.sleep(0.5)
                brow["leftAfterLeave"] = left
            (out / "logs" / "back-leave-logcat.txt").write_text(adb("logcat", "-d", "-t", "400", check=False, timeout=20).stdout)
            adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity", check=False)
            time.sleep(4)
            brow["reopenState"] = page_probe("back-reopen", "JSON.stringify({title: document.title, local: Object.keys(localStorage).sort(),"
                                             " notices: [...document.querySelectorAll('#toast-root > *')].filter(n => !n.hidden).map(n => n.textContent.replace(/\\s+/g, ' ').trim().slice(0, 60))})")[:1500]
            back_seen, kept_mid = False, False
            for _ in range(8):
                xml_b = dump_ui()
                back_seen = back_seen or bmark in xml_b
                kept = find_node(xml_b, contains="unsaved changes kept")
                if kept and kept["x2"] - kept["x1"] >= 100:
                    height = max((n["y2"] for n in parse_nodes(xml_b)), default=2400)
                    kept_mid = kept_mid or height / 3 < kept["cy"] < height * 2 / 3
                if back_seen and kept_mid:
                    break
                time.sleep(0.6)
            shot("rapier-s-back-reopened.png")
            brow.update({"changeBack": back_seen, "keptLineMidScreen": kept_mid, "typed": typed.get(bmark)})
        save_report.append(brow)
        if back_rule == "docs":
            srow = {"step": "back-saved"}
            close_settings()
            srow["opened"] = open_existing("owner-file.md")
            if srow["opened"] == "opened":
                smark = "AND1bsaved" + str(int(time.time()) % 100000)
                edit(smark)
                close_settings()
                time.sleep(3)
                for _ in range(2):
                    ime = adb("shell", "dumpsys", "input_method", check=False).stdout
                    shown = re.findall(r"\bmInputShown=(\w+)", ime)
                    if not (shown and shown[-1] == "true"):
                        break
                    adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
                    time.sleep(1.2)
                adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
                sleft, sasked = False, False
                for _ in range(10):
                    time.sleep(0.6)
                    if not resumed_here():
                        sleft = True
                        break
                    if find_node(dump_ui(), text="not saved"):
                        sasked = True
                        shot("rapier-s-back-saved-asked.png")
                        break
                srow.update({"typed": typed.get(smark), "leftAtOnce": sleft, "asked": sasked,
                             "fileHasMark": smark in read_download("owner-file.md")})
                adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity", check=False)
                time.sleep(3)
            save_report.append(srow)
        doc = "content://com.android.externalstorage.documents/document/primary%3ADownload%2Fviewed-file.md"
        adb("shell", "am", "start", "-a", "android.intent.action.OPEN_DOCUMENT", "-c", "android.intent.category.OPENABLE",
            "-t", "'text/*'", "--eu", "android.provider.extra.INITIAL_URI", doc, check=False)
        time.sleep(3)
        xml = dump_ui()
        shot("rapier-s-open-document-initial-uri.png")
        save_report.append({"step": "initialUri", "outcome": "opened" if picker_up(xml) else "no picker",
                            "showsFile": "viewed-file.md" in xml, "inDownload": "Download" in xml})
        adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
        time.sleep(1)
    except PartSkip:
        pass
    except Exception as exc:
        save_report.append({"error": repr(exc)})
    walk["save"] = save_report
    (out / "logs" / "save-report.json").write_text(json.dumps(save_report, indent=2) + "\n")
    notice = "Rapier is open from another app and can't auto-save the original file"
    for r in save_report:
        ok = bool(r.get("expectFileHasMark")) if "expectFile" in r else bool(r.get("wroteMark"))
        if r.get("step") == "new":
            ok = r.get("outcome") == "untitled"
        if r.get("typed") is False:
            ok = False
            r["outcome"] = "typing did not land"
        if str(r.get("step", "")).startswith("handoff-"):
            first = any(notice in a["words"] and a["middle"] for a in (r.get("firstChange") or {}).get("answers", []))
            ok = bool(r.get("expectFileHasMark")) or (first and r.get("lineSeen") and not r.get("changedFiles") and not r.get("picker")) \
                or (bool(r.get("picker")) and bool(r.get("wroteMark")))
        if r.get("step") == "save-viewed":
            ok = not r.get("picker") and not r.get("changedFiles") and bool(r.get("lineSeen"))
        if r.get("step") in ("save", "save-again", "saveas", "save-opened", "saveas-viewed", "upgrade-save", "upgrade-saveas") and ok and not r.get("answerSeen"):
            ok = False
            r["outcome"] = "written, but no answer seen mid-screen"
        if r.get("step") == "back-changed":
            rule = r.get("rule")
            came_back = bool(r.get("changeBack"))
            if rule == "A":
                ok = not r.get("asked") and bool(r.get("leftAtOnce")) and came_back and bool(r.get("keptLineMidScreen"))
            elif rule in ("B", "docs"):
                ok = bool(r.get("asked")) and bool(r.get("questionMidScreen")) and bool(r.get("leftAfterLeave")) and came_back
            else:
                record("walk:save:back-changed", "INFO", json.dumps(r)[:1500])
                continue
        if r.get("step") == "back-saved":
            ok = bool(r.get("typed")) and bool(r.get("leftAtOnce")) and not r.get("asked") and bool(r.get("fileHasMark"))
        if r.get("step") == "upgrade-reopened":
            ok = r.get("outcome") == "reopened" or r.get("opened") == "opened"
        if r.get("step") in ("save-opened", "upgrade-save") and ok and not (r.get("firstChange") or {}).get("tick"):
            ok = False
            r["outcome"] = "no autosave tick seen"
        record(f"walk:save:{r.get('step', 'error')}", "PASS" if ok else ("INFO" if r.get("step") in ("open", "view", "initialUri") and r.get("outcome") == "opened" else "FAIL"),
               json.dumps(r)[:1500])
        if not ok and not (r.get("step") in ("open", "view", "initialUri") and r.get("outcome") == "opened"):
            failed = True
    if walk_part == "files":
        raise SystemExit(0)

    EXPORTS = (("txt", ".txt"), ("docx", ".docx"), ("md", ".md"), ("html", ".html"), ("htmlpage", ".html"), ("pdf", ".pdf"))
    EXPORT_ROWS = {"txt": "(.txt)", "docx": "(.docx)", "md": "(.md)", "html": "publishing html", "htmlpage": "html page", "pdf": "(.pdf)"}

    def export_files():
        seen = {}
        for d in ("/sdcard/Download", "/sdcard/Documents"):
            for name in adb("shell", "ls", "-1", d, check=False).stdout.splitlines():
                name = name.strip()
                if name and "No such file" not in name:
                    seen[f"{d}/{name}"] = adb("shell", "md5sum", f"'{d}/{name}'", check=False).stdout.split(" ")[0]
        return seen

    def pull(path):
        return subprocess.run(["adb", "exec-out", f"cat '{path}'"], capture_output=True, timeout=90).stdout

    def export_problem(kind, data, mark):
        import io, zipfile
        if not data:
            return "empty file"
        if kind in ("txt", "md"):
            return None if mark in data.decode("utf-8", "replace") else "the typed mark is not in the text"
        if kind == "html":
            text = data.decode("utf-8", "replace")
            if not text.lstrip().startswith("<") or "<html" in text.lower():
                return "not a publishing HTML fragment"
            return None if mark in text else "the typed mark is not in the fragment"
        if kind == "htmlpage":
            text = data.decode("utf-8", "replace")
            if "<html" not in text.lower():
                return "not an HTML document"
            return None if mark in text else "the typed mark is not in the page"
        if kind == "docx":
            try:
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    if "word/document.xml" not in z.namelist():
                        return "zip without word/document.xml"
                    return None if mark in z.read("word/document.xml").decode("utf-8", "replace") else "the typed mark is not in word/document.xml"
            except zipfile.BadZipFile:
                return "not a zip"
        if kind == "pdf":
            if not data.startswith(b"%PDF"):
                return "does not start with %PDF"
            return None if b"%%EOF" in data[-2048:] else "no %%EOF at the end"
        return "unknown kind"

    export_report = []
    try:
        new_outcome = "settings did not open"
        if open_settings():
            new_btn, xml = wait_for_node(6, text="new")
            new_outcome = "NEW not found"
            if new_btn:
                tap(new_btn, settle=2.0)
                new_outcome = "new"
        close_settings()
        export_mark = "AND1export" + str(int(time.time()) % 100000)
        edit(export_mark)
        shot("rapier-e-0-edited.png")
        export_report.append({"step": "new", "outcome": new_outcome, "typed": typed.get(export_mark)})
        for kind, label in EXPORTS:
            adb("logcat", "-b", "main", "-c", check=False)
            r = {"step": kind, "typed": typed.get(export_mark)}
            export_report.append(r)
            if not open_settings():
                r["problem"] = "settings did not open"
                shot(f"rapier-e-{kind}-no-settings.png")
                continue
            node, xml = None, ""
            for _ in range(8):
                xml = dump_ui()
                node = find_node(xml, res_id="settings-export-btn", on_screen=True) or find_node(xml, text="export", on_screen=True)
                if node:
                    break
                adb("shell", "input", "swipe", "600", "1750", "600", "900", "300")
                time.sleep(0.6)
            if not node:
                (out / "logs" / f"export-{kind}-settings.xml").write_text(xml)
                shot(f"rapier-e-{kind}-no-button.png")
                r["problem"] = "EXPORT not found in Settings"
                continue
            tap(node, settle=1.0)
            node, xml = wait_for_node(8, contains=EXPORT_ROWS[kind], on_screen=True)
            shot(f"rapier-e-{kind}-sheet.png")
            if not node:
                for start, end in [("1750", "900")] * 3 + [("900", "1750")] * 6:
                    adb("shell", "input", "swipe", "600", start, "600", end, "300")
                    time.sleep(0.6)
                    node = find_node(dump_ui(), contains=EXPORT_ROWS[kind], on_screen=True)
                    if node:
                        for _ in range(6):
                            time.sleep(0.5)
                            again = find_node(dump_ui(), contains=EXPORT_ROWS[kind], on_screen=True)
                            if again and (again["cx"], again["cy"]) == (node["cx"], node["cy"]):
                                break
                            node = again
                        if node:
                            break
            if not node:
                (out / "logs" / f"export-{kind}-sheet.xml").write_text(dump_ui())
                r["problem"] = f"no {EXPORT_ROWS[kind]} row in the export sheet"
                adb("shell", "input", "keyevent", "KEYCODE_ESCAPE", check=False)
                continue
            before = export_files()
            tap(node, settle=0.5)
            surface = None
            for _ in range(15):
                xml = dump_ui()
                if picker_up(xml):
                    surface = "picker"
                    break
                if "com.android.printspooler" in xml:
                    surface = "print"
                    break
                if "android:id/resolver_list" in xml or "intentresolver" in xml or "android:id/chooser" in xml:
                    surface = "share sheet"
                    break
                time.sleep(0.8)
            shot(f"rapier-e-{kind}-after-tap.png")
            (out / "logs" / f"export-{kind}-after-tap.xml").write_text(xml)
            r["surface"] = surface
            texts = [n["text"] or n["desc"] for n in parse_nodes(xml) if (n["text"] or n["desc"]) and len(n["text"] or n["desc"]) < 120]
            r["screenWords"] = [t for t in texts if any(w in t.lower() for w in ("export", "saved", "not ", "error", "couldn"))][:20]
            if surface == "print":
                time.sleep(2)
                xml = dump_ui()
                go = find_node(xml, res_id="print_button") or find_node(xml, desc="save to pdf") or find_node(xml, contains="save to pdf") \
                    or find_node(xml, desc="print")
                r["printSave"] = bool(go)
                if go:
                    tap(go, settle=2.0)
                    for _ in range(12):
                        xml = dump_ui()
                        if picker_up(xml):
                            break
                        time.sleep(0.8)
                shot(f"rapier-e-{kind}-print.png")
            if picker_up(xml):
                r["pickerSaveButton"] = picker_save(xml)[0]
                time.sleep(4)
                r["pickerStillUp"] = picker_up(dump_ui())
            else:
                time.sleep(3)
            shot(f"rapier-e-{kind}-after.png")
            if picker_up(dump_ui()) or surface in ("print", "share sheet") and not front():
                adb("shell", "input", "keyevent", "KEYCODE_BACK", check=False)
                time.sleep(1)
            after = export_files()
            written = [p for p in after if before.get(p) != after[p] and p.lower().endswith(label)]
            r["written"] = written
            if not written:
                r["problem"] = f"no {label} file written"
            else:
                data, last = b"", -1
                for _ in range(30):
                    data = pull(written[0])
                    if data and len(data) == last:
                        break
                    last = len(data)
                    time.sleep(1.0)
                r["bytes"] = len(data)
                r["head"] = data[:120].decode("utf-8", "replace")
                r["problem"] = export_problem(kind, data, export_mark)
            (out / "logs" / f"export-{kind}-logcat.txt").write_text(adb("logcat", "-d", check=False, timeout=20).stdout)
    except Exception as exc:
        export_report.append({"step": "error", "problem": repr(exc)})
    walk["export"] = export_report
    (out / "logs" / "export-report.json").write_text(json.dumps(export_report, indent=2) + "\n")
    for kind, _ in EXPORTS:
        r = next((x for x in export_report if x.get("step") == kind), None) or {"step": kind, "problem": "not reached"}
        if r.get("typed") is False:
            r.setdefault("problem", "typing did not land")
        ok = not r.get("problem") and bool(r.get("written"))
        record(f"walk:export:{kind}", "PASS" if ok else "FAIL", json.dumps(r)[:1500])
        if not ok:
            failed = True
    for r in export_report:
        if r.get("step") == "error":
            record("walk:export:error", "FAIL", json.dumps(r)[:1500])
            failed = True
    adb("shell", "am", "force-stop", pkg, check=False)
    adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity")
    settings_btn, xml = wait_for_node(40, res_id="btn-overflow", desc="settings")
    if not settings_btn:
        close_settings()
        settings_btn, xml = wait_for_node(20, res_id="btn-overflow", desc="settings")
    if not settings_btn:
        fail_step("walk:relaunchAfterSave", "Rapier did not show its Settings button after the Save walk", xml)
        raise SystemExit(1)
    time.sleep(1.0)

    tap(settings_btn, settle=0.8)
    close_settings, xml = wait_for_node(15, desc="close settings")
    if not close_settings:
        close_settings, xml = wait_for_node(8, res_id="settings-panel-title")
    time.sleep(0.5)
    shot("rapier-02-settings.png")
    if not close_settings:
        fail_step("walk:settings", "Settings panel did not open", xml)
        raise SystemExit(1)
    record("walk:settings", "PASS", "Settings panel opened")

    sync_specs = [
        ("cloudflare", "notes-sync-btn", "sign in with cloudflare"),
        ("apple", "notes-sync-apple-btn", "sign in with apple"),
        ("microsoft", "notes-sync-microsoft-btn", "sign in with microsoft"),
        ("other", "notes-sync-other-btn", "other sync options"),
    ]
    found_sync = {}
    for attempt in range(8):
        xml = dump_ui()
        found_sync = {}
        for key, rid, label in sync_specs:
            n = find_node(xml, res_id=rid, on_screen=True) or find_node(xml, contains=label, on_screen=True)
            if n:
                found_sync[key] = n
        if require_four_sync and len(found_sync) == 4:
            break
        if not require_four_sync and "cloudflare" in found_sync:
            break
        adb("shell", "input", "swipe", "600", "1750", "600", "900", "300")
        time.sleep(0.6)
    shot("rapier-03-sync-buttons.png")
    walk["syncButtons"] = {
        k: {"present": k in found_sync, "enabled": found_sync[k]["enabled"] if k in found_sync else None,
            "text": found_sync[k]["text"] if k in found_sync else ""}
        for k, _, _ in sync_specs
    }
    if require_four_sync:
        missing = [k for k, _, _ in sync_specs if k not in found_sync]
        enabled = [k for k, n in found_sync.items() if n["enabled"]]
        if missing or enabled:
            fail_step("walk:syncButtons", f"Sync buttons check failed: missing={missing} enabled={enabled}", xml)
            raise SystemExit(1)
        record("walk:syncButtons", "PASS", "All 4 Android Sync buttons visible and greyed")
    else:
        record("walk:syncButtons", "PASS", f"Pre-4-button commit; present={sorted(found_sync.keys())}")

    opened = {}
    for key, node in found_sync.items():
        tap(node, settle=1.5)
        xml = dump_ui()
        sheet = find_node(xml, res_id="pro-sheet-restore") or find_node(xml, text="not now") or find_node(xml, contains="rapier pro") \
            or find_node(xml, contains="rapier sync")
        opened[key] = bool(sheet)
        if sheet:
            adb("shell", "input", "keyevent", "KEYCODE_ESCAPE", check=False)
            time.sleep(0.8)
    shot("rapier-04-sync-tap-does-nothing.png")
    walk["proPopup"] = {"opened": opened, "required": require_four_sync}
    if require_four_sync and (len(opened) != 4 or any(opened.values())):
        fail_step("walk:proPopup", f"A greyed Sync button opened something or was missing: {opened}", xml)
        raise SystemExit(1)
    record("walk:proPopup", "PASS", f"tapping each greyed Sync button opened nothing: {opened}")

    def open_settings_panel():
        cur_xml = dump_ui()
        if find_node(cur_xml, desc="close settings") or find_node(cur_xml, res_id="settings-panel-title"):
            return cur_xml
        sb = find_node(cur_xml, res_id="btn-overflow", desc="settings") or find_node(cur_xml, desc="notes settings")
        if sb:
            tap(sb, settle=0.8)
        _, cur_xml = wait_for_node(12, desc="close settings")
        return cur_xml

    def find_settings_draw_btn():
        for swipe_args in [None, ("600", "900", "600", "1750", "300"), ("600", "900", "600", "1750", "300"), ("600", "1750", "600", "900", "300")]:
            if swipe_args:
                adb("shell", "input", "swipe", *swipe_args)
                time.sleep(0.5)
            cur_xml = dump_ui()
            btn = find_node(cur_xml, res_id="settings-draw-btn", on_screen=True) or find_node(cur_xml, desc="draw a picture", on_screen=True)
            if btn:
                return btn, cur_xml
        return None, dump_ui()

    settings_draw_attempts = []
    for attempt in (1, 2):
        open_settings_panel()
        draw_brush, xml = find_settings_draw_btn()
        if not draw_brush:
            fail_step("walk:settingsDraw", f"Settings paint brush (#settings-draw-btn) not found on attempt {attempt}", xml)
            raise SystemExit(1)
        tap(draw_brush, settle=1.2)
        draw_done, xml = wait_for_node(25, text="Done")
        draw_canvas = find_node(xml, desc="Canvas")
        time.sleep(0.6)
        if attempt == 1:
            shot("rapier-04b-settings-draw-open.png")
        opened = bool(draw_done or draw_canvas)
        settings_draw_attempts.append(opened)
        if not opened:
            fail_step("walk:settingsDraw", f"Tapping Settings paint brush did not open Draw (attempt {attempt})", xml)
            raise SystemExit(1)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        time.sleep(1.0)
        wait_for_node(12, res_id="btn-overflow", desc="settings")
    walk["settingsDraw"] = {"firstTapOpened": settings_draw_attempts[0], "secondTapOpened": settings_draw_attempts[1]}
    record("walk:settingsDraw", "PASS", "Settings paint brush opened Draw on first and repeat tap")

    open_settings_panel()
    notes_open = find_node(dump_ui(), res_id="settings-notes-btn", on_screen=True)
    if not notes_open:
        for swipe_args in [("600", "900", "600", "1700", "300"), ("600", "1750", "600", "900", "300"), ("600", "1750", "600", "900", "300")]:
            xml = dump_ui()
            notes_open = find_node(xml, res_id="settings-notes-btn", on_screen=True) or find_node(xml, res_id="notes-open-btn", on_screen=True)
            if notes_open:
                break
            adb("shell", "input", "swipe", *swipe_args)
            time.sleep(0.5)
    if not notes_open:
        fail_step("walk:openNotes", "Could not find the mode switch's Notes button in Settings", dump_ui())
        raise SystemExit(1)
    tap(notes_open, settle=0.9)
    add_note_btn, xml = wait_for_node(20, desc="add a note")
    if not add_note_btn:
        add_note_btn, xml = wait_for_node(10, contains="rapier notes")
    time.sleep(0.6)
    shot("rapier-05-notes-cards.png")
    if not add_note_btn:
        fail_step("walk:openNotes", "Notes cards surface did not open", xml)
        raise SystemExit(1)

    tap(add_note_btn, settle=0.7)
    note_choice, xml = wait_for_node(10, text="Note")
    if not note_choice:
        fail_step("walk:backFromNote", "Add-a-note bar did not show 'Note'", xml)
        raise SystemExit(1)
    tap(note_choice, settle=1.0)
    note_back, xml = wait_for_node(15, res_id="btn-notes-back", desc="back to notes")
    time.sleep(0.5)
    shot("rapier-06-note-open.png")
    if not note_back:
        fail_step("walk:backFromNote", "New note did not open in editor", xml)
        raise SystemExit(1)

    returned_cards = None
    back_presses = 0
    for _ in range(2):
        back_presses += 1
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        time.sleep(1.2)
        xml = dump_ui()
        if not find_node(xml, res_id="btn-notes-back", desc="back to notes"):
            returned_cards = find_node(xml, desc="add a note") or find_node(xml, contains="rapier notes")
            if returned_cards:
                break
    if not returned_cards:
        returned_cards, xml = wait_for_node(10, desc="add a note")
    time.sleep(0.5)
    shot("rapier-07-back-from-note.png")
    pid = adb("shell", "pidof", pkg, check=False).stdout.strip()
    walk["backFromNote"] = {"returnedToNotes": bool(returned_cards), "backPresses": back_presses, "pidAlive": bool(pid)}
    if not returned_cards or not pid:
        fail_step("walk:backFromNote", f"Back from note did not return to Notes cards (presses={back_presses}, pid={pid!r})", xml)
        raise SystemExit(1)
    record("walk:backFromNote", "PASS", f"Returned to Notes cards in {back_presses} Back press(es)")

    add_note_btn, xml = wait_for_node(10, desc="add a note")
    tap(add_note_btn, settle=0.7)
    note_choice, xml = wait_for_node(10, text="Note")
    kill_mark = "KILL" + str(int(time.time()) % 100000)
    kill_found = False
    if note_choice:
        tap(note_choice, settle=1.0)
        wait_for_node(15, res_id="btn-notes-back", desc="back to notes")
        box = find_node(dump_ui(), contains="write here")
        if box:
            tap(box, settle=0.6)
        adb("shell", "input", "text", kill_mark, check=False)
        time.sleep(1.5)
        adb("shell", "am", "force-stop", pkg, check=False, timeout=20)
        time.sleep(1.0)
        adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity", check=False)
        for _ in range(20):
            time.sleep(1.5)
            if kill_mark in dump_ui():
                kill_found = True
                break
    walk["killMidEdit"] = {"mark": kill_mark, "survived": kill_found}
    shot("rapier-07b-after-kill.png")
    record("walk:killMidEdit", "PASS" if kill_found else "FAIL", json.dumps(walk["killMidEdit"]))
    time.sleep(1.0)
    still_in_note = find_node(dump_ui(), res_id="btn-notes-back", desc="back to notes")
    if still_in_note:
        tap(still_in_note, settle=1.2)

    add_note_btn, xml = wait_for_node(15, desc="add a note")

    add_note_btn, xml = wait_for_node(10, desc="add a note")
    tap(add_note_btn, settle=0.7)
    draw_choice, xml = wait_for_node(10, text="Draw")
    if not draw_choice:
        fail_step("walk:drawBackUntouched", "Add-a-note bar did not show 'Draw'", xml)
        raise SystemExit(1)
    tap(draw_choice, settle=1.2)
    draw_done, xml = wait_for_node(25, text="Done")
    draw_canvas = find_node(xml, desc="Canvas")
    time.sleep(0.7)
    shot("rapier-08-draw-open.png")
    if not draw_done and not draw_canvas:
        fail_step("walk:drawBackUntouched", "Draw surface did not open", xml)
        raise SystemExit(1)

    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    time.sleep(1.2)
    returned_cards, xml = wait_for_node(15, desc="add a note")
    if not returned_cards:
        returned_cards = find_node(xml, res_id="btn-notes-back") or find_node(xml, res_id="btn-overflow")
    still_in_draw = bool(find_node(xml, desc="Canvas"))
    shot("rapier-09-back-from-draw-untouched.png")
    walk["drawBackUntouched"] = {"closed": not still_in_draw and bool(returned_cards)}
    if still_in_draw or not returned_cards:
        fail_step("walk:drawBackUntouched", f"Back from untouched Draw did not close Draw (stillInDraw={still_in_draw})", xml)
        raise SystemExit(1)
    record("walk:drawBackUntouched", "PASS", "Back closed untouched Draw cleanly")

    add_note_btn = find_node(xml, desc="add a note")
    if not add_note_btn:
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        add_note_btn, xml = wait_for_node(10, desc="add a note")
    tap(add_note_btn, settle=0.7)
    draw_choice, xml = wait_for_node(10, text="Draw")
    tap(draw_choice, settle=1.2)
    draw_done, xml = wait_for_node(25, text="Done")
    if not draw_done and not find_node(xml, desc="Canvas"):
        fail_step("walk:drawExitWithoutSaving", "Second Draw launch did not open", xml)
        raise SystemExit(1)
    time.sleep(0.8)
    DRAW_PROBE = ("JSON.stringify((()=>{const m=[...document.querySelectorAll('[aria-label]')].filter(e=>/tool/i.test(e.getAttribute('aria-label')));"
                  "const s=document.querySelector('.rapier-draw-shapes');const h=document.querySelector('.rapier-draw-hint');"
                  "return {tools:m.slice(0,8).map(e=>({label:e.getAttribute('aria-label'),expanded:e.getAttribute('aria-expanded'),"
                  "open:(()=>{try{return e.matches(':popover-open')}catch(_){return null}})()})),"
                  "shapes:s?s.children.length:null,hint:h?h.textContent.trim().slice(0,200):null}})())")
    draw_diag = walk.setdefault("drawExitDiag", {})
    xml_before = dump_ui()
    (out / "logs" / "draw-before-tool.xml").write_text(xml_before)
    draw_diag["pageBeforeTool"] = page_probe("draw-before-tool", DRAW_PROBE)[:800]
    TOOL_WORD = "JSON.stringify(document.querySelector('[data-draw-act=toolMenu]')?.textContent.trim() ?? null)"
    def tool_word(label):
        try:
            return str(json.loads(json.loads(page_probe(label, TOOL_WORD))["value"]))
        except Exception as exc:
            return f"unread: {exc!r}"
    draw_diag["toolBefore"] = tool_word("draw-tool-before")
    if draw_diag["toolBefore"] != "Pen":
        page_probe("draw-tool-open", "JSON.stringify(!!document.querySelector('[data-draw-act=toolMenu]')?.click() || 1)")
        time.sleep(0.6)
        (out / "logs" / "draw-after-tool-tap.xml").write_text(dump_ui())
        draw_diag["pageAfterToolTap"] = page_probe("draw-after-tool-tap", DRAW_PROBE)[:800]
        page_probe("draw-tool-pen", "JSON.stringify(!!document.querySelector('[data-draw-tool=brush]')?.click() || 1)")
        time.sleep(0.6)
    draw_diag["toolAfter"] = tool_word("draw-tool-after")
    pen_now = draw_diag["toolAfter"] == "Pen"
    record("walk:drawTool", "PASS" if pen_now else "FAIL", f"tool {draw_diag['toolBefore']} -> {draw_diag['toolAfter']}",
           "" if pen_now else "Draw's tool did not switch to Pen before the strokes")
    print(f"draw diag: tool {draw_diag['toolBefore']} -> {draw_diag['toolAfter']}", file=sys.stderr)
    adb("shell", "input", "swipe", "280", "950", "800", "1250", "350")
    time.sleep(0.5)
    adb("shell", "input", "swipe", "800", "950", "280", "1250", "350")
    time.sleep(0.8)
    (out / "logs" / "draw-after-swipes.xml").write_text(dump_ui())
    draw_diag["pageAfterSwipes"] = page_probe("draw-after-swipes", DRAW_PROBE)[:800]

    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    exit_btn, xml = wait_for_node(15, text="Exit without saving")
    if not exit_btn:
        exit_btn, xml = wait_for_node(6, contains="exit without saving")
    time.sleep(0.5)
    shot("rapier-10-draw-exit-without-saving-popup.png")
    if not exit_btn:
        fail_step("walk:drawExitWithoutSaving", "Back from dirty Draw did not open 'Exit without saving' popup", xml)
        raise SystemExit(1)

    tap(exit_btn, settle=0)
    deadline = time.time() + 5
    left_app = False
    while time.time() < deadline:
        time.sleep(0.5)
        top = adb("shell", "dumpsys", "activity", "activities", check=False).stdout
        resumed = next((l for l in top.splitlines() if "topResumedActivity" in l or "mResumedActivity" in l), "")
        if pkg + "/" not in resumed:
            left_app = True
            break
    xml = dump_ui()
    shot("rapier-11-after-exit-without-saving.png")
    walk["drawExitWithoutSaving"] = {"popupShown": True, "leftApp": left_app, "resumed": resumed.strip()[:200]}
    if not left_app:
        fail_step("walk:drawExitWithoutSaving", f"Tapping 'Exit without saving' did not leave Rapier within 5 seconds (resumed={resumed.strip()[:160]!r})", xml)
        raise SystemExit(1)
    record("walk:drawExitWithoutSaving", "PASS", "Back showed 'Exit without saving' and tapping it left Rapier at once")

    crashes = adb("logcat", "-d", "-s", "AndroidRuntime:E", check=False).stdout
    blocks = re.split(r"(?=^.*FATAL EXCEPTION)", crashes, flags=re.M)
    ours = [b for b in blocks if "FATAL EXCEPTION" in b and re.search(r"Process: " + re.escape(pkg) + r"\b", b)]
    others = [b for b in blocks if "FATAL EXCEPTION" in b and b not in ours]
    if others:
        record("walk:otherProcessCrash", "INFO", " | ".join((re.search(r"Process: [^,\n]+", b) or ["process unknown"])[0] for b in others))
    if ours:
        fail_step("walk:noFatalCrash", "Fatal AndroidRuntime exception in " + pkg + ":\n" + ours[-1][:3000])
        raise SystemExit(1)

except SystemExit:
    pass
except Exception as exc:
    fail_step("walk:rapier", f"Unhandled walk error: {exc}", dump_ui())

if failed:
    try:
        (out / "logs" / "logcat-failure.txt").write_text(adb("logcat", "-d", "-t", "300", check=False, timeout=15).stdout)
    except Exception:
        pass

report_name = f"walk-report-{shot_prefix.rstrip('-')}.json" if shot_prefix else "walk-report.json"
(out / report_name).write_text(json.dumps(walk, indent=2) + "\n")
sys.exit(1 if failed else 0)
