#!/usr/bin/env python3
import hashlib, json, os, re, secrets, subprocess, time, urllib.request
from pathlib import Path

_src = Path("ci-walk-rapier.py").read_text()
exec(_src[:_src.index("\nwalk = {")])
sync_pkg = os.environ["CI_SYNC_DEBUG_PKG"]
failed = False

def fail(name, message):
    global failed
    failed = True
    try:
        shot(f"signing-fail-{re.sub('[^a-zA-Z0-9_-]+', '_', name)}.png")
    except Exception:
        pass
    record(name, "FAIL", f"pkg={pkg}", message)

CDP_ACT = r"""
const [port, expr] = process.argv.slice(2);
const list = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
const page = list.find(t => t.type === 'page') || list[0];
const ws = new WebSocket(page.webSocketDebuggerUrl); let id = 0; const wait = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } };
await new Promise(r => ws.onopen = r);
const send = (method, params = {}) => new Promise(r => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({id: i, method, params})); });
const res = await send('Runtime.evaluate', {expression: '(async () => (' + expr + '))()', awaitPromise: true, returnByValue: true, userGesture: true});
console.log(JSON.stringify({value: res.result?.result?.value, error: res.result?.exceptionDetails?.exception?.description || res.result?.exceptionDetails?.text || null}));
ws.close(); process.exit(0);
"""

def js(expr, timeout=90):
    pid_now = adb("shell", "pidof", pkg, check=False).stdout.strip().split()[0]
    adb("forward", "tcp:9334", f"localabstract:webview_devtools_remote_{pid_now}", check=False)
    script = out / "logs" / "cdp-act.mjs"
    script.write_text(CDP_ACT)
    res = run(["node", str(script), "9334", expr], check=False, timeout=timeout)
    try:
        row = json.loads(res.stdout.strip().splitlines()[-1])
    except Exception:
        raise RuntimeError(f"page did not answer: {res.stdout[-400:]} {res.stderr[-400:]}")
    if row.get("error"):
        raise RuntimeError(row["error"][:600])
    return row.get("value")

def door(method, slot, body, headers=None):
    req = urllib.request.Request(f"https://rapier.website/signature/s/{slot}", data=json.dumps(body).encode() if body is not None else None,
                                 method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read().decode()[:400]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:400]

def foreground():
    return adb("shell", "dumpsys", "activity", "activities", check=False).stdout

