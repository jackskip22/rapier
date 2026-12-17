// SPDX-License-Identifier: AGPL-3.0-only
use std::collections::HashMap;
use std::os::unix::process::CommandExt;
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

pub fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(value) = u8::from_str_radix(
                std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("zz"),
                16,
            ) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub const NO_CHOOSER: &str =
    "No file chooser is available. Open a file from your file manager or run rapier-linux with its path, or install xdg-desktop-portal and its backend for your desktop.";
pub const CHOOSER_FAILED: &str = "File chooser did not answer. Try again.";

pub fn pick(save: bool, name: &str, title: &str, directory: bool, start: &std::path::Path, parent: &str) -> Result<String, String> {
    pick_inner(save, name, title, directory, start, parent).map_err(|error| {
        let absent = match &error {
            zbus::Error::MethodError(name, _, _) => matches!(name.as_str(),
                "org.freedesktop.DBus.Error.ServiceUnknown" | "org.freedesktop.DBus.Error.NameHasNoOwner" |
                "org.freedesktop.DBus.Error.UnknownMethod" | "org.freedesktop.DBus.Error.UnknownInterface"),
            zbus::Error::Address(_) | zbus::Error::Connection(_, _) => true,
            _ => false,
        };
        if absent { NO_CHOOSER } else { CHOOSER_FAILED }.to_string()
    })
}

fn pick_inner(save: bool, name: &str, title: &str, directory: bool, start: &std::path::Path, parent: &str) -> zbus::Result<String> {
    let connection = zbus::blocking::connection::Builder::session()?
        .method_timeout(std::time::Duration::from_secs(10)).build()?;
    let sender = connection
        .unique_name()
        .map(|n| n.trim_start_matches(':').replace('.', "_"))
        .unwrap_or_default();
    let token = format!("rapier{}", crate::random_hex(8));
    let handle = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
    let rule = zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface("org.freedesktop.portal.Request")?
        .member("Response")?
        .path(handle.as_str())?
        .build();
    let responses = zbus::blocking::MessageIterator::for_match_rule(rule, &connection, Some(1))?;
    let mut options: HashMap<&str, Value> = HashMap::new();
    options.insert("handle_token", Value::from(token.as_str()));
    options.insert("modal", Value::from(true));
    if directory {
        options.insert("directory", Value::from(true));
    }
    if save {
        options.insert("current_name", Value::from(name));
    }
    let mut folder = std::os::unix::ffi::OsStrExt::as_bytes(start.as_os_str()).to_vec();
    if start.is_dir() && !folder.is_empty() {
        folder.push(0);
        options.insert("current_folder", Value::from(folder));
    }
    let chooser = Proxy::new(
        &connection,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.FileChooser",
    )?;
    let request: OwnedObjectPath = chooser.call(
        if save { "SaveFile" } else { "OpenFile" },
        &(parent, title, options),
    )?;
    let (code, results) = wait_response(connection, responses, request, "org.freedesktop.portal.Desktop", None)?;
    if code != 0 {
        return Ok(String::new());
    }
    let uris: Vec<String> = results
        .get("uris")
        .and_then(|v| Vec::<String>::try_from(v.try_clone().ok()?).ok())
        .unwrap_or_default();
    Ok(uris
        .first()
        .and_then(|uri| uri.strip_prefix("file://"))
        .map(percent_decode)
        .unwrap_or_default())
}

