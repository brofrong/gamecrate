#[cfg(target_os = "macos")]
mod app_menu;
mod commands;
mod deep_link;
mod fullscreen;
#[cfg(mobile)]
mod mobile;
mod nav;
mod status;
#[cfg(desktop)]
mod tray;
#[cfg(desktop)]
mod update;

use deep_link::EarlyLink;
use nav::Nav;
#[cfg(desktop)]
use status::{close_action, hidden_notice, CloseAction};
use status::{AppState, Status};
#[cfg(desktop)]
use std::sync::atomic::Ordering;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder};
#[cfg(desktop)]
use tauri::{Window, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
#[cfg(desktop)]
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

/// Метка главного окна (на неё опираются single-instance, а дальше трей и deep link).
pub(crate) const MAIN: &str = "main";

/// Фон окна до загрузки страницы — тёмный фон бренда, без белой вспышки.
const BACKGROUND: Color = Color(5, 6, 15, 255);

/// Суффикс User-Agent: сайт и логи отличают приложение. Сам сайт узнаёт приложение по мосту
/// Tauri, а не по UA.
fn ua_suffix() -> String {
    format!("GameCrateDesktop/{}", env!("CARGO_PKG_VERSION"))
}

/// macOS: стандартный UA WKWebView (Apple его заморозила) + суффикс.
#[cfg(target_os = "macos")]
fn user_agent() -> Option<String> {
    Some(format!(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) {}",
        ua_suffix()
    ))
}

/// Windows и Linux: Tauri умеет только заменить UA целиком, а стандартный там зависит от
/// версии WebView2/WebKitGTK — дописать суффикс можно только нативным вызовом после создания
/// webview, это сделаем при проверке на этих ОС (задача 3). Пока UA стандартный.
#[cfg(not(target_os = "macos"))]
fn user_agent() -> Option<String> {
    let _ = ua_suffix;
    None
}

/// Чужая ссылка — в системный браузер (почта — в почтовый клиент).
fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        if let Err(err) = app.opener().open_url(url.as_str(), None::<&str>) {
            eprintln!("gamecrate: не открыть {url} в браузере: {err}");
        }
    }
}

