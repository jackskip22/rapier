#!/usr/bin/env python3
"""Pinned Chromium SystemWebView fetch/install/switch and stock-WebView screen verifier."""
import hashlib, json, os, re, shutil, struct, subprocess, sys, tempfile, time, urllib.error, urllib.request, xml.etree.ElementTree as ET, zipfile, zlib
from pathlib import Path

WEBVIEW_PACKAGE = "com.android.webview"
API26_WEBVIEW_PACKAGE = "com.google.android.apps.chrome"
PLAY_MARKET_URL = "market://details?id=com.google.android.webview"
PLAY_WEB_URL = "https://play.google.com/store/apps/details?id=com.google.android.webview"
MANIFEST_PRESERVE_STRINGS = {
    "com.android.webview.WebViewLibrary",
    "com.android.webview.SHOW_DEV_UI",
    "com.android.webview.WebViewDonorPackage",
}

WEBVIEW_PINS = {
    "legacy": {
        "min_api": 26,
        "max_api": 28,
        "version": "138.0.7204.0",
        "version_code": 720400007,
        "revision": "1465706",
        "package": WEBVIEW_PACKAGE,
        "url": "https://storage.googleapis.com/chromium-browser-snapshots/AndroidDesktop_x64/1465706/chrome-android-desktop.zip",
        "member": "chrome-android-desktop/apks/SystemWebView.apk",
        "sha256": "f5d07ff134cf64dc2bc9a066f82c4e79de5b7b1d59e70f879accdef5bda75f41",
        "bytes": 370667350,
    },
    "modern": {
        "min_api": 29,
        "max_api": 99,
        "version": "162.0.8220.0",
        "version_code": 822000007,
        "revision": "1772859",
        "package": WEBVIEW_PACKAGE,
        "url": "https://storage.googleapis.com/chromium-browser-snapshots/AndroidDesktop_x64/1772859/chrome-android-desktop.zip",
        "member": "chrome-android-desktop/apks/SystemWebView.apk",
        "sha256": "3451997235dee208d1d28cc28a7d5fe139e5fa19d53b8d74b4b3b91e892f94ff",
        "bytes": 421306317,
    },
}

CONTAINER_CLASSES = {
    "android.webkit.WebView",
    "android.app.Dialog",
    "android.widget.FrameLayout",
    "android.widget.LinearLayout",
    "android.view.ViewGroup",
}

def pin_for_api(api):
    api = int(api)
    pin = dict(WEBVIEW_PINS["legacy"] if api < 29 else WEBVIEW_PINS["modern"])
    pin["install_package"] = API26_WEBVIEW_PACKAGE if api == 26 else pin["package"]
    base_override = os.environ.get("CI_WEBVIEW_BASE_URL", "").rstrip("/")
    if base_override:
        pin["url"] = pin["url"].replace("https://storage.googleapis.com/chromium-browser-snapshots", base_override, 1)
    pin_override = os.environ.get("CI_WEBVIEW_PIN_JSON", "")
    if pin_override:
        pin.update(json.loads(pin_override))
    return pin

def sha256_file(path):
    h = hashlib.sha256()
    n = 0
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(1 << 20)
            if not chunk:
                break
            h.update(chunk)
            n += len(chunk)
    return h.hexdigest(), n