fn wait_response(connection: Connection, responses: zbus::blocking::MessageIterator, request: OwnedObjectPath,
    peer: &str, cancelled: Option<&std::sync::atomic::AtomicBool>) -> zbus::Result<(u32, HashMap<String, OwnedValue>)> {
    use std::pin::Pin;
    use std::task::{Context, Poll, Wake, Waker};
    use std::time::{Duration, Instant};
    use zbus::export::futures_core::Stream;
    struct ResponseWake(std::thread::Thread);
    impl Wake for ResponseWake {
        fn wake(self: std::sync::Arc<Self>) { self.0.unpark(); }
    }
    let waker = Waker::from(std::sync::Arc::new(ResponseWake(std::thread::current())));
    let mut context = Context::from_waker(&waker);
    let mut responses = responses.into_inner();
    let interval = if cancelled.is_some() { Duration::from_millis(100) } else { Duration::from_secs(2) };
    let mut checked = Instant::now();
    let message = loop {
        match Pin::new(&mut responses).poll_next(&mut context) {
            Poll::Ready(Some(message)) => break message?,
            Poll::Ready(None) => return Err(zbus::Error::Failure("the portal closed without an answer".into())),
            Poll::Pending => (),
        }
        if cancelled.is_some_and(|v| v.load(std::sync::atomic::Ordering::Acquire)) {
            let closed = Proxy::new(&connection, peer, request.as_str(), "org.freedesktop.portal.Request")
                .and_then(|proxy| proxy.call::<_, _, ()>("Close", &()));
            let queued = Pin::new(&mut responses).poll_next(&mut context);
            let _ = connection.clone().close();
            match queued {
                Poll::Ready(Some(message)) => break message?,
                Poll::Pending if closed.is_ok() => return Ok((1, HashMap::new())),
                _ => return Err(zbus::Error::Failure("the attachment chooser cancellation was not confirmed".into())),
            }
        }
        std::thread::park_timeout(interval);
        if checked.elapsed() < Duration::from_secs(2) { continue; }
        let (asked, replied) = std::sync::mpsc::channel();
        let (probe, path, destination) = (connection.clone(), request.to_string(), peer.to_owned());
        std::thread::spawn(move || {
            let _ = asked.send(Proxy::new(&probe, destination.as_str(), path.as_str(), "org.freedesktop.DBus.Introspectable")
                .and_then(|p| p.call::<_, _, String>("Introspect", &())).is_ok());
        });
        let alive = replied.recv_timeout(Duration::from_secs(3)).unwrap_or(false);
        checked = Instant::now();
        if !alive {
            match Pin::new(&mut responses).poll_next(&mut context) {
                Poll::Ready(Some(message)) => break message?,
                _ => {
                    let _ = connection.clone().close();
                    return Err(zbus::Error::Failure("the file chooser went away".into()));
                }
            }
        }
    };
    message.body().deserialize()
}