/// Показать и сфокусировать главное окно (второй запуск, трей, клик по уведомлению, Dock).
pub(crate) fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN) {
        #[cfg(desktop)]
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Главное окно. Сначала открывается заглушка из бандла: она проверяет, что сайт отвечает, и
/// сразу уходит на `start` (`<сайт>/app` или страницу из ссылки запуска); без сети остаётся на
/// экране с кнопкой «Повторить».
fn build_main(app: &AppHandle, start: Url) -> tauri::Result<()> {
    let public = nav::public_url();

    let nav_app = app.clone();
    let nav_public = public.clone();
    let popup_app = app.clone();
    let load_public = public.clone();
    // `tauri dev` сам раздаёт заглушку (frontendDist) с http://127.0.0.1:1430 — в отладочной
    // сборке это тоже «страница из бандла», иначе окно отправило бы её в браузер.
    let dev_server = if cfg!(debug_assertions) {
        app.config().build.dev_url.clone()
    } else {
        None
    };

    let mut builder = WebviewWindowBuilder::new(
        app,
        MAIN,
        WebviewUrl::App(nav::offline_query(&start).into()),
    )
    .background_color(BACKGROUND)
    // Окно в трее не должно засыпать: heartbeat очереди (`QueueWatcher`) идёт со страницы.
    // Работает на macOS 14+ (WKWebView); на Windows/Linux Tauri этого не умеет — проверка там
    // в задаче 3, при троттлинге heartbeat переедет в Rust.
    .background_throttling(BackgroundThrottlingPolicy::Disabled)
    .on_navigation(move |url| {
        if dev_server
            .as_ref()
            .is_some_and(|dev| nav::is_internal(url, dev))
        {
            return true;
        }
        match nav::decide(url, &nav_public) {
            Nav::Allow => true,
            Nav::OpenInBrowser => {
                open_external(&nav_app, url);
                false
            }
            Nav::Block => false,
        }
    })
    // target="_blank" и window.open: второго окна нет. Даже свою страницу открываем в браузере —
    // иначе ссылка «Тарифы» из игры заменила бы экран сессии.
    .on_new_window(move |url, _features| {
        if nav::decide(&url, &public) != Nav::Block {
            open_external(&popup_app, &url);
        }
        NewWindowResponse::Deny
    });

    #[cfg(desktop)]
    {
        builder = builder
            .title("GameCrate")
            .inner_size(1280.0, 800.0)
            .min_inner_size(960.0, 600.0)
            .center();
    }

    if let Some(ua) = user_agent() {
        builder = builder.user_agent(&ua);
    }

    // Ушли с сайта (заглушка без сети) — статус сбросить: заглушка не умеет `set_status`, а
    // старый «в очереди»/«в игре» прятал бы окно в трей. Перезагрузку сайта не трогаем —
    // страница сама пришлёт статус заново.
    builder = builder.on_page_load(move |webview, payload| {
        #[cfg(debug_assertions)]
        {
            // только схема, хост и путь: токен входа бывает во фрагменте
            // (`/login/desktop/finish#token=…`) и в query (`index.html?retry=…` заглушки на
            // холодном старте по ссылке)
            eprintln!(
                "gamecrate: {:?} {}",
                payload.event(),
                nav::loggable(payload.url())
            );
        }
        if payload.event() == PageLoadEvent::Started {
            // страница сменилась — экрана сессии больше нет, игровой полный экран снять
            fullscreen::on_page_load(&webview);
        }
        if !nav::is_internal(payload.url(), &load_public) {
            reset_status(webview.app_handle());
        } else if let Some(target) = webview.state::<EarlyLink>().site_opened(&start) {
            navigate(webview.app_handle(), target);
        }
    });

    builder.build()?;
    Ok(())
}

/// Первая ссылка `gamecrate://`, которую приложение понимает, → страница сайта.
fn link_target(urls: &[Url]) -> Option<Url> {
    let public = nav::public_url();
    urls.iter().find_map(|url| deep_link::target(url, &public))
}

/// Ссылка `gamecrate://` пришла в запущенное приложение (macOS — событием ОС, Windows/Linux —
/// из второго запуска через single-instance): открыть страницу в главном окне и показать его.
/// Саму ссылку не логируем — в ней может быть токен входа.
fn open_link<R: Runtime>(app: &AppHandle<R>, urls: &[Url]) {
    let Some(target) = link_target(urls) else {
        return;
    };
    if let Some(target) = app.state::<EarlyLink>().open_or_keep(target) {
        navigate(app, target);
    }
    show_main(app);
}

fn navigate<R: Runtime>(app: &AppHandle<R>, target: Url) {
    if let Some(window) = app.get_webview_window(MAIN) {
        if let Err(err) = window.navigate(target) {
            eprintln!("gamecrate: не открыть ссылку в окне: {err}");
        }
    }
}

/// Статус сменился.
#[cfg(desktop)]
pub(crate) fn on_status<R: Runtime>(app: &AppHandle<R>, status: &Status) {
    tray::update(app, status);
    // игра кончилась — можно предложить скачанное обновление
    update::on_status(app, status);
}

#[cfg(mobile)]
pub(crate) fn on_status<R: Runtime>(app: &AppHandle<R>, status: &Status) {
    mobile::keep_awake(app, *status != Status::Idle);
    mobile::server_status(app, status);
}

/// Статус — в `Idle` (и трей, если он был другим).
fn reset_status<R: Runtime>(app: &AppHandle<R>) {
    let idle = Status::Idle;
    if app.state::<AppState>().replace_status(idle.clone()) != idle {
        on_status(app, &idle);
    }
}

/// Контекст сборки (конфиг, ассеты, ACL). Один `generate_context!` на крейт: на macOS он встраивает
/// Info.plist, второй вызов (в тестах) дал бы повторный символ.
pub(crate) fn context<R: tauri::Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

/// Крестик главного окна: в очереди и в игре — спрятать в трей (уведомить один раз за запуск),
/// иначе закрыть (последнее окно — приложение выходит).
#[cfg(desktop)]
fn on_close_requested<R: Runtime>(window: &Window<R>, api: &tauri::CloseRequestApi) {
    let state = window.state::<AppState>();
    let status = state.status();
    let shown = state.hidden_notice_shown.load(Ordering::Relaxed);
    if let CloseAction::HideToTray { notify } = close_action(&status, shown) {
        api.prevent_close();
        let _ = window.hide();
        if notify {
            state.hidden_notice_shown.store(true, Ordering::Relaxed);
            let shown = window
                .app_handle()
                .notification()
                .builder()
                .title(hidden_notice(&status))
                .show();
            if let Err(err) = shown {
                eprintln!("gamecrate: уведомление: {err}");
            }
        }
    }
}

/// То, что есть только на компьютере: трей, второй запуск, уведомления, обновления, крестик окна.
#[cfg(desktop)]
fn platform_plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    // macOS: своё меню приложения — Cmd+Q через подтверждение, в игре Cmd+Q/Cmd+W не работают
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(app_menu::build)
        .on_menu_event(|app, event| app_menu::on_event(app, &event));
    builder
        // первым: второй запуск не поднимает остальное, а будит уже открытое окно
        // ссылку из argv второго запуска плагин (фича `deep-link`) сам отдаёт в `on_open_url`
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        // адрес latest.json задаёт update.rs из GAMECRATE_URL, в конфиге — только ключ
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::UpdateState::default())
        .on_window_event(|window, event| {
            if window.label() != MAIN {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                on_close_requested(window, api);
            }
            fullscreen::on_window_event(window, event);
        })
}

