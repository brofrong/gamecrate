//! Android: то, чего не умеют ни WebView, ни Tauri, — игра на весь экран и горизонтально, экран не
//! гаснет, очередь в свёрнутом приложении. Делает это `ScreenPlugin.kt` (`gen/android`). Страницам
//! сайта плагин не виден: зовёт его только Rust из команд моста.

use crate::status::{tray_label, Status};
use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime, Url};

struct Screen<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
struct Toggle {
    on: bool,
}

#[derive(Serialize)]
struct ServerStatus {
    text: Option<String>,
    queued: bool,
    playing: bool,
}

#[derive(Serialize)]
struct ServerReady {
    title: String,
    body: String,
}

#[derive(Deserialize)]
struct Launch {
    url: Option<Url>,
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("screen")
        .setup(|app, api| {
            let handle = api.register_android_plugin("ru.brofrong.gamecrate", "ScreenPlugin")?;
            app.manage(Screen(handle));
            Ok(())
        })
        .build()
}

/// Не ждём ответа: команды сайта идут в главном потоке, а плагину для ответа нужен он же.
fn call<R: Runtime>(
    app: &AppHandle<R>,
    command: &'static str,
    args: impl Serialize + Send + 'static,
) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let screen = app.state::<Screen<R>>();
        let done = screen.0.run_mobile_plugin_async::<()>(command, args).await;
        if let Err(err) = done {
            eprintln!("gamecrate: {command}: {err}");
        }
    });
}

/// Ссылка `gamecrate://`, которой запустили приложение (`MainActivity.takeLaunchLink`).
pub fn launch_link<R: Runtime>(app: &AppHandle<R>) -> Option<Url> {
    match app
        .state::<Screen<R>>()
        .0
        .run_mobile_plugin::<Launch>("launchLink", ())
    {
        Ok(launch) => launch.url,
        Err(err) => {
            eprintln!("gamecrate: ссылка запуска: {err}");
            None
        }
    }
}

/// Спрятать системные полосы и повернуть горизонтально / вернуть как было.
pub fn game_screen<R: Runtime>(app: &AppHandle<R>, on: bool) {
    call(app, "gameScreen", Toggle { on });
}

pub fn keep_awake<R: Runtime>(app: &AppHandle<R>, on: bool) {
    call(app, "keepAwake", Toggle { on });
}

/// Свёрнутое приложение держит место, пока `text` не `None` (`ServerWait.kt`).
pub fn server_status<R: Runtime>(app: &AppHandle<R>, status: &Status) {
    let queued = matches!(status, Status::Queued { .. });
    let waiting = queued || *status == Status::Starting;
    let status = ServerStatus {
        text: tray_label(status).filter(|_| waiting),
        queued,
        playing: *status == Status::Playing,
    };
    call(app, "serverStatus", status);
}

/// «Сервер готов» — уведомлением, если приложение свёрнуто.
pub fn server_ready<R: Runtime>(app: &AppHandle<R>, title: String, body: String) {
    call(app, "serverReady", ServerReady { title, body });
}