pub fn attachment_open_available() -> bool {
    (|| -> zbus::Result<bool> {
        let connection = zbus::blocking::connection::Builder::session()?
            .method_timeout(std::time::Duration::from_secs(2)).build()?;
        let portal = Proxy::new(&connection, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.OpenURI")?;
        Ok(portal.get_property::<u32>("version")? >= 3)
    })().unwrap_or(false)
}

#[derive(Debug, PartialEq)]
pub struct AttachmentOutcome {
    pub result: Result<bool, String>,
    pub retain: bool,
}

pub fn open_attachment(file: &std::fs::File, parent: &str, cancelled: &std::sync::atomic::AtomicBool) -> AttachmentOutcome {
    let mut retain = false;
    let result = (|| -> zbus::Result<bool> {
        let stopped = || cancelled.load(std::sync::atomic::Ordering::Acquire);
        if stopped() { return Ok(false); }
        let connection = zbus::blocking::connection::Builder::session()?
            .method_timeout(std::time::Duration::from_secs(2)).build()?;
        let bus = Proxy::new(&connection, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus")?;
        let peer: String = bus.call("GetNameOwner", &("org.freedesktop.portal.Desktop",))?;
        let portal = Proxy::new(&connection, peer.as_str(), "/org/freedesktop/portal/desktop", "org.freedesktop.portal.OpenURI")?;
        if portal.get_property::<u32>("version")? < 3 { return Err(zbus::Error::Failure("the attachment app chooser is unavailable".into())); }
        let sender = connection.unique_name().map(|n| n.trim_start_matches(':').replace('.', "_")).unwrap_or_default();
        let token = format!("rapier{}", crate::random_hex(16));
        let handle = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
        let rule = zbus::MatchRule::builder().msg_type(zbus::message::Type::Signal).sender(peer.as_str())?
            .interface("org.freedesktop.portal.Request")?.member("Response")?.path(handle.as_str())?.build();
        let responses = zbus::blocking::MessageIterator::for_match_rule(rule, &connection, Some(1))?;
        let mut options: HashMap<&str, Value> = HashMap::new();
        options.insert("handle_token", Value::from(token.as_str()));
        options.insert("ask", Value::from(true));
        options.insert("writable", Value::from(false));
        if stopped() { return Ok(false); }
        retain = true;
        let request: OwnedObjectPath = portal.call("OpenFile", &(parent, zbus::zvariant::Fd::from(file), options))?;
        if request.as_str() != handle {
            if let Ok(proxy) = Proxy::new(&connection, peer.as_str(), request.as_str(), "org.freedesktop.portal.Request") {
                let _ = proxy.call::<_, _, ()>("Close", &());
            }
            let _ = connection.clone().close();
            return Err(zbus::Error::Failure("the attachment chooser changed its request".into()));
        }
        match wait_response(connection, responses, request, &peer, Some(cancelled))?.0 {
            0 => Ok(true),
            1 => { retain = false; Ok(false) },
            2 => { retain = false; Err(zbus::Error::Failure("the attachment app chooser failed".into())) },
            _ => Err(zbus::Error::Failure("the attachment app chooser returned an unknown response".into())),
        }
    })().map_err(|e| e.to_string());
    AttachmentOutcome { result, retain }
}

pub fn tell(summary: &str, body: &str) {
    let notified = (|| -> zbus::Result<u32> {
        let connection = Connection::session()?;
        let notifications = Proxy::new(
            &connection,
            "org.freedesktop.Notifications",
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
        )?;
        let actions: Vec<&str> = Vec::new();
        let hints: HashMap<&str, Value> = HashMap::new();
        notifications.call("Notify", &("Rapier", 0u32, "rapier", summary, body, actions, hints, 0i32))
    })();
    if notified.is_ok() {
        return;
    }
    let text = format!("{summary}\n\n{body}");
    for (tool, args) in [
        ("zenity", vec!["--error", "--title=Rapier", "--no-markup", "--text"]),
        ("kdialog", vec!["--title", "Rapier", "--error"]),
        ("xmessage", vec!["-center", "-title", "Rapier"]),
    ] {
        if let Some(path) = crate::which(tool) {
            if std::process::Command::new(path).args(&args).arg(&text).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null()).process_group(0).spawn().is_ok() {
                return;
            }
        }
    }
}

pub fn x11_parent(pid: u32) -> String {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{AtomEnum, ConnectionExt, MapState, Window};
    let Ok((conn, screen)) = x11rb::connect(None) else { return String::new() };
    let root = conn.setup().roots[screen].root;
    let atom = |name: &str| conn.intern_atom(false, name.as_bytes()).ok().and_then(|c| c.reply().ok()).map(|r| r.atom);
    let Some(pid_atom) = atom("_NET_WM_PID") else { return String::new() };
    let owned = |window: Window| -> bool {
        let pid_ok = conn.get_property(false, window, pid_atom, AtomEnum::CARDINAL, 0, 1).ok().and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().and_then(|mut v| v.next())) == Some(pid);
        let class_ok = conn.get_property(false, window, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 64).ok().and_then(|c| c.reply().ok())
            .is_some_and(|r| String::from_utf8_lossy(&r.value).split('\0').any(|part| part == "rapier"));
        let mapped = conn.get_window_attributes(window).ok().and_then(|c| c.reply().ok()).is_some_and(|a| a.map_state == MapState::VIEWABLE);
        pid_ok && class_ok && mapped
    };
    let mut found: Vec<Window> = Vec::new();
    for top in conn.query_tree(root).ok().and_then(|c| c.reply().ok()).map(|r| r.children).unwrap_or_default() {
        if owned(top) {
            found.push(top);
        } else {
            for child in conn.query_tree(top).ok().and_then(|c| c.reply().ok()).map(|r| r.children).unwrap_or_default() {
                if owned(child) {
                    found.push(child);
                }
            }
        }
    }
    let focus = conn.get_input_focus().ok().and_then(|c| c.reply().ok()).map(|r| r.focus);
    let chosen = focus
        .and_then(|mut w| {
            for _ in 0..4 {
                if found.contains(&w) {
                    return Some(w);
                }
                w = conn.query_tree(w).ok()?.reply().ok()?.parent;
            }
            None
        })
        .or_else(|| found.first().copied());
    chosen.map(|w| format!("x11:{w:x}")).unwrap_or_default()
}