try:
    sdk = int(adb("shell", "getprop", "ro.build.version.sdk").stdout.strip())
    adb("shell", "pm", "clear", pkg, check=False)
    adb("shell", "pm", "clear", sync_pkg, check=False)
    prefs = '<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\n<map>\n    <boolean name="pro_lifetime_entitled" value="true" />\n</map>\n'
    granted = subprocess.run(["adb", "shell", f"run-as {pkg} sh -c 'mkdir -p shared_prefs && cat > shared_prefs/rapier_state.xml'"],
                             input=prefs, capture_output=True, text=True, timeout=30)
    record("signing:proGrant", "PASS" if granted.returncode == 0 else "FAIL", f"run-as write rc={granted.returncode}")
    adb("shell", "pm", "revoke", sync_pkg, "android.permission.POST_NOTIFICATIONS", check=False)
    asked = adb("shell", "dumpsys", "package", sync_pkg, check=False).stdout
    revoked = "android.permission.POST_NOTIFICATIONS: granted=false" in asked
    record("signing:notificationsRevoked", "PASS" if revoked else "FAIL", f"api {sdk}")

    slot = secrets.token_urlsafe(16)
    token = secrets.token_urlsafe(24)
    code, body = door("PUT", slot, {"senderHash": hashlib.sha256(token.encode()).hexdigest(), "ttlSeconds": 86400})
    record("signing:doorSlot", "PASS" if code in (200, 201, 204) else "FAIL", f"PUT slot {code} {body[:120]}")
    code, body = door("GET", slot, None, {"X-Rapier-Sender": token})
    record("signing:doorWaiting", "PASS" if code == 200 and "Waiting" in body else "FAIL", f"GET {code} {body[:120]}")

    adb("shell", "am", "start", "-W", "-n", f"{pkg}/app.rapier.MainActivity")
    time.sleep(6)
    shot("signing-1-link-before.png")
    expires = int((time.time() + 3600) * 1000)
    arg = json.dumps({"id": slot, "provider": "icloud", "origin": "https://rapier.website", "statusToken": token,
                      "filename": "Lease.pdf", "expiresAt": expires})
    reply = js(f"JSON.stringify(await RapierPlatform.host.syncTransport('signing.put', {arg}))")
    record("signing:handedOver", "PASS" if reply and '"kept"' in reply else "FAIL", f"reply {reply}")
    shot("signing-2-link-made.png")

    if sdk >= 33:
        time.sleep(3)
        shot("signing-3-dialog.png")
        xml = dump_ui()
        node = find_node(xml, res_id="com.android.permissioncontroller:id/permission_allow_button")
        if not node:
            node = find_node(xml, text="Allow")
        record("signing:dialogShown", "PASS" if node else "FAIL", "Android's notification question on screen" if node else "no Allow button in the UI tree")
        if node:
            tap(node, settle=2)
            shot("signing-4-return.png")
            top = foreground()
            back = pkg in "\n".join(l for l in top.splitlines() if "mResumedActivity" in l or "topResumedActivity" in l)
            record("signing:returnedToRapier", "PASS" if back else "FAIL", "Rapier is the resumed app after the answer")
        granted_now = "android.permission.POST_NOTIFICATIONS: granted=true" in adb("shell", "dumpsys", "package", sync_pkg, check=False).stdout
        record("signing:notificationsGranted", "PASS" if granted_now else "FAIL", "granted after Allow")
    else:
        record("signing:dialogShown", "INFO", f"api {sdk}: no notification question before 33")

    code, body = door("PUT", slot, {"ciphertext": "Q" * 48})
    record("signing:doorSigned", "PASS" if code in (200, 201, 204) else "FAIL", f"client PUT {code} {body[:120]}")
    code, body = door("GET", slot, None, {"X-Rapier-Sender": token})
    record("signing:doorStatusSigned", "PASS" if code == 200 and "Signed" in body else "FAIL", f"GET {code} {body[:120]}")

    def clock(delta):
        stamp = time.strftime("%m%d%H%M%Y.%S", time.gmtime(time.time() + delta))
        return adb("shell", "su", "0", "toybox", "date", "-u", stamp, check=False)
    adb("shell", "settings", "put", "global", "auto_time", "0", check=False)
    moved = clock(20 * 60)
    time.sleep(3)
    jdump = adb("shell", "dumpsys", "jobscheduler", check=False).stdout
    (out / "logs" / "signing-jobscheduler.txt").write_text(jdump)
    jobs = []
    for line in jdump.splitlines():
        m = re.search(r"^\s*JOB (\S*?)[:#]?\S*?/(\d+): .*" + re.escape(sync_pkg), line)
        if m and (m.group(1), m.group(2)) not in jobs:
            jobs.append((m.group(1), m.group(2)))
    record("signing:workerScheduled", "PASS" if jobs else "FAIL", f"jobs {jobs} clock moved rc={moved.returncode} {moved.stderr.strip()[:80]}")
    posted = ""
    for attempt in range(3):
        for ns, j in jobs:
            for cmd in (["cmd", "jobscheduler", "run", "-f", sync_pkg, j], ["cmd", "jobscheduler", "run", "-f", "-n", "androidx.work.systemjobscheduler", sync_pkg, j]):
                ran = adb("shell", *cmd, check=False)
                (out / "logs" / "signing-job-run.txt").open("a").write(f"attempt {attempt} {' '.join(cmd)}: {ran.stdout} {ran.stderr}\n")
                if "Running job" in ran.stdout:
                    break
        for _ in range(15):
            time.sleep(3)
            dump = adb("shell", "dumpsys", "notification", "--noredact", check=False).stdout
            if f"pkg={sync_pkg}" in dump and "signing-notice" in dump:
                posted = dump
                break
        if posted:
            break
    clock(-20 * 60)
    adb("shell", "settings", "put", "global", "auto_time", "1", check=False)
    (out / "logs" / "signing-notifications.txt").write_text(adb("shell", "dumpsys", "notification", "--noredact", check=False).stdout)
    (out / "logs" / "signing-logcat.txt").write_text("\n".join(l for l in adb("logcat", "-d", check=False, timeout=120).stdout.splitlines()
        if re.search(r"WM-|Signing|signing|rapier\.sync|RapierSync|Entitlement", l) and "W/Role" not in l)[-60000:])
    if posted:
        adb("shell", "cmd", "statusbar", "expand-notifications", check=False)
        time.sleep(2)
        shot("signing-5-notice.png")
        adb("shell", "cmd", "statusbar", "collapse", check=False)
    record("signing:noticePosted", "PASS" if posted else "FAIL", "Sync's worker posted the signing notice" if posted else "no signing notice within the worker runs")
except Exception as exc:
    fail("signing:walk", repr(exc))
raise SystemExit(1 if failed else 0)
