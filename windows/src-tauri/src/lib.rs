mod vault;
mod nas_search;
mod four_way;
mod crypto_backup;
mod group_engine;
mod manager;
mod models;
mod muse_scripts;
mod updater;

use manager::AppManager;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State};

static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
async fn muse_dispatch(
  app: AppHandle,
  mgr: State<'_, Arc<AppManager>>,
  webview: tauri::Webview,
  method: String,
  args: Vec<Value>,
) -> Result<Value, String> {
  if webview.label() != "manager" {
    return Err("仅主管理视图可调用本地桥接".into());
  }
  if mgr.read_only && method != "getSnapshot" {
    return Err(manager::LOCKED.into());
  }
  if method == "nasSearch" {
    let request = args.into_iter().next().unwrap_or_default();
    return tokio::task::spawn_blocking(move || nas_search::search(request)).await
      .map_err(|e| e.to_string())?;
  }
  if method == "desktopNotice" {
    use tauri_plugin_notification::NotificationExt;
    let title = args.first().and_then(Value::as_str).unwrap_or("Muse Space");
    app.notification().builder().title(title.to_owned()).body("有新消息").show()
      .map_err(|e| e.to_string())?;
    return Ok(Value::Null);
  }
  if method.starts_with("fourWay") {
    let dir = app.path().app_local_data_dir().map_err(|_| "无法定位本地目录")?;
    return four_way::dispatch(dir, &method, args.first().unwrap_or(&Value::Null)).await;
  }
  mgr.dispatch(&app, &method, args).await
}

fn toggle_main_window(app: &AppHandle) {
  if let Some(win) = app.get_window("main") {
    if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
      let _ = win.hide();
    } else {
      let _ = win.unminimize();
      let _ = win.show();
      let _ = win.set_focus();
    }
  }
}

pub fn run() {
  manager::startup_log("entry");
  std::panic::set_hook(Box::new(|_| manager::startup_log("panic")));
  let app_version = env!("CARGO_PKG_VERSION").to_string();
  let mgr = Arc::new(AppManager::new(&app_version));

  tauri::Builder::default()
    .plugin(tauri_plugin_notification::init())
    .manage(Arc::clone(&mgr))
    .setup(move |app| {
      manager::startup_log("tauri.setup");
      let show_item = MenuItemBuilder::with_id("tray_toggle", "显示 / 隐藏 Muse Space").build(app)?;
      let upd_item = MenuItemBuilder::with_id("tray_update", "检查更新…").build(app)?;
      let quit_item = MenuItemBuilder::with_id("tray_quit", "退出 Muse Space").build(app)?;
      let tray_menu = MenuBuilder::new(app)
        .item(&show_item)
        .item(&upd_item)
        .separator()
        .item(&quit_item)
        .build()?;

      let mgr_tray = Arc::clone(&mgr);
      let mut tray_builder = TrayIconBuilder::new()
        .tooltip("Muse Space")
        .menu(&tray_menu)
        .on_menu_event(move |app_handle, ev| match ev.id().as_ref() {
          "tray_toggle" => toggle_main_window(app_handle),
          "tray_update" => {
            let m = Arc::clone(&mgr_tray);
            let a = app_handle.clone();
            tauri::async_runtime::spawn(async move {
              let _ = m.perform_update_check(&a, false).await;
            });
          }
          "tray_quit" => {
            QUIT_REQUESTED.store(true, Ordering::SeqCst);
            let m = Arc::clone(&mgr_tray);
            let a = app_handle.clone();
            tauri::async_runtime::spawn(async move {
              m.flush_active_space_storage(&a).await;
              a.exit(0);
            });
          }
          _ => {}
        })
        .on_tray_icon_event(|tray, event| {
          if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
          } = event
          {
            toggle_main_window(tray.app_handle());
          }
        });
      if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
      }
      let _ = tray_builder.build(app)?;

      // Dark from the first frame: Leo reported a white flash on launch.
      // Window and WebViews get the app's dark background (#0d0d0d) and the
      // window stays hidden until the manager view has had a chance to paint.
      // Work area is physical pixels, including neither taskbar nor reserved docks.
      // Leave room for non-client chrome when requesting a logical client size.
      let (width, height) = app.primary_monitor()?.map(|m| {
        let area = m.work_area().size;
        let scale = m.scale_factor();
        ((area.width as f64 / scale - 32.0).clamp(760.0, 1360.0),
         (area.height as f64 / scale - 64.0).clamp(400.0, 880.0))
      }).unwrap_or((1360.0, 880.0));
      let main_window = tauri::window::WindowBuilder::new(app, "main")
        .title("Muse Space")
        .inner_size(width, height)
        .center()
        .min_inner_size(760.0, 400.0)
        .background_color(tauri::window::Color(13, 13, 13, 255))
        .visible(false)
        .build()?;

      let manager_builder =
        tauri::webview::WebviewBuilder::new("manager", tauri::WebviewUrl::App("index.html".into()))
          .background_color(tauri::window::Color(13, 13, 13, 255))
          .disable_drag_drop_handler()
          .on_navigation(|url| {
            url.scheme() == "tauri"
              || url.domain() == Some("tauri.localhost")
              || (cfg!(dev) && url.host_str() == Some("localhost"))
          });

      let _manager_wv = main_window.add_child(
        manager_builder,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(width, height),
      )?;

      manager::startup_log("webview.ready");
      // Reveal only after the first frame can have painted (dark bg above
      // covers the gap either way, so no white flash).
      {
        let win = main_window.clone();
        std::thread::spawn(move || {
          std::thread::sleep(std::time::Duration::from_millis(400));
          let _ = win.show();
          let _ = win.set_focus();
        });
      }

      let app_for_ev = app.handle().clone();
      let mgr_for_ev = Arc::clone(&mgr);
      main_window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(_)
        | tauri::WindowEvent::Moved(_)
        | tauri::WindowEvent::ScaleFactorChanged { .. } => {
          let a = app_for_ev.clone();
          let m = Arc::clone(&mgr_for_ev);
          tauri::async_runtime::spawn(async move {
            m.recompute_bounds(&a).await;
          });
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
          if !QUIT_REQUESTED.load(Ordering::SeqCst) {
            let a = app_for_ev.clone();
            let m = Arc::clone(&mgr_for_ev);
            let minimize = tauri::async_runtime::block_on(async { m.minimize_to_tray_enabled().await });
            if minimize {
              api.prevent_close();
              if let Some(win) = a.get_window("main") {
                let _ = win.hide();
              }
            }
          }
        }
        _ => {}
      });

      let app_boot = app.handle().clone();
      let mgr_boot = Arc::clone(&mgr);
      tauri::async_runtime::spawn(async move {
        mgr_boot.run_startup_tasks(&app_boot).await;
      });

      Ok(())
    })
    .invoke_handler(tauri::generate_handler![muse_dispatch])
    .build(tauri::generate_context!())
    .expect("error while building Muse Space Windows app")
    .run(|_, _| {});
}