def extract_member_via_range(url, member_name, out_path):
    req = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(req, timeout=60) as resp:
        cl = resp.headers.get("Content-Length")
        if not cl:
            return None
        size = int(cl)
    tail_len = min(size, 65557)
    req = urllib.request.Request(url, headers={"Range": f"bytes={size - tail_len}-{size - 1}"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        if resp.status != 206:
            return None
        tail = resp.read()
    eocd = tail.rfind(b"PK\x05\x06")
    if eocd < 0:
        return None
    cd_size, cd_offset = struct.unpack_from("<II", tail, eocd + 12)
    if cd_size == 0xFFFFFFFF or cd_offset == 0xFFFFFFFF:
        return None
    req = urllib.request.Request(url, headers={"Range": f"bytes={cd_offset}-{cd_offset + cd_size - 1}"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        if resp.status != 206:
            return None
        cd = resp.read()
    pos = 0
    target = None
    while pos + 46 <= len(cd):
        if cd[pos:pos + 4] != b"PK\x01\x02":
            break
        method, = struct.unpack_from("<H", cd, pos + 10)
        comp_sz, uncomp_sz, name_len, extra_len, comm_len = struct.unpack_from("<IIHHH", cd, pos + 20)
        lho, = struct.unpack_from("<I", cd, pos + 42)
        name = cd[pos + 46:pos + 46 + name_len].decode("utf-8", "replace")
        pos += 46 + name_len + extra_len + comm_len
        if name == member_name:
            target = (method, comp_sz, uncomp_sz, lho)
            break
    if not target:
        raise RuntimeError(f"{member_name} not found in remote zip {url}")
    method, comp_sz, uncomp_sz, lho = target
    if method not in (0, 8):
        return None
    req = urllib.request.Request(url, headers={"Range": f"bytes={lho}-{lho + 29}"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        if resp.status != 206:
            return None
        lh = resp.read()
    lnlen, lxlen = struct.unpack_from("<HH", lh, 26)
    data_start = lho + 30 + lnlen + lxlen
    req = urllib.request.Request(url, headers={"Range": f"bytes={data_start}-{data_start + comp_sz - 1}"})
    decomp = zlib.decompressobj(-zlib.MAX_WBITS) if method == 8 else None
    h = hashlib.sha256()
    written = 0
    with urllib.request.urlopen(req, timeout=300) as resp, open(out_path, "wb") as fh:
        if resp.status != 206:
            return None
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            raw = decomp.decompress(chunk) if decomp else chunk
            if raw:
                h.update(raw)
                fh.write(raw)
                written += len(raw)
        if decomp:
            raw = decomp.flush()
            if raw:
                h.update(raw)
                fh.write(raw)
                written += len(raw)
    return h.hexdigest(), written

def extract_member_full_zip(url, member_name, out_path):
    zip_tmp = Path(str(out_path) + ".zip")
    try:
        with urllib.request.urlopen(url, timeout=600) as resp, open(zip_tmp, "wb") as fh:
            while True:
                chunk = resp.read(1 << 20)
                if not chunk:
                    break
                fh.write(chunk)
        h = hashlib.sha256()
        written = 0
        with zipfile.ZipFile(zip_tmp) as zf, zf.open(member_name) as src, open(out_path, "wb") as dst:
            while True:
                chunk = src.read(1 << 20)
                if not chunk:
                    break
                h.update(chunk)
                dst.write(chunk)
                written += len(chunk)
        return h.hexdigest(), written
    finally:
        zip_tmp.unlink(missing_ok=True)

def cmd_fetch(api, out_apk):
    pin = pin_for_api(api)
    out_path = Path(out_apk)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.is_file():
        digest, size = sha256_file(out_path)
        if digest == pin["sha256"] and size == pin["bytes"]:
            info = {**pin, "path": str(out_path), "cached": True}
            print(json.dumps(info))
            return 0
        out_path.unlink(missing_ok=True)
    tmp_path = Path(str(out_path) + ".tmp")
    last_err = None
    for attempt in range(1, 4):
        tmp_path.unlink(missing_ok=True)
        try:
            res = None
            try:
                res = extract_member_via_range(pin["url"], pin["member"], tmp_path)
            except (urllib.error.HTTPError, urllib.error.URLError):
                res = None
            if res is None:
                res = extract_member_full_zip(pin["url"], pin["member"], tmp_path)
            digest, size = res
            if digest != pin["sha256"] or size != pin["bytes"]:
                tmp_path.unlink(missing_ok=True)
                raise RuntimeError(
                    f"SystemWebView SHA-256/size mismatch for rev {pin['revision']} ({pin['version']}): "
                    f"expected {pin['sha256']} ({pin['bytes']} B), got {digest} ({size} B)"
                )
            tmp_path.replace(out_path)
            print(json.dumps({**pin, "path": str(out_path), "cached": False}))
            return 0
        except Exception as exc:
            last_err = exc
            tmp_path.unlink(missing_ok=True)
            if attempt < 3:
                time.sleep(attempt * 5)
    print(f"fetch failed: {last_err}", file=sys.stderr)
    return 1

def run(cmd, check=True, timeout=120):
    return subprocess.run(cmd, capture_output=True, text=True, check=check, timeout=timeout)

def adb(*args, check=True, timeout=120):
    return run(["adb", *args], check=check, timeout=timeout)

def parse_current_webview(dumpsys_text):
    m = re.search(r"Current WebView package \(name, version\):\s*\(([^,\s]+),\s*([^)\s]+)\)", dumpsys_text)
    if m:
        return m.group(1), m.group(2)
    return None, None

def wait_device_ready(timeout_iters=90):
    adb("wait-for-device", timeout=120)
    for _ in range(timeout_iters):
        if adb("shell", "getprop", "sys.boot_completed", check=False, timeout=30).stdout.strip() == "1":
            break
        time.sleep(2)
    for _ in range(timeout_iters):
        p = adb("shell", "pm", "path", "android", check=False, timeout=30)
        w = adb("shell", "service", "check", "webviewupdate", check=False, timeout=30)
        if p.returncode == 0 and ": found" in w.stdout:
            break
        time.sleep(2)
    adb("shell", "wm", "dismiss-keyguard", check=False, timeout=30)
    for k in ("window_animation_scale", "transition_animation_scale", "animator_duration_scale"):
        adb("shell", "settings", "put", "global", k, "0", check=False, timeout=30)
    adb("shell", "settings", "put", "secure", "anr_show_background", "0", check=False, timeout=30)
    adb("shell", "settings", "put", "global", "hide_error_dialogs", "1", check=False, timeout=30)

def _encode_utf8_len(n):
    if n < 0x80:
        return bytes([n])
    return bytes([0x80 | (n >> 8), n & 0xFF])

def _encode_utf16_len(n):
    if n < 0x8000:
        return struct.pack("<H", n)
    return struct.pack("<HH", 0x8000 | (n >> 16), n & 0xFFFF)

def _decode_axml_strings(data):
    root_type, root_hdr, root_sz = struct.unpack_from("<HHI", data, 0)
    if root_type != 0x0003:
        raise RuntimeError(f"Unexpected AXML root chunk type: 0x{root_type:04x}")
    sp_off = root_hdr
    sp_type, sp_hdr, sp_sz, str_cnt, style_cnt, flags, str_start, style_start = struct.unpack_from("<HHIIIIII", data, sp_off)
    if sp_type != 0x0001:
        raise RuntimeError(f"Unexpected AXML string pool type: 0x{sp_type:04x}")
    if style_cnt != 0:
        raise RuntimeError(f"Unsupported styled AXML string pool (styles={style_cnt})")
    utf8 = bool(flags & (1 << 8))
    offsets = struct.unpack_from(f"<{str_cnt}I", data, sp_off + sp_hdr)
    strings = []
    for off in offsets:
        p = sp_off + str_start + off
        if utf8:
            c1 = data[p]; p += 1
            if c1 & 0x80:
                p += 1
            b1 = data[p]; p += 1
            if b1 & 0x80:
                b1 = ((b1 & 0x7F) << 8) | data[p]; p += 1
            strings.append(data[p:p + b1].decode("utf-8"))
        else:
            n1, = struct.unpack_from("<H", data, p); p += 2
            if n1 & 0x8000:
                n2, = struct.unpack_from("<H", data, p); p += 2
                n1 = ((n1 & 0x7FFF) << 16) | n2
            strings.append(data[p:p + n1 * 2].decode("utf-16le"))
    return (root_hdr, sp_off, sp_hdr, sp_sz, flags, utf8, strings)

def rewrite_axml_package(data, old_pkg, new_pkg):
    root_hdr, sp_off, sp_hdr, sp_sz, flags, utf8, strings = _decode_axml_strings(data)
    replaced = 0
    new_strings = []
    for s in strings:
        if s == old_pkg:
            new_strings.append(new_pkg)
            replaced += 1
        elif s.startswith(old_pkg + ".") and s not in MANIFEST_PRESERVE_STRINGS:
            new_strings.append(new_pkg + s[len(old_pkg):])
            replaced += 1
        else:
            new_strings.append(s)
    if replaced == 0:
        raise RuntimeError(f"AndroidManifest.xml did not contain package string {old_pkg!r}")
    new_offsets = []
    pool = bytearray()
    for s in new_strings:
        new_offsets.append(len(pool))
        if utf8:
            raw = s.encode("utf-8")
            pool.extend(_encode_utf8_len(len(s)))
            pool.extend(_encode_utf8_len(len(raw)))
            pool.extend(raw)
            pool.append(0)
        else:
            raw = s.encode("utf-16le")
            pool.extend(_encode_utf16_len(len(raw) // 2))
            pool.extend(raw)
            pool.extend(b"\x00\x00")
    while len(pool) % 4 != 0:
        pool.append(0)
    new_str_start = sp_hdr + 4 * len(new_strings)
    new_sp_sz = new_str_start + len(pool)
    sp_header = struct.pack(
        "<HHIIIIII",
        0x0001,
        sp_hdr,
        new_sp_sz,
        len(new_strings),
        0,
        flags & ~1,
        new_str_start,
        0,
    )
    offsets_blob = struct.pack(f"<{len(new_offsets)}I", *new_offsets)
    tail = data[sp_off + sp_sz:]
    new_total = root_hdr + new_sp_sz + len(tail)
    out = struct.pack("<HHI", 0x0003, root_hdr, new_total) + sp_header + offsets_blob + bytes(pool) + tail
    _, _, _, _, _, _, verified = _decode_axml_strings(out)
    if new_pkg not in verified:
        raise RuntimeError(f"Rewritten AndroidManifest.xml missing {new_pkg!r}")
    if "com.android.webview.WebViewLibrary" in strings and "com.android.webview.WebViewLibrary" not in verified:
        raise RuntimeError("Rewritten AndroidManifest.xml lost com.android.webview.WebViewLibrary")
    return out

def rewrite_arsc_package(data, old_pkg, new_pkg):
    tbl_type, tbl_hdr, tbl_sz, _pkg_cnt = struct.unpack_from("<HHII", data, 0)
    if tbl_type != 0x0002:
        raise RuntimeError(f"Unexpected resources.arsc header type: 0x{tbl_type:04x}")
    encoded = new_pkg.encode("utf-16le")
    if len(encoded) > 254:
        raise RuntimeError(f"Package name too long for resources.arsc: {new_pkg!r}")
    padded = encoded.ljust(256, b"\x00")
    buf = bytearray(data)
    pos = tbl_hdr
    updated = 0
    while pos + 8 <= len(buf):
        ct, _chs, csz = struct.unpack_from("<HHI", buf, pos)
        if csz < 8:
            break
        if ct == 0x0200 and pos + 268 <= len(buf):
            cur = bytes(buf[pos + 12:pos + 268]).decode("utf-16le").rstrip("\x00")
            if cur == old_pkg:
                buf[pos + 12:pos + 268] = padded
                updated += 1
        pos += csz
    if updated == 0:
        raise RuntimeError(f"resources.arsc did not contain package chunk {old_pkg!r}")
    return bytes(buf)

def find_build_tool(name):
    for env_var in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        sdk = os.environ.get(env_var, "")
        if not sdk:
            continue
        bt_dir = Path(sdk) / "build-tools"
        if bt_dir.is_dir():
            versions = sorted(
                bt_dir.iterdir(),
                key=lambda p: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", p.name)],
                reverse=True,
            )
            for ver in versions:
                cand = ver / name
                if cand.is_file() and os.access(cand, os.X_OK):
                    return str(cand)
    found = shutil.which(name)
    if found:
        return found
    raise RuntimeError(f"Android build tool not found: {name}")

def clear_axml_use32bit_abi(data):
    buf = bytearray(data)
    root_type, root_hdr, _ = struct.unpack_from("<HHI", buf, 0)
    if root_type != 0x0003:
        raise RuntimeError(f"Unexpected AXML root chunk type: 0x{root_type:04x}")
    pos, res_ids, patched = root_hdr, [], 0
    while pos + 8 <= len(buf):
        ct, chs, csz = struct.unpack_from("<HHI", buf, pos)
        if csz < 8:
            break
        if ct == 0x0180:
            res_ids = list(struct.unpack_from(f"<{(csz - chs) // 4}I", buf, pos + chs))
        elif ct == 0x0102:
            attr_start, attr_size, attr_cnt = struct.unpack_from("<HHH", buf, pos + chs + 8)
            base = pos + chs + attr_start
            for i in range(attr_cnt):
                aoff = base + i * attr_size
                _ns, name_idx, _raw, _vsz, _zero, vtype, vdata = struct.unpack_from("<iiiHBBi", buf, aoff)
                if 0 <= name_idx < len(res_ids) and res_ids[name_idx] == 0x01010515 and vtype == 0x12 and vdata != 0:
                    struct.pack_into("<I", buf, aoff + 16, 0)
                    patched += 1
        pos += csz
    if patched == 0:
        raise RuntimeError("android:use32bitAbi=true not found in AndroidManifest.xml")
    return bytes(buf)

def repackage_webview_apk(src_apk, out_apk, old_pkg, new_pkg, clear_use32=False):
    zipalign = find_build_tool("zipalign")
    apksigner = find_build_tool("apksigner")
    keytool = shutil.which("keytool")
    if not keytool:
        raise RuntimeError("keytool not found on PATH")
    work = Path(tempfile.mkdtemp(prefix="wv-repack-"))
    try:
        unsigned_apk = work / "unsigned.apk"
        aligned_apk = work / "aligned.apk"
        keystore = work / "ci.p12"
        with zipfile.ZipFile(src_apk, "r") as zin, zipfile.ZipFile(unsigned_apk, "w") as zout:
            for info in zin.infolist():
                if info.filename.startswith("META-INF/"):
                    continue
                raw = zin.read(info.filename)
                if info.filename == "AndroidManifest.xml":
                    if new_pkg != old_pkg:
                        raw = rewrite_axml_package(raw, old_pkg, new_pkg)
                    if clear_use32:
                        raw = clear_axml_use32bit_abi(raw)
                elif info.filename == "resources.arsc" and new_pkg != old_pkg:
                    raw = rewrite_arsc_package(raw, old_pkg, new_pkg)
                out_info = zipfile.ZipInfo(filename=info.filename, date_time=info.date_time)
                out_info.compress_type = info.compress_type
                out_info.external_attr = info.external_attr
                zout.writestr(out_info, raw)
        run([zipalign, "-p", "-f", "4", str(unsigned_apk), str(aligned_apk)], timeout=180)
        run([
            keytool, "-genkeypair", "-noprompt",
            "-keystore", str(keystore), "-storetype", "PKCS12",
            "-alias", "ci", "-keyalg", "RSA", "-keysize", "2048", "-validity", "1",
            "-storepass", "android", "-keypass", "android", "-dname", "CN=CI",
        ], timeout=60)
        run([
            apksigner, "sign",
            "--v1-signing-enabled", "true", "--v2-signing-enabled", "true",
            "--ks", str(keystore), "--ks-key-alias", "ci",
            "--ks-pass", "pass:android", "--key-pass", "pass:android",
            "--out", str(out_apk), str(aligned_apk),
        ], timeout=180)
        run([apksigner, "verify", str(out_apk)], timeout=120)
    finally:
        shutil.rmtree(work, ignore_errors=True)

def cmd_install(api, apk_path):
    api = int(api)
    pin = pin_for_api(api)
    target_pkg = pin.get("install_package") or pin["package"]
    apk = Path(apk_path)
    if not apk.is_file():
        print(f"SystemWebView APK not found: {apk}", file=sys.stderr)
        return 1
    digest, size = sha256_file(apk)
    if digest != pin["sha256"] or size != pin["bytes"]:
        print(f"SystemWebView SHA-256 mismatch: expected {pin['sha256']} ({pin['bytes']} B), got {digest} ({size} B)", file=sys.stderr)
        return 1

    before_dump = adb("shell", "dumpsys", "webviewupdate", check=False, timeout=30).stdout
    before_pkg, before_ver = parse_current_webview(before_dump)
    print(f"WebView before switch: {before_pkg} {before_ver}", file=sys.stderr)

    repack_dir = None
    install_apk = apk
    try:
        if target_pkg != pin["package"] or api == 30:
            repack_dir = Path(tempfile.mkdtemp(prefix="wv-install-"))
            install_apk = repack_dir / "SystemWebView-repackaged.apk"
            print(f"Repackaging pinned {pin['package']} {pin['version']} -> {target_pkg} for API {api} (64-bit: {api == 30})...", file=sys.stderr)
            repackage_webview_apk(apk, install_apk, pin["package"], target_pkg, clear_use32=api == 30)

        if api < 29:
            adb("shell", "cmd", "webviewupdate", "enable-redundant-packages", check=False, timeout=30)

        inst = adb("install", "-r", "-d", str(install_apk), check=False, timeout=300)
        combined = (inst.stdout + "\n" + inst.stderr).strip()
        if api == 30:
            abi = adb("shell", "dumpsys", "package", target_pkg, check=False, timeout=30).stdout
            print("WebView ABI: " + " ".join(l.strip() for l in abi.splitlines() if "CpuAbi" in l), file=sys.stderr)
        rooted = False
        if inst.returncode != 0 and any(tok in combined for tok in (
            "INSTALL_FAILED_UPDATE_INCOMPATIBLE",
            "INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES",
            "signatures do not match",
        )):
            print(f"Preinstalled {target_pkg} has a different key; removing system copy on writable-system emulator...", file=sys.stderr)
            pkg_lines = adb("shell", "pm", "list", "packages", "-f", "-u", target_pkg, check=False, timeout=30).stdout
            sys_paths = []
            for line in pkg_lines.splitlines():
                m = re.match(r"^\s*package:(\S+)=" + re.escape(target_pkg) + r"\s*$", line)
                if m:
                    p = m.group(1)
                    if any(p.startswith(pref) for pref in ("/system/app/", "/system/priv-app/", "/product/app/", "/product/priv-app/", "/system_ext/app/")):
                        sys_paths.append(p)
            if not sys_paths:
                print(f"Could not find preinstalled system path for {target_pkg}:\n{pkg_lines}\n{combined}", file=sys.stderr)
                return 1
            adb("root", check=False, timeout=30)
            rooted = True
            adb("wait-for-device", timeout=60)
            for _ in range(30):
                if adb("shell", "getprop", "ro.build.version.sdk", check=False, timeout=10).stdout.strip():
                    break
                time.sleep(2)
            rem = adb("remount", check=False, timeout=60)
            rem_out = (rem.stdout + "\n" + rem.stderr).lower()
            if rem.returncode != 0 or "verity" in rem_out or "read-only" in rem_out or "reboot" in rem_out:
                if 29 <= api <= 30:
                    adb("shell", "avbctl", "disable-verification", check=False, timeout=30)
                adb("disable-verity", check=False, timeout=60)
                adb("reboot", check=False, timeout=30)
                time.sleep(5)
                wait_device_ready()
                adb("root", check=False, timeout=30)
                adb("wait-for-device", timeout=60)
                for _ in range(30):
                    if adb("shell", "getprop", "ro.build.version.sdk", check=False, timeout=10).stdout.strip():
                        break
                    time.sleep(2)
                rem = adb("remount", check=False, timeout=60)
                if rem.returncode != 0:
                    print(f"adb remount failed after disable-verity: {rem.stdout} {rem.stderr}", file=sys.stderr)
                    return 1
            adb("shell", "stop", check=False, timeout=30)
            time.sleep(1)
            for sp in sys_paths:
                parent = str(Path(sp).parent)
                if parent.count("/") >= 3:
                    adb("shell", "rm", "-rf", parent, check=False, timeout=30)
                else:
                    adb("shell", "rm", "-f", sp, check=False, timeout=30)
            adb("shell", "start", check=False, timeout=30)
            time.sleep(5)
            wait_device_ready()
            adb("uninstall", target_pkg, check=False, timeout=60)
            inst = adb("install", "-r", "-d", str(install_apk), check=False, timeout=300)
            combined = (inst.stdout + "\n" + inst.stderr).strip()

        if inst.returncode != 0:
            print(f"adb install SystemWebView.apk failed:\n{combined}", file=sys.stderr)
            return 1

        adb("shell", "pm", "enable", target_pkg, check=False, timeout=30)
        adb("shell", "pm", "install-existing", "--user", "0", target_pkg, check=False, timeout=30)
        sw = adb("shell", "cmd", "webviewupdate", "set-webview-implementation", target_pkg, check=False, timeout=60)
        print(f"set-webview-implementation rc={sw.returncode}: {(sw.stdout + ' ' + sw.stderr).strip()}", file=sys.stderr)

        if rooted or "uid=0(" in adb("shell", "id", check=False, timeout=15).stdout:
            adb("unroot", check=False, timeout=30)
            adb("wait-for-device", timeout=60)
            time.sleep(2)

        cur_pkg, cur_ver, dump = None, None, ""
        for _ in range(6):
            dump = adb("shell", "dumpsys", "webviewupdate", check=False, timeout=30).stdout
            cur_pkg, cur_ver = parse_current_webview(dump)
            if cur_pkg == target_pkg and cur_ver == pin["version"]:
                break
            time.sleep(2)

        if cur_pkg != target_pkg or cur_ver != pin["version"]:
            print(
                f"WebView switch verification failed: expected ({target_pkg}, {pin['version']}), "
                f"got ({cur_pkg}, {cur_ver})\n--- dumpsys webviewupdate ---\n{dump}",
                file=sys.stderr,
            )
            return 1

        print(json.dumps({
            "status": "PASS",
            "package": cur_pkg,
            "version": cur_ver,
            "revision": pin["revision"],
            "sha256": pin["sha256"],
            "previous": f"{before_pkg} {before_ver}".strip(),
        }))
        return 0
    finally:
        if repack_dir is not None:
            shutil.rmtree(repack_dir, ignore_errors=True)

def dump_ui():
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml", check=False, timeout=30)
    return adb("shell", "cat", "/sdcard/ui.xml", check=False, timeout=30).stdout

def shot(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("wb") as fh:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=fh, check=False, timeout=30)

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
            "pkg": node.attrib.get("package", ""),
            "res": node.attrib.get("resource-id", ""),
            "desc": node.attrib.get("content-desc", ""),
            "text": node.attrib.get("text", ""),
            "enabled": node.attrib.get("enabled", "true") == "true",
            "clickable": node.attrib.get("clickable", "false") == "true",
            "w": x2 - x1,
            "h": y2 - y1,
            "area": (x2 - x1) * (y2 - y1),
            "cx": (x1 + x2) // 2,
            "cy": (y1 + y2) // 2,
        })
    return nodes

def dismiss_system_dialog(xml_text):
    for n in parse_nodes(xml_text):
        if n["res"] in ("android:id/aerr_close", "android:id/aerr_wait"):
            adb("shell", "input", "tap", str(n["cx"]), str(n["cy"]), check=False, timeout=20)
            time.sleep(0.5)
            return True
    return False

def find_update_button(xml_text):
    nodes = parse_nodes(xml_text)
    candidates = []
    for n in nodes:
        label = (n["text"] or n["desc"]).strip().lower()
        if label != "update":
            continue
        if not n["enabled"] or not n["clickable"]:
            continue
        if n["h"] < 40 or n["w"] < 60:
            continue
        is_btn = 0 if "Button" in n["cls"] else 1
        candidates.append((is_btn, n["area"], n))
    if not candidates:
        return None
    candidates.sort(key=lambda t: (t[0], t[1]))
    return candidates[0][2]

def app_ui_ready(xml_text, app):
    low = xml_text.lower()
    nodes = parse_nodes(xml_text)
    if app in ("opus", "video"):
        for n in nodes:
            if n["res"].endswith("/settings-open") or n["res"] == "settings-open":
                return True
            if n["res"].endswith("/choose-file") or n["res"] == "choose-file":
                return True
            if n["cls"] not in CONTAINER_CLASSES and (n["desc"].lower() == "settings" or n["text"].lower() == "settings"):
                return True
        return False
    if app == "rapier":
        if "opened in plain text" in low:
            return True
        for n in nodes:
            if n["res"].endswith("/btn-overflow") or n["res"] == "btn-overflow":
                return True
            if n["cls"] not in CONTAINER_CLASSES and n["desc"].lower() in ("settings", "notes settings"):
                return True
        return False
    if app == "watercolor":
        for n in nodes:
            if n["cls"] not in CONTAINER_CLASSES and (n["text"].lower() == "done" or n["desc"].lower() == "canvas"):
                return True
        return False
    return False

def resumed_activity_line(activities_dump):
    for key in ("topResumedActivity", "mResumedActivity", "ResumedActivity"):
        for line in activities_dump.splitlines():
            if key in line:
                return line.strip()
    return ""

def is_launcher_line(line):
    low = line.lower()
    return any(tok in low for tok in ("launcher", "recentsactivity", "fallbackhome"))

def is_update_screen(xml_text):
    low = xml_text.lower()
    return "update android system webview" in low or "update chrome in google play" in low

def check_play_intent_proof(activities_dump, recents_dump, logcat_text, ui_xml):
    combined = "\n".join((activities_dump, recents_dump, logcat_text, ui_xml))
    for exact in (PLAY_MARKET_URL, PLAY_WEB_URL, PLAY_MARKET_URL.replace("com.google.android.webview", "com.android.chrome"), PLAY_WEB_URL.replace("com.google.android.webview", "com.android.chrome")):
        if exact in combined:
            return f"exact:{exact}"
    for line in logcat_text.splitlines():
        if "START u" not in line or "act=android.intent.action.VIEW" not in line:
            continue
        if "dat=market://details" in line or "dat=https://play.google.com/" in line or ("dat=market:" in line and "com.android.vending" in line):
            return f"start-log:{line.strip()[:220]}"
    return ""

def app_fatal_crash(pkg):
    crashes = adb("logcat", "-d", "-s", "AndroidRuntime:E", check=False, timeout=20).stdout
    blocks = re.split(r"(?=^.*FATAL EXCEPTION)", crashes, flags=re.M)
    ours = [b for b in blocks if "FATAL EXCEPTION" in b and re.search(r"Process:\s*" + re.escape(pkg) + r"\b", b)]
    return ours[-1][:2500] if ours else ""

def cmd_check_stock(args):
    pkg, activity, app_label, out_dir = args[0:4]
    api, app, prefix, no_clear = 0, "opus", "stock", False
    i = 4
    while i < len(args):
        if args[i] == "--api":
            api = int(args[i + 1]); i += 2
        elif args[i] == "--app":
            app = args[i + 1]; i += 2
        elif args[i] == "--prefix":
            prefix = args[i + 1]; i += 2
        elif args[i] == "--no-clear":
            no_clear = True; i += 1
        else:
            raise SystemExit(f"unknown check-stock arg: {args[i]}")
    out = Path(out_dir)
    logs = out / "logs"
    shots = out / "screenshots"
    logs.mkdir(parents=True, exist_ok=True)
    shots.mkdir(parents=True, exist_ok=True)

    wv_dump = adb("shell", "dumpsys", "webviewupdate", check=False, timeout=30).stdout
    wv_pkg, wv_ver = parse_current_webview(wv_dump)
    stock_wv = f"{wv_pkg} {wv_ver}".strip() if wv_pkg else wv_dump.strip()[:120]

    report = {
        "api": api,
        "app": app,
        "package": pkg,
        "webView": stock_wv,
        "outcome": "",
        "status": "FAIL",
        "detail": "",
        "failure": "",
    }
    def finish(rc):
        (out / "stock-report.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        return rc

    if not no_clear:
        adb("shell", "pm", "clear", pkg, check=False, timeout=30)
    adb("shell", "pm", "grant", pkg, "android.permission.POST_NOTIFICATIONS", check=False, timeout=20)
    adb("logcat", "-c", check=False, timeout=20)
    try:
        adb("shell", "am", "start", "-n", f"{pkg}/{activity}", check=False, timeout=30)
    except subprocess.TimeoutExpired:
        pass

    deadline = time.time() + 30
    started_at = time.time()
    last_xml = ""
    while time.time() < deadline:
        fatal = app_fatal_crash(pkg)
        if fatal:
            shot(shots / f"{prefix}-01-crash.png")
            (logs / f"{prefix}-logcat.txt").write_text(adb("logcat", "-d", "-t", "300", check=False, timeout=20).stdout)
            report.update({"outcome": "crash", "status": "FAIL", "failure": f"FATAL EXCEPTION on stock WebView ({stock_wv}):\n{fatal}"})
            return finish(1)

        last_xml = dump_ui()
        if dismiss_system_dialog(last_xml):
            continue

        if is_update_screen(last_xml):
            time.sleep(0.8)
            last_xml = dump_ui()
            shot(shots / f"{prefix}-01-update-screen.png")
            (logs / f"{prefix}-01-update-screen.xml").write_text(last_xml)
            btn = find_update_button(last_xml)
            if not btn:
                report.update({
                    "outcome": "update-screen-no-button",
                    "status": "FAIL",
                    "failure": f"WebView update screen shown on stock WebView ({stock_wv}) with no working Update button",
                })
                return finish(1)

            res_market = adb("shell", "pm", "resolve-activity", "-a", "android.intent.action.VIEW", "-d", PLAY_MARKET_URL, check=False, timeout=20).stdout
            res_web = adb("shell", "pm", "resolve-activity", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", PLAY_WEB_URL, check=False, timeout=20).stdout
            (logs / f"{prefix}-resolve-update.txt").write_text(f"=== market ===\n{res_market}\n=== web ===\n{res_web}\n")
            adb("logcat", "-c", check=False, timeout=20)
            adb("shell", "input", "tap", str(btn["cx"]), str(btn["cy"]), check=False, timeout=20)

            left_app, proof, resumed = False, "", ""
            act_dump, rec_dump, lc_text, after_xml = "", "", "", ""
            tap_deadline = time.time() + 10
            while time.time() < tap_deadline:
                time.sleep(0.8)
                act_dump = adb("shell", "dumpsys", "activity", "activities", check=False, timeout=30).stdout
                rec_dump = adb("shell", "dumpsys", "activity", "recents", check=False, timeout=30).stdout
                lc_text = adb("logcat", "-d", "-s", "ActivityManager:I", "ActivityTaskManager:I", check=False, timeout=20).stdout
                resumed = resumed_activity_line(act_dump)
                after_xml = dump_ui()
                if resumed and (pkg + "/") not in resumed and not is_launcher_line(resumed):
                    left_app = True
                if not proof:
                    proof = check_play_intent_proof(act_dump, rec_dump, lc_text, after_xml)
                if left_app and proof:
                    time.sleep(1.0)
                    after_xml = dump_ui()
                    break

            shot(shots / f"{prefix}-02-after-update-tap.png")
            (logs / f"{prefix}-02-after-update-tap.xml").write_text(after_xml)
            (logs / f"{prefix}-update-logcat.txt").write_text(lc_text)
            (logs / f"{prefix}-activities.txt").write_text(act_dump[:20000])
            fatal_after = app_fatal_crash(pkg)
            adb("shell", "input", "keyevent", "KEYCODE_HOME", check=False, timeout=20)
            adb("shell", "am", "force-stop", pkg, check=False, timeout=20)
            if fatal_after:
                report.update({"outcome": "crash-after-update-tap", "status": "FAIL", "failure": fatal_after})
                return finish(1)
            if left_app and proof:
                report.update({
                    "outcome": "webview-update-screen",
                    "status": "PASS",
                    "detail": f"Update button opened Play page for com.google.android.webview ({proof}; activity={resumed[:120]})",
                    "updateButton": btn,
                    "openedActivity": resumed[:200],
                    "intentProof": proof,
                })
                return finish(0)
            report.update({
                "outcome": "update-button-failed",
                "status": "FAIL",
                "failure": (
                    f"Update button tapped at ({btn['cx']},{btn['cy']}) on stock WebView ({stock_wv}) "
                    f"but did not open Play page for com.google.android.webview "
                    f"(leftApp={left_app}, proof={proof!r}, resumed={resumed[:140]!r})"
                ),
                "updateButton": btn,
                "openedActivity": resumed[:200],
                "intentProof": proof,
            })
            return finish(1)

        if app_ui_ready(last_xml, app):
            shot(shots / f"{prefix}-01-app-launched.png")
            (logs / f"{prefix}-01-app-launched.xml").write_text(last_xml)
            report.update({
                "outcome": "app-launched",
                "status": "LAUNCHED",
                "detail": f"App opened on stock WebView ({stock_wv}); running full walk to verify",
            })
            return finish(10)

        if time.time() - started_at >= 4.0:
            pid = adb("shell", "pidof", pkg, check=False, timeout=20).stdout.strip()
            resumed = resumed_activity_line(adb("shell", "dumpsys", "activity", "activities", check=False, timeout=30).stdout)
            if not pid or (resumed and (pkg + "/") not in resumed):
                time.sleep(1.0)
                last_xml = dump_ui()
                if is_update_screen(last_xml) or app_ui_ready(last_xml, app):
                    continue
                shot(shots / f"{prefix}-01-exited.png")
                (logs / f"{prefix}-01-exited.xml").write_text(last_xml)
                (logs / f"{prefix}-logcat.txt").write_text(adb("logcat", "-d", "-t", "300", check=False, timeout=20).stdout)
                report.update({
                    "outcome": "exited",
                    "status": "FAIL",
                    "failure": f"App exited/left foreground on stock WebView ({stock_wv}) without showing a WebView update screen (pid={pid!r}, resumed={resumed[:140]!r})",
                })
                return finish(1)
        time.sleep(0.8)

    shot(shots / f"{prefix}-01-timeout.png")
    (logs / f"{prefix}-01-timeout.xml").write_text(last_xml)
    (logs / f"{prefix}-logcat.txt").write_text(adb("logcat", "-d", "-t", "300", check=False, timeout=20).stdout)
    report.update({
        "outcome": "timeout",
        "status": "FAIL",
        "failure": f"Neither WebView update screen nor app UI appeared within 30s on stock WebView ({stock_wv})",
    })
    return finish(1)

def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: ci-webview.py <pin|fetch|install|check-stock> ...")
    cmd = sys.argv[1]
    if cmd == "pin":
        print(json.dumps(pin_for_api(sys.argv[2])))
        return 0
    if cmd == "fetch":
        return cmd_fetch(sys.argv[2], sys.argv[3])
    if cmd == "install":
        return cmd_install(sys.argv[2], sys.argv[3])
    if cmd == "check-stock":
        return cmd_check_stock(sys.argv[2:])
    raise SystemExit(f"unknown subcommand: {cmd}")

if __name__ == "__main__":
    sys.exit(main())
