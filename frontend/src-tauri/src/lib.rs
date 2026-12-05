mod proxy;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let proxy_port = proxy::start_proxy_server();

  let mut builder = tauri::Builder::default()
    .manage(proxy::ProxyPort(proxy_port))
    .invoke_handler(tauri::generate_handler![proxy::get_proxy_port])
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_http::init());

  #[cfg(desktop)]
  {
    builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
  }

  builder
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