fn unwrap_u32(value: OwnedValue) -> Option<u32> {
    let mut inner: Value = value.into();
    while let Value::Value(next) = inner {
        inner = *next;
    }
    u32::try_from(inner).ok()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Desktop {
    Dark(bool),
    Contrast(bool),
}

fn desktop_of(key: &str, value: OwnedValue) -> Option<Desktop> {
    let number = unwrap_u32(value)?;
    match key {
        "color-scheme" => match number { 1 => Some(Desktop::Dark(true)), 2 => Some(Desktop::Dark(false)), _ => None },
        "contrast" => Some(Desktop::Contrast(number == 1)),
        _ => None,
    }
}

fn gsettings(schema: &str, key: &str) -> Option<String> {
    std::process::Command::new("gsettings")
        .args(["get", schema, key])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().trim_matches('\'').to_lowercase())
}

fn dark_setting() -> Option<bool> {
    if let Ok(name) = std::env::var("GTK_THEME") {
        let name = name.to_lowercase();
        if name.ends_with(":dark") {
            return Some(true);
        }
        if !name.is_empty() {
            return Some(name.ends_with("-dark"));
        }
    }
    let interface = "org.gnome.desktop.interface";
    match gsettings(interface, "color-scheme").as_deref() {
        Some("prefer-dark") => return Some(true),
        Some("prefer-light") => return Some(false),
        _ => {}
    }
    gsettings(interface, "gtk-theme").map(|name| name.ends_with("-dark"))
}

fn contrast_setting() -> Option<bool> {
    if let Ok(name) = std::env::var("GTK_THEME") {
        if !name.is_empty() {
            return Some(name.to_lowercase().starts_with("highcontrast"));
        }
    }
    if gsettings("org.gnome.desktop.a11y.interface", "high-contrast").as_deref() == Some("true") {
        return Some(true);
    }
    gsettings("org.gnome.desktop.interface", "gtk-theme").map(|name| name.starts_with("highcontrast"))
}

pub fn watch_desktop(send: impl Fn(Desktop) + Send + Sync + 'static) {
    use std::sync::atomic::{AtomicBool, Ordering};
    let send = std::sync::Arc::new(send);
    let spoke = std::sync::Arc::new([AtomicBool::new(false), AtomicBool::new(false)]);
    let slot = |setting: &Desktop| match setting { Desktop::Dark(_) => 0, Desktop::Contrast(_) => 1 };
    {
        let (send, spoke) = (send.clone(), spoke.clone());
        std::thread::spawn(move || {
            for setting in [dark_setting().map(Desktop::Dark), contrast_setting().map(Desktop::Contrast)].into_iter().flatten() {
                if !spoke[slot(&setting)].load(Ordering::SeqCst) {
                    send(setting);
                }
            }
        });
    }
    std::thread::spawn(move || {
        let _ = (|| -> zbus::Result<()> {
            let connection = Connection::session()?;
            let rule = zbus::MatchRule::builder()
                .msg_type(zbus::message::Type::Signal)
                .interface("org.freedesktop.portal.Settings")?
                .member("SettingChanged")?
                .path("/org/freedesktop/portal/desktop")?
                .build();
            let changes = zbus::blocking::MessageIterator::for_match_rule(rule, &connection, None)?;
            let reader = connection.clone();
            let (send_read, spoke_read) = (send.clone(), spoke.clone());
            std::thread::spawn(move || {
                for key in ["color-scheme", "contrast"] {
                    let read = (|| -> zbus::Result<Option<Desktop>> {
                        let settings = Proxy::new(
                            &reader,
                            "org.freedesktop.portal.Desktop",
                            "/org/freedesktop/portal/desktop",
                            "org.freedesktop.portal.Settings",
                        )?;
                        let answer: OwnedValue = settings.call("Read", &("org.freedesktop.appearance", key))?;
                        Ok(desktop_of(key, answer))
                    })();
                    if let Ok(Some(setting)) = read {
                        spoke_read[slot(&setting)].store(true, Ordering::SeqCst);
                        send_read(setting);
                    }
                }
            });
            for message in changes {
                let Ok(message) = message else { continue };
                let Ok((namespace, key, value)) = message.body().deserialize::<(String, String, OwnedValue)>() else { continue };
                if namespace == "org.freedesktop.appearance" {
                    if let Some(setting) = desktop_of(&key, value) {
                        spoke[slot(&setting)].store(true, Ordering::SeqCst);
                        send(setting);
                    }
                }
            }
            Ok(())
        })();
    });
}
