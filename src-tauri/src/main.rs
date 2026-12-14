#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod library;
mod text_file;

use library::{Attachment, Document, Entry, HistoryItem, Result, SearchHit, TrashItem};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind},
    Manager, State,
};
use tauri_plugin_dialog::DialogExt;

struct LibraryState {
    preference: PathBuf,
    root: Mutex<Option<PathBuf>>,
}

impl LibraryState {
    fn new(preference: PathBuf) -> Self {
        let root = fs::read_to_string(&preference)
            .ok()
            .and_then(|stored| fs::canonicalize(stored).ok())
            .filter(|path| path.is_dir());
        Self {
            preference,
            root: Mutex::new(root),
        }
    }

    fn recent(&self) -> Vec<String> {
        fs::read(self.preference.with_file_name("library-recent.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn select(&self, folder: PathBuf) -> Result<String> {
        let folder = fs::canonicalize(folder).map_err(|error| error.to_string())?;
        if !folder.is_dir() {
            return Err("请选择一个本地文件夹。".into());
        }
        fs::read_dir(&folder).map_err(|error| error.to_string())?;
        let path = folder.to_str().ok_or("文件夹名称无法读取。")?.to_owned();
        let mut root = self.root.lock().map_err(|error| error.to_string())?;
        if let Some(parent) = self.preference.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut recent = self.recent();
        recent.retain(|item| item != &path);
        if let Some(previous) = root.as_deref().and_then(std::path::Path::to_str) {
            if previous != path && !recent.iter().any(|item| item == previous) {
                recent.insert(0, previous.to_owned());
            }
        }
        recent.insert(0, path.clone());
        recent.truncate(20);
        let bytes = serde_json::to_vec(&recent).map_err(|error| error.to_string())?;
        library::atomic_write(
            &self.preference.with_file_name("library-recent.json"),
            &bytes,
            false,
        )?;
        library::atomic_write(&self.preference, path.as_bytes(), false)?;
        *root = Some(folder);
        Ok(path)
    }

    fn switch(&self, path: String) -> Result<String> {
        if !self.recent().contains(&path) {
            return Err("请通过文件夹选择器添加此笔记库。".into());
        }
        self.select(PathBuf::from(path))
    }

    fn remove_recent(&self, path: &str) -> Result<Vec<String>> {
        let current = self
            .root
            .lock()
            .map_err(|error| error.to_string())?
            .as_deref()
            .and_then(std::path::Path::to_str)
            .map(str::to_owned);
        if current.as_deref() == Some(path) {
            return Ok(self.recent());
        }
        let mut recent = self.recent();
        recent.retain(|item| item != path);
        if let Some(parent) = self.preference.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let bytes = serde_json::to_vec(&recent).map_err(|error| error.to_string())?;
        library::atomic_write(
            &self.preference.with_file_name("library-recent.json"),
            &bytes,
            false,
        )?;
        Ok(recent)
    }

    fn with_root<T>(&self, action: impl FnOnce(&std::path::Path) -> Result<T>) -> Result<T> {
        let root = self.root.lock().map_err(|error| error.to_string())?;
        let root = root
            .as_deref()
            .filter(|root| root.is_dir())
            .ok_or("请重新选择笔记库文件夹。")?;
        action(root)
    }
}

#[tauri::command]
fn current_library(state: State<LibraryState>) -> Result<Option<String>> {
    let root = state.root.lock().map_err(|error| error.to_string())?;
    Ok(root
        .as_ref()
        .filter(|root| root.is_dir())
        .map(|root| root.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn select_library(
    app: tauri::AppHandle,
    state: State<'_, LibraryState>,
) -> Result<Option<String>> {
    let folder = app
        .dialog()
        .file()
        .set_title("选择 ZNote 笔记库")
        .blocking_pick_folder();
    let Some(folder) = folder else {
        return Ok(None);
    };
    let folder = folder.into_path().map_err(|error| error.to_string())?;
    state.select(folder).map(Some)
}

#[tauri::command]
fn recent_libraries(state: State<LibraryState>) -> Vec<String> {
    state.recent()
}

#[tauri::command]
fn switch_library(state: State<LibraryState>, path: String) -> Result<String> {
    state.switch(path)
}

#[tauri::command]
fn remove_recent_library(state: State<LibraryState>, path: String) -> Result<Vec<String>> {
    state.remove_recent(&path)
}

#[tauri::command]
fn reveal_library(state: State<LibraryState>) -> Result<()> {
    state.with_root(|root| {
        let status = std::process::Command::new("/usr/bin/open")
            .arg(root)
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("无法打开工作区目录。".into())
        }
    })
}

#[tauri::command]
fn list_entries(state: State<LibraryState>) -> Result<Vec<Entry>> {
    state.with_root(library::tree)
}

#[tauri::command]
fn create_entry(
    state: State<LibraryState>,
    parent: String,
    name: String,
    kind: String,
    data: String,
) -> Result<String> {
    state.with_root(|root| library::create(root, &parent, &name, &kind, &data))
}

#[tauri::command]
fn create_untitled(
    state: State<LibraryState>,
    parent: String,
    format: Option<String>,
    data: Option<String>,
) -> Result<String> {
    state.with_root(|root| {
        library::create_untitled(root, &parent, format.as_deref(), data.as_deref())
    })
}

#[tauri::command]
fn read_document(state: State<LibraryState>, path: String) -> Result<Document> {
    state.with_root(|root| library::read(root, &path))
}

#[tauri::command]
fn save_document(
    state: State<LibraryState>,
    path: String,
    data: String,
    expected: String,
) -> Result<String> {
    state.with_root(|root| library::save(root, &path, &data, &expected))
}

#[tauri::command]
async fn search_library(state: State<'_, LibraryState>, query: String) -> Result<Vec<SearchHit>> {
    let root = state.with_root(|root| Ok(root.to_path_buf()))?;
    tauri::async_runtime::spawn_blocking(move || library::search(&root, &query))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_office_search(
    state: State<'_, LibraryState>,
    path: String,
) -> Result<Option<String>> {
    let target = state.with_root(|root| library::system_path(root, &path))?;
    tauri::async_runtime::spawn_blocking(move || library::office_search_data(&target))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn rename_entry(state: State<LibraryState>, path: String, name: String) -> Result<String> {
    state.with_root(|root| library::rename(root, &path, &name))
}

#[tauri::command]
fn move_entry(state: State<LibraryState>, path: String, parent: String) -> Result<String> {
    state.with_root(|root| library::move_document(root, &path, &parent))
}

#[tauri::command]
fn trash_entry(state: State<LibraryState>, path: String) -> Result<()> {
    state.with_root(|root| library::trash(root, &path))
}

#[tauri::command]
fn list_trash(state: State<LibraryState>) -> Result<Vec<TrashItem>> {
    state.with_root(library::list_trash)
}

#[tauri::command]
fn restore_trash(state: State<LibraryState>, id: String) -> Result<String> {
    state.with_root(|root| library::restore_trash(root, &id))
}

#[tauri::command]
fn delete_trash(state: State<LibraryState>, id: String) -> Result<()> {
    state.with_root(|root| library::delete_trash(root, &id))
}

#[tauri::command]
fn clear_trash(state: State<LibraryState>) -> Result<()> {
    state.with_root(library::clear_trash)
}

#[tauri::command]
fn open_system_entry(state: State<LibraryState>, path: String, reveal: bool) -> Result<()> {
    state.with_root(|root| {
        let target = library::system_path(root, &path)?;
        let mut command = std::process::Command::new("/usr/bin/open");
        if reveal {
            command.arg("-R");
        }
        let status = command
            .arg(target)
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("无法打开文件。".into())
        }
    })
}

#[tauri::command]
fn quick_look_entry(state: State<LibraryState>, path: String) -> Result<()> {
    let target = state.with_root(|root| library::system_path(root, &path))?;
    let mut preview = std::process::Command::new("/usr/bin/qlmanage")
        .arg("-p")
        .arg(target)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| error.to_string())?;
    std::thread::spawn(move || {
        let _ = preview.wait();
    });
    Ok(())
}

#[tauri::command]
fn list_history(state: State<LibraryState>, path: String) -> Result<Vec<HistoryItem>> {
    state.with_root(|root| library::history(root, &path))
}

#[tauri::command]
fn restore_history(
    state: State<LibraryState>,
    path: String,
    id: String,
    expected: String,
) -> Result<()> {
    state.with_root(|root| library::restore_history(root, &path, &id, &expected))
}

#[tauri::command]
fn store_attachment(
    state: State<LibraryState>,
    path: String,
    name: String,
    data: String,
) -> Result<String> {
    state.with_root(|root| library::store_attachment(root, &path, &name, &data))
}

#[tauri::command]
fn read_image(state: State<LibraryState>, path: String, link: String) -> Result<Attachment> {
    state.with_root(|root| library::read_image(root, &path, &link))
}

#[tauri::command]
fn open_document_link(
    state: State<LibraryState>,
    path: String,
    link: String,
) -> Result<Option<String>> {
    state.with_root(|root| {
        let target = library::resolve_link(root, &path, &link)?;
        if let Some(document) = library::linked_document(root, &target) {
            return Ok(Some(document));
        }
        let status = std::process::Command::new("/usr/bin/open")
            .arg(target)
            .status()
            .map_err(|error| error.to_string())?;
        if !status.success() {
            return Err("无法打开附件。".into());
        }
        Ok(None)
    })
}

#[tauri::command]
fn open_external_link(url: String) -> Result<()> {
    if !["https://", "http://", "mailto:"]
        .iter()
        .any(|scheme| url.starts_with(scheme))
    {
        return Err("不支持此类外部链接。".into());
    }
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("无法打开链接。".into())
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .menu(|app| {
            let menu = Menu::default(app)?;
            if let Some(MenuItemKind::Submenu(application)) = menu.items()?.first() {
                let count = application.items()?.len();
                if count > 0 {
                    application.remove_at(count - 1)?;
                }
                let quit =
                    MenuItem::with_id(app, "znote-quit", "退出 ZNote", true, Some("CmdOrCtrl+Q"))?;
                application.append(&quit)?;
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id() == "znote-quit" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                } else {
                    app.exit(0);
                }
            }
        })
        .setup(|app| {
            let config = app.path().app_config_dir()?;
            #[cfg(debug_assertions)]
            let config = std::env::var_os("ZNOTE_DEV_CONFIG_DIR")
                .map(PathBuf::from)
                .unwrap_or(config);
            app.manage(LibraryState::new(config.join("library-path")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            current_library,
            select_library,
            recent_libraries,
            switch_library,
            remove_recent_library,
            reveal_library,
            list_entries,
            create_entry,
            create_untitled,
            read_document,
            save_document,
            search_library,
            read_office_search,
            rename_entry,
            move_entry,
            trash_entry,
            list_trash,
            restore_trash,
            delete_trash,
            clear_trash,
            open_system_entry,
            quick_look_entry,
            list_history,
            restore_history,
            store_attachment,
            read_image,
            open_document_link,
            open_external_link,
        ])
        .run(tauri::generate_context!())
        .expect("could not run ZNote");
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn switches_between_recent_libraries_and_reopens_the_active_one() {
        let fixture = tempfile::tempdir().unwrap();
        let first = fixture.path().join("工作库");
        let second = fixture.path().join("存档库");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        fs::write(first.join("同名.md"), "工作库正文").unwrap();
        fs::write(second.join("同名.md"), "存档库正文").unwrap();
        let preference = fixture.path().join("config/library-path");
        let state = LibraryState::new(preference.clone());
        let first = state.select(first).unwrap();
        let second = state.select(second).unwrap();
        assert_eq!(state.recent(), [second, first.clone()]);
        assert!(state
            .switch(fixture.path().to_string_lossy().into_owned())
            .is_err());
        state.switch(first.clone()).unwrap();
        let reopened = LibraryState::new(preference);
        assert_eq!(reopened.recent()[0], first);
        assert_eq!(
            reopened
                .with_root(|root| library::search(root, "工作库正文"))
                .unwrap()
                .len(),
            1
        );
        assert!(reopened
            .with_root(|root| library::search(root, "存档库正文"))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn searches_past_the_old_result_limit_and_keeps_the_keyword_in_the_excerpt() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let text = format!("{} 关键词 结果", "前文".repeat(100));
        for number in 0..85 {
            fs::write(root.join(format!("file-{number}.txt")), &text).unwrap();
        }
        fs::write(root.join("关键词.zip"), "archive").unwrap();
        let hits = library::search(root, "关键词").unwrap();
        assert_eq!(hits.len(), 86);
        assert_eq!(
            hits.iter()
                .filter(|hit| hit.content && hit.snippet.contains("关键词"))
                .count(),
            85
        );
        assert!(hits
            .iter()
            .any(|hit| hit.name == "关键词.zip" && !hit.content));
    }

    #[test]
    fn creates_selectable_formats_with_matching_extensions() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        for format in [
            "md",
            "txt",
            "sql",
            "xlsx",
            "csv",
            "tsv",
            "yaml",
            "properties",
            "java",
        ] {
            let path = library::create(root, "", "示例", format, "").unwrap();
            assert_eq!(path, format!("示例.{format}"));
            assert!(root.join(path).exists());
        }
        assert!(library::create(root, "", "错误.txt", "md", "").is_err());
        assert!(!root.join("错误.txt.md").exists());
        for ext in ["xls", "xlsm", "xlsb", "ods"] {
            assert!(library::create(root, "", "旧表", ext, "").is_err());
        }
    }

    #[test]
    fn trash_deletion_is_scoped_and_clear_preserves_live_files() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        fs::write(root.join("one.md"), "one").unwrap();
        fs::write(root.join("two.txt"), "two").unwrap();
        fs::write(root.join("live.md"), "live").unwrap();
        library::trash(root, "one.md").unwrap();
        library::trash(root, "two.txt").unwrap();
        let items = library::list_trash(root).unwrap();
        let first = items.iter().find(|item| item.path == "one.md").unwrap();
        assert!(library::delete_trash(root, "../live.md").is_err());
        library::delete_trash(root, &first.id).unwrap();
        assert_eq!(library::list_trash(root).unwrap().len(), 1);
        library::clear_trash(root).unwrap();
        assert!(library::list_trash(root).unwrap().is_empty());
        assert_eq!(fs::read_to_string(root.join("live.md")).unwrap(), "live");
        assert!(library::system_path(root, "../live.md").is_err());
        assert_eq!(
            library::system_path(root, "live.md").unwrap(),
            root.join("live.md")
        );
    }

    #[test]
    fn library_lists_documents_by_format_in_nested_folders() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        fs::create_dir(root.join("资料")).unwrap();
        let documents = [
            ("资料/笔记.MARKDOWN", "note"),
            ("资料/报表.xlsx", "sheet"),
            ("资料/明细.CSV", "sheet"),
            ("资料/清单.tsv", "sheet"),
            ("资料/旧表.xls", "sheet"),
            ("资料/宏表.xlsm", "sheet"),
            ("资料/二进制表.xlsb", "sheet"),
            ("资料/工作表.ods", "sheet"),
            ("资料/查询.SQL", "text"),
            ("题目.txt", "text"),
            ("资料/配置.yml", "text"),
            ("资料/示例.java", "text"),
            ("资料/图片.png", "image"),
            ("资料/规范.pdf", "pdf"),
            ("资料/需求.docx", "office"),
            ("资料/汇报.ppt", "office"),
            ("资料/交付.zip", "file"),
            ("资料/LICENSE", "file"),
        ];
        for (path, _) in documents {
            fs::write(root.join(path), "包含检索词").unwrap();
        }
        fs::write(root.join("资料/~$报表.xlsx"), "lock").unwrap();

        let tree = library::tree(root).unwrap();
        let entries: Vec<_> = tree
            .iter()
            .filter(|entry| entry.kind != "folder")
            .chain(tree[0].children.iter())
            .map(|entry| (entry.path.as_str(), entry.kind))
            .collect();
        for entry in documents {
            assert!(entries.contains(&entry), "目录缺少 {entry:?}");
        }
        assert_eq!(entries.len(), documents.len());

        let hits = library::search(root, "检索词").unwrap();
        assert!(hits.iter().any(|hit| hit.path == "资料/查询.SQL"));
        assert!(hits.iter().any(|hit| hit.path == "题目.txt"));
        assert!(hits.iter().any(|hit| hit.path == "资料/配置.yml"));
        assert!(!hits.iter().any(|hit| hit.path == "资料/需求.docx"));
        assert_eq!(library::read(root, "资料/需求.docx").unwrap().data, "");
        assert!(library::save(root, "资料/需求.docx", "", "").is_err());
        assert_eq!(
            library::rename(root, "资料/LICENSE", "NOTICE").unwrap(),
            "资料/NOTICE"
        );
    }

    #[test]
    fn text_and_delimited_files_save_and_recover_the_original_version() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let sql = "SELECT '中文查询';\r\n";
        let utf16: Vec<_> = [0xff, 0xfe]
            .into_iter()
            .chain(sql.encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        fs::write(root.join("查询.sql"), &utf16).unwrap();
        let document = library::read(root, "查询.sql").unwrap();
        assert_eq!(document.text.as_deref(), Some(sql));
        assert_eq!(
            library::search(root, "中文查询").unwrap()[0].path,
            "查询.sql"
        );
        let edited = STANDARD.encode("SELECT '已更新';\r\n");
        let version = library::save(root, "查询.sql", &edited, &document.version).unwrap();
        assert!(fs::read(root.join("查询.sql"))
            .unwrap()
            .starts_with(&[0xff, 0xfe]));
        assert_eq!(
            library::read(root, "查询.sql").unwrap().text.as_deref(),
            Some("SELECT '已更新';\r\n")
        );
        assert!(library::save(root, "查询.sql", &edited, &document.version).is_err());
        let history = library::history(root, "查询.sql").unwrap();
        library::restore_history(root, "查询.sql", &history[0].id, &version).unwrap();
        assert_eq!(fs::read(root.join("查询.sql")).unwrap(), utf16);

        for (path, content) in [
            (
                "数据.CSV",
                "\u{feff}编号,说明\r\n001,\"含,逗号\n含制表\t符\"\r\n",
            ),
            ("数据.tsv", "编号\t说明\r\n001\t\"含,逗号\n含制表\t符\"\r\n"),
        ] {
            fs::write(root.join(path), content).unwrap();
            let document = library::read(root, path).unwrap();
            assert_eq!(
                document.text.as_deref(),
                Some(content.trim_start_matches('\u{feff}'))
            );
            let edited = content.replace("001", "002");
            let version = library::save(
                root,
                path,
                &STANDARD.encode(edited.trim_start_matches('\u{feff}')),
                &document.version,
            )
            .unwrap();
            assert_eq!(fs::read_to_string(root.join(path)).unwrap(), edited);
            let history = library::history(root, path).unwrap();
            library::restore_history(root, path, &history[0].id, &version).unwrap();
            assert_eq!(fs::read_to_string(root.join(path)).unwrap(), content);
        }
    }

    #[test]
    fn selected_library_reopens_and_supports_search_and_restore() {
        let workspace = tempfile::tempdir().unwrap();
        let folder = workspace.path().join("library");
        fs::create_dir(&folder).unwrap();
        let configuration = workspace.path().join("config/library-path");
        {
            let state = LibraryState::new(configuration.clone());
            state.select(folder.clone()).unwrap();
            state
                .with_root(|root| {
                    library::create(root, "", "排查记录", "folder", "")?;
                    let path = library::create(
                        root,
                        "排查记录",
                        "登录",
                        "note",
                        &STANDARD.encode("# 初稿"),
                    )?;
                    let old = library::read(root, &path)?;
                    let version =
                        library::save(root, &path, &STANDARD.encode("# 短信模板"), &old.version)?;
                    assert_eq!(library::search(root, "短信").unwrap()[0].path, path);
                    let history = library::history(root, &path)?;
                    library::restore_history(root, &path, &history[0].id, &version)?;
                    assert_eq!(library::read(root, &path)?.version, old.version);
                    library::trash(root, &path)?;
                    assert!(library::read(root, &path).is_err());
                    let items = library::list_trash(root)?;
                    assert_eq!(library::restore_trash(root, &items[0].id)?, path);
                    Ok(())
                })
                .unwrap();
        }
        let state = LibraryState::new(configuration);
        state
            .with_root(|root| {
                assert_eq!(root, fs::canonicalize(&folder).unwrap());
                assert_eq!(library::tree(root)?[0].children[0].name, "登录.md");
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn quick_notes_use_the_selected_folder_without_overwriting() {
        let folder = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(folder.path()).unwrap();
        library::create(&root, "", "project", "folder", "").unwrap();
        let existing = root.join("project/未命名笔记.txt");
        fs::write(&existing, b"existing").unwrap();
        assert_eq!(
            library::create_untitled(&root, "project", None, None).unwrap(),
            "project/未命名笔记 2.txt"
        );
        assert_eq!(
            library::create_untitled(&root, "project", Some("txt"), None).unwrap(),
            "project/未命名笔记 3.txt"
        );
        assert_eq!(
            library::create_untitled(&root, "project", Some("md"), None).unwrap(),
            "project/未命名笔记.md"
        );
        assert_eq!(fs::read(existing).unwrap(), b"existing");
        assert!(library::create_untitled(&root, "..", None, None).is_err());
        assert!(library::create_untitled(&root, "project", Some("exe"), None).is_err());
    }

    #[test]
    fn history_belongs_to_the_trashed_document_when_a_name_is_reused() {
        let folder = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(folder.path()).unwrap();
        let path = library::create(
            &root,
            "",
            "report",
            "note",
            &STANDARD.encode("original draft"),
        )
        .unwrap();
        let old = library::read(&root, &path).unwrap();
        library::save(
            &root,
            &path,
            &STANDARD.encode("original final"),
            &old.version,
        )
        .unwrap();
        let original = library::history(&root, &path).unwrap().pop().unwrap();
        library::trash(&root, &path).unwrap();
        let trash_id = library::list_trash(&root).unwrap().pop().unwrap().id;

        library::create(
            &root,
            "",
            "report",
            "note",
            &STANDARD.encode("replacement draft"),
        )
        .unwrap();
        assert!(library::history(&root, &path).unwrap().is_empty());
        let replacement = library::read(&root, &path).unwrap();
        library::save(
            &root,
            &path,
            &STANDARD.encode("replacement final"),
            &replacement.version,
        )
        .unwrap();
        assert!(library::restore_trash(&root, &trash_id).is_err());
        assert_eq!(fs::read(root.join(&path)).unwrap(), b"replacement final");
        library::trash(&root, &path).unwrap();

        library::restore_trash(&root, &trash_id).unwrap();
        assert_eq!(fs::read(root.join(&path)).unwrap(), b"original final");
        let restored = library::read(&root, &path).unwrap();
        library::restore_history(&root, &path, &original.id, &restored.version).unwrap();
        assert_eq!(fs::read(root.join(&path)).unwrap(), b"original draft");
    }

    #[test]
    fn folder_rename_keeps_descendant_history() {
        let folder = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(folder.path()).unwrap();
        let parent = library::create(&root, "", "journal", "folder", "").unwrap();
        let subfolder = library::create(&root, &parent, "2026", "folder", "").unwrap();
        let path = library::create(
            &root,
            &subfolder,
            "entry",
            "note",
            &STANDARD.encode("draft"),
        )
        .unwrap();
        let old = library::read(&root, &path).unwrap();
        let final_version =
            library::save(&root, &path, &STANDARD.encode("final"), &old.version).unwrap();
        let snapshot = library::history(&root, &path).unwrap().pop().unwrap();
        assert_eq!(
            library::rename(&root, &parent, "archive").unwrap(),
            "archive"
        );
        let relocated = "archive/2026/entry.md";
        let history = library::history(&root, relocated).unwrap();
        assert!(history.iter().any(|version| version.id == snapshot.id));
        library::restore_history(&root, relocated, &snapshot.id, &final_version).unwrap();
        assert_eq!(fs::read(root.join(relocated)).unwrap(), b"draft");
    }

    #[test]
    fn attachments_follow_moved_notes_and_external_edits_are_preserved() {
        let folder = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(folder.path()).unwrap();
        library::create(&root, "", "archive", "folder", "").unwrap();
        let path = library::create(&root, "", "notes", "note", "").unwrap();
        let link =
            library::store_attachment(&root, &path, "capture.png", &STANDARD.encode(b"image"))
                .unwrap();
        let old = library::read(&root, &path).unwrap();
        let version = library::save(
            &root,
            &path,
            &STANDARD.encode(format!("![capture]({link})")),
            &old.version,
        )
        .unwrap();
        let moved = library::move_document(&root, &path, "archive").unwrap();
        let note = fs::read_to_string(root.join(&moved)).unwrap();
        let updated_link = note.split_once('(').unwrap().1.strip_suffix(')').unwrap();
        assert!(updated_link.starts_with("../.znote/"));
        assert_eq!(
            library::read_image(&root, &moved, updated_link)
                .unwrap()
                .data,
            STANDARD.encode(b"image")
        );
        assert!(library::save(&root, &moved, "", &version).is_err());
        assert_eq!(fs::read_to_string(root.join(&moved)).unwrap(), note);
        assert!(library::read(&root, "../outside.md").is_err());
        std::os::unix::fs::symlink(&root, root.join("external")).unwrap();
        assert!(library::read(&root, "external/archive/notes.md").is_err());
    }
}