#[cfg(mobile)]
fn platform_plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.plugin(mobile::init())
}

#[cfg(desktop)]
fn platform_setup(handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // клик по уведомлению («Сервер готов») — показать окно; до первого уведомления,
    // иначе клик по нему не придёт
    let on_click = handle.clone();
    handle
        .notification()
        .on_action(move |_| show_main(&on_click))?;
    tray::create(handle)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    platform_plugins(tauri::Builder::default())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .manage(EarlyLink::default())
        .invoke_handler(commands::handler())
        .setup(|app| {
            let handle = app.handle().clone();
            // права страниц сайта — до первого окна; адрес — тот, что зашит в сборку
            handle.add_capability(commands::site_capability(nav::public_base()))?;
            #[cfg(desktop)]
            platform_setup(&handle)?;
            // Ссылки в запущенное приложение; macOS присылает и ссылку запуска — уже событием.
            // До `launch_link`: ссылка, пришедшая между ними, иначе пропала бы.
            let on_link = handle.clone();
            handle
                .deep_link()
                .on_open_url(move |event| open_link(&on_link, &event.urls()));
            // запуск ссылкой (Windows/Linux: ссылка в argv, Android: в intent) — сразу на её страницу
            #[cfg(desktop)]
            let launched = handle
                .deep_link()
                .get_current()
                .ok()
                .flatten()
                .unwrap_or_default();
            #[cfg(mobile)]
            let launched: Vec<Url> = mobile::launch_link(&handle).into_iter().collect();
            let start =
                link_target(&launched).unwrap_or_else(|| nav::start_url(nav::public_base()));
            build_main(&handle, start)?;
            // в релизе схему регистрирует установщик; dev-сборке — самим (на macOS только из .app)
            #[cfg(all(debug_assertions, any(windows, target_os = "linux")))]
            if let Err(err) = handle.deep_link().register_all() {
                eprintln!("gamecrate: схема gamecrate:// не зарегистрирована: {err}");
            }
            #[cfg(desktop)]
            update::start(&handle);
            Ok(())
        })
        .build(context())
        .expect("GameCrate не запустился")
        .run(|app, event| {
            // macOS: клик по иконке в Dock, когда окно спрятано в трей
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
