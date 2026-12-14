use crate::text_file;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub children: Vec<Entry>,
}

#[derive(Serialize)]
pub struct Document {
    pub data: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Serialize)]
pub struct SearchHit {
    pub path: String,
    pub name: String,
    pub snippet: String,
    pub content: bool,
}

#[derive(Deserialize, Serialize)]
pub struct TrashItem {
    pub id: String,
    pub path: String,
    pub timestamp: u64,
}

#[derive(Serialize)]
pub struct HistoryItem {
    pub id: String,
    pub timestamp: u64,
}

#[derive(Serialize)]
pub struct Attachment {
    pub data: String,
    pub mime: &'static str,
}

fn io<T>(result: std::io::Result<T>) -> Result<T> {
    result.map_err(|error| error.to_string())
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn version(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(OsStr::to_str)
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn document_kind(extension: &str) -> Option<&'static str> {
    match extension {
        "md" | "markdown" => Some("note"),
        "xlsx" | "xls" | "xlsm" | "xlsb" | "ods" | "csv" | "tsv" => Some("sheet"),
        "sql" | "txt" | "json" | "yaml" | "yml" | "xml" | "properties" | "log" | "java" | "js"
        | "jsx" | "ts" | "tsx" | "py" | "sh" | "bash" | "zsh" => Some("text"),
        "pdf" => Some("pdf"),
        "doc" | "docx" | "ppt" | "pptx" => Some("office"),
        ext if image_mime(ext).is_some() => Some("image"),
        _ => None,
    }
}

fn is_text_file(extension: &str) -> bool {
    document_kind(extension) == Some("text") || matches!(extension, "csv" | "tsv")
}

fn editable_kind(ext: &str) -> bool {
    matches!(document_kind(ext), Some("note" | "text" | "sheet"))
}

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':', '\0'])
        && !name.chars().any(char::is_control)
}

fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

fn safe_path(root: &Path, relative: &Path, internal: bool) -> Result<PathBuf> {
    let mut path = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err("路径超出笔记库。".into());
        };
        let Some(name_text) = name.to_str() else {
            return Err("文件名无法读取。".into());
        };
        if !internal && !valid_name(name_text) {
            return Err("文件名无效。".into());
        }
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_symlink() => {
                return Err("不能通过符号链接访问文件。".into())
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(path)
}

fn note_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let path = safe_path(root, Path::new(relative), false)?;
    if !editable_kind(&extension(&path)) {
        return Err("此文件格式无法在 ZNote 中编辑。".into());
    }
    Ok(path)
}

pub fn atomic_write(path: &Path, bytes: &[u8], create: bool) -> Result<()> {
    let parent = path.parent().ok_or("无法确定保存位置。")?;
    let mut file = io(NamedTempFile::new_in(parent))?;
    io(file.write_all(bytes))?;
    if let Ok(metadata) = fs::metadata(path) {
        io(file.as_file().set_permissions(metadata.permissions()))?;
    }
    io(file.as_file().sync_all())?;
    let saved = if create {
        file.persist_noclobber(path)
    } else {
        file.persist(path)
    };
    saved.map_err(|error| error.error.to_string())?;
    Ok(())
}

fn entry_exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

fn ensure_unused(path: &Path) -> Result<()> {
    if entry_exists(path)? {
        Err("这个名称已存在。".into())
    } else {
        Ok(())
    }
}

pub fn tree(root: &Path) -> Result<Vec<Entry>> {
    read_tree(root, root)
}

fn read_tree(root: &Path, directory: &Path) -> Result<Vec<Entry>> {
    let mut children = Vec::new();
    for item in io(fs::read_dir(directory))? {
        let item = io(item)?;
        let Some(name) = item
            .file_name()
            .into_string()
            .ok()
            .filter(|name| valid_name(name))
        else {
            continue;
        };
        if name.starts_with("~$") {
            continue;
        }
        let path = item.path();
        let file_type = io(item.file_type())?;
        let (kind, nested) = if file_type.is_dir() {
            ("folder", read_tree(root, &path).unwrap_or_default())
        } else if file_type.is_file() {
            (
                document_kind(&extension(&path)).unwrap_or("file"),
                Vec::new(),
            )
        } else {
            continue;
        };
        children.push(Entry {
            path: relative_path(root, &path),
            name,
            kind,
            children: nested,
        });
    }
    children.sort_by(|left, right| {
        (right.kind == "folder")
            .cmp(&(left.kind == "folder"))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(children)
}

pub fn create(root: &Path, parent: &str, name: &str, kind: &str, data: &str) -> Result<String> {
    let name = name.trim();
    if !valid_name(name) {
        return Err("请输入有效的文件名。".into());
    }
    let parent = safe_path(root, Path::new(parent), false)?;
    let format = match kind {
        "note" => "md",
        "sheet" => "xlsx",
        "folder" => "",
        "draft" if editable_kind(&extension(Path::new(name))) => "",
        ext if document_kind(ext) == Some("text")
            || matches!(ext, "md" | "xlsx" | "csv" | "tsv") =>
        {
            ext
        }
        _ => return Err("不支持新建此文件格式。".into()),
    };
    let suffix = if format.is_empty() {
        String::new()
    } else {
        format!(".{format}")
    };
    if !suffix.is_empty()
        && document_kind(&extension(Path::new(name))).is_some()
        && !name.to_ascii_lowercase().ends_with(&suffix)
    {
        return Err("文件名后缀与选择的格式不一致。".into());
    }
    let filename = if name.to_ascii_lowercase().ends_with(&suffix) {
        name.to_owned()
    } else {
        format!("{name}{suffix}")
    };
    let path = parent.join(filename);
    ensure_unused(&path)?;
    if kind == "folder" {
        io(fs::create_dir(&path))?;
    } else {
        atomic_write(&path, &decode(data)?, true)?;
    }
    Ok(relative_path(root, &path))
}

pub fn create_untitled(
    root: &Path,
    parent: &str,
    format: Option<&str>,
    data: Option<&str>,
) -> Result<String> {
    let parent = safe_path(root, Path::new(parent), false)?;
    let format = format
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("txt")
        .to_ascii_lowercase();
    if document_kind(&format) != Some("text")
        && !matches!(format.as_str(), "md" | "xlsx" | "csv" | "tsv")
    {
        return Err("不支持新建此文件格式。".into());
    }
    let bytes = match data {
        Some(encoded) if !encoded.is_empty() => decode(encoded)?,
        _ => Vec::new(),
    };
    let base = if matches!(format.as_str(), "xlsx" | "csv" | "tsv") {
        "未命名表格"
    } else {
        "未命名笔记"
    };
    for number in 1..=10_000 {
        let filename = if number == 1 {
            format!("{base}.{format}")
        } else {
            format!("{base} {number}.{format}")
        };
        let path = parent.join(filename);
        if fs::symlink_metadata(&path).is_ok() {
            continue;
        }
        match atomic_write(&path, &bytes, true) {
            Ok(()) => return Ok(relative_path(root, &path)),
            Err(_) if fs::symlink_metadata(&path).is_ok() => continue,
            Err(error) => return Err(error),
        }
    }
    Err("未命名笔记过多，请为新笔记指定名称。".into())
}

pub fn read(root: &Path, relative: &str) -> Result<Document> {
    let path = system_path(root, relative)?;
    if !path.is_file() {
        return Err("请选择文件。".into());
    }
    let extension = extension(&path);
    match document_kind(&extension) {
        Some("image" | "pdf") => {
            if io(fs::metadata(&path))?.len() > 64 * 1024 * 1024 {
                return Err("文件超过 64 MB，请使用系统应用打开。".into());
            }
        }
        Some("text") if io(fs::metadata(&path))?.len() > 16 * 1024 * 1024 => {
            return Err("文本超过 16 MB，请使用系统应用打开。".into());
        }
        Some("text" | "note" | "sheet") => {}
        _ => {
            return Ok(Document {
                data: String::new(),
                version: String::new(),
                text: None,
            })
        }
    }
    let bytes = io(fs::read(&path))?;
    let text = is_text_file(&extension).then(|| text_file::decode(&bytes));
    Ok(Document {
        version: version(&bytes),
        data: if text.is_some() {
            String::new()
        } else {
            STANDARD.encode(bytes)
        },
        text,
    })
}

fn decode(data: &str) -> Result<Vec<u8>> {
    STANDARD
        .decode(data)
        .map_err(|_| "文件数据无法解码。".into())
}

pub fn save(root: &Path, relative: &str, data: &str, expected: &str) -> Result<String> {
    let path = note_path(root, relative)?;
    let extension = extension(&path);
    let old = io(fs::read(&path))?;
    let current_version = version(&old);
    if expected != current_version {
        return Err("磁盘上的文件已被其他程序修改。可另存当前草稿，或重新打开磁盘版本。".into());
    }
    let mut bytes = decode(data)?;
    if is_text_file(&extension) {
        let text = std::str::from_utf8(&bytes).map_err(|_| "文件内容无法解码。")?;
        if text == text_file::decode(&old) {
            return Ok(current_version);
        }
        bytes = text_file::encode(text, &old)?;
    }
    if bytes == old {
        return Ok(current_version);
    }
    if document_kind(&extension) == Some("note") && std::str::from_utf8(&bytes).is_err() {
        return Err("Markdown 文件须使用 UTF-8。".into());
    }
    snapshot(root, relative, &old, false)?;
    atomic_write(&path, &bytes, false)?;
    Ok(version(&bytes))
}

pub fn search(root: &Path, query: &str) -> Result<Vec<SearchHit>> {
    let query = query.trim().to_lowercase();
    let mut hits = Vec::new();
    if !query.is_empty() {
        collect_hits(root, tree(root)?, &query, &mut hits);
    }
    Ok(hits)
}

fn collect_hits(root: &Path, entries: Vec<Entry>, query: &str, hits: &mut Vec<SearchHit>) {
    for entry in entries {
        if entry.kind == "folder" {
            collect_hits(root, entry.children, query, hits);
            continue;
        }
        let matches_name = entry.name.to_lowercase().contains(query);
        let snippet = if matches!(entry.kind, "note" | "text") {
            note_path(root, &entry.path)
                .ok()
                .filter(|path| fs::metadata(path).is_ok_and(|meta| meta.len() <= 16 * 1024 * 1024))
                .and_then(|path| fs::read(path).ok())
                .and_then(|bytes| {
                    let text = if entry.kind == "text" {
                        text_file::decode(&bytes)
                    } else {
                        String::from_utf8(bytes).ok()?
                    };
                    text.lines().find_map(|line| {
                        let lower = line.to_lowercase();
                        let offset = lower.find(query)?;
                        let start = lower[..offset].chars().count().saturating_sub(32);
                        let prefix = if start > 0 { "…" } else { "" };
                        let snippet: String = line.chars().skip(start).take(150).collect();
                        Some(format!("{prefix}{}", snippet.trim()))
                    })
                })
        } else {
            None
        };
        if matches_name || snippet.is_some() {
            hits.push(SearchHit {
                name: entry.name,
                path: entry.path,
                content: snippet.is_some(),
                snippet: snippet.unwrap_or_default(),
            });
        }
    }
}

fn depth(relative: &str) -> usize {
    Path::new(relative).components().count().saturating_sub(1)
}

fn attachment_prefix(depth: usize) -> String {
    if depth == 0 {
        "./.znote/attachments/".to_owned()
    } else {
        format!("{}.znote/attachments/", "../".repeat(depth))
    }
}

fn relink_attachments(bytes: &[u8], from: usize, to: usize) -> Option<Vec<u8>> {
    if from == to {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    // Only the exact Markdown destinations generated for managed attachments are rewritten.
    let before = format!("]({}", attachment_prefix(from));
    let after = format!("]({}", attachment_prefix(to));
    let changed = text.replace(&before, &after);
    (changed != text).then(|| changed.into_bytes())
}

pub fn office_search_data(path: &Path) -> Result<Option<String>> {
    let ext = extension(path);
    if !matches!(ext.as_str(), "doc" | "docx" | "ppt" | "pptx")
        || !path.is_file()
        || io(fs::metadata(path))?.len() > 16 * 1024 * 1024
    {
        return Ok(None);
    }
    match ext.as_str() {
        "docx" | "pptx" => Ok(Some(STANDARD.encode(io(fs::read(path))?))),
        "doc" => {
            let result = io(std::process::Command::new("/usr/bin/textutil")
                .args(["-convert", "txt", "-noload", "-nostore", "-stdout", "--"])
                .arg(path)
                .output())?;
            Ok(result
                .status
                .success()
                .then(|| String::from_utf8_lossy(&result.stdout).into_owned()))
        }
        _ => {
            let result = io(std::process::Command::new("/usr/bin/mdls")
                .args(["-raw", "-nullMarker", "", "-name", "kMDItemTextContent"])
                .arg(path)
                .output())?;
            Ok(result
                .status
                .success()
                .then(|| String::from_utf8_lossy(&result.stdout).into_owned()))
        }
    }
}

pub fn rename(root: &Path, relative: &str, name: &str) -> Result<String> {
    let source = safe_path(root, Path::new(relative), false)?;
    let name = name.trim();
    if relative.is_empty() || !valid_name(name) {
        return Err("请输入有效的名称。".into());
    }
    let filename = if let Some(ext) = source
        .extension()
        .and_then(OsStr::to_str)
        .filter(|_| source.is_file())
    {
        let suffix = format!(".{ext}");
        if name
            .to_ascii_lowercase()
            .ends_with(&suffix.to_ascii_lowercase())
        {
            name.to_owned()
        } else {
            format!("{name}{suffix}")
        }
    } else {
        name.to_owned()
    };
    let target = source.with_file_name(filename);
    relocate(root, relative, source, target)
}

pub fn move_document(root: &Path, relative: &str, parent: &str) -> Result<String> {
    let source = system_path(root, relative)?;
    if !source.is_file() {
        return Err("请选择文件。".into());
    }
    let target = safe_path(root, Path::new(parent), false)?
        .join(source.file_name().ok_or("文件没有名称。")?);
    relocate(root, relative, source, target)
}

fn document_paths(root: &Path, path: &Path) -> Result<Vec<PathBuf>> {
    fn collect(root: &Path, entries: Vec<Entry>, paths: &mut Vec<PathBuf>) {
        for entry in entries {
            if entry.kind == "folder" {
                collect(root, entry.children, paths);
            } else if matches!(entry.kind, "note" | "text" | "sheet") {
                paths.push(root.join(entry.path));
            }
        }
    }

    if path.is_dir() {
        let mut documents = Vec::new();
        collect(root, read_tree(root, path)?, &mut documents);
        Ok(documents)
    } else if path.is_file() && editable_kind(&extension(path)) {
        Ok(vec![path.to_path_buf()])
    } else {
        Ok(Vec::new())
    }
}

fn relocate(root: &Path, relative: &str, source: PathBuf, target: PathBuf) -> Result<String> {
    let destination = relative_path(root, &target);
    if source == target {
        return Ok(destination);
    }
    ensure_unused(&target)?;
    let rewrite = if source.is_file()
        && document_kind(&extension(&source)) == Some("note")
        && depth(relative) != depth(&destination)
    {
        relink_attachments(
            &io(fs::read(&source))?,
            depth(relative),
            depth(&destination),
        )
    } else {
        None
    };
    let transfers = document_paths(root, &source)?
        .into_iter()
        .map(|document| {
            let suffix = document
                .strip_prefix(&source)
                .map_err(|error| error.to_string())?;
            let target = if suffix.as_os_str().is_empty() {
                target.clone()
            } else {
                target.join(suffix)
            };
            Ok((
                history_dir(root, &relative_path(root, &document))?,
                history_dir(root, &relative_path(root, &target))?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    transfer_history(root, transfers, || {
        if let Some(bytes) = rewrite {
            atomic_write(&target, &bytes, true)?;
            if let Err(error) = fs::remove_file(&source) {
                let _ = fs::remove_file(&target);
                return Err(error.to_string());
            }
            Ok(())
        } else {
            ensure_unused(&target)?;
            io(fs::rename(&source, &target))
        }
    })?;
    Ok(destination)
}

fn internal_dir(root: &Path, name: &str) -> Result<PathBuf> {
    safe_path(root, &Path::new(".znote").join(name), true)
}

fn trash_dir(root: &Path, id: &str) -> Result<PathBuf> {
    Uuid::parse_str(id).map_err(|_| "回收站记录无效。")?;
    safe_path(root, &Path::new(".znote/trash").join(id), true)
}

pub fn trash(root: &Path, relative: &str) -> Result<()> {
    let source = safe_path(root, Path::new(relative), false)?;
    if relative.is_empty() {
        return Err("不能移除笔记库。".into());
    }
    let id = Uuid::new_v4().to_string();
    let folder = trash_dir(root, &id)?;
    let payload = folder.join("payload");
    let history = folder.join("history");
    let transfers = document_paths(root, &source)?
        .into_iter()
        .map(|document| {
            let path = relative_path(root, &document);
            Ok((history_dir(root, &path)?, history.join(history_key(&path))))
        })
        .collect::<Result<Vec<_>>>()?;
    io(fs::create_dir_all(&folder))?;
    let item = TrashItem {
        id,
        path: relative.to_owned(),
        timestamp: timestamp(),
    };
    let json = serde_json::to_vec(&item).map_err(|error| error.to_string())?;
    atomic_write(&folder.join("item.json"), &json, true)?;
    transfer_history(root, transfers, || io(fs::rename(source, payload)))
}

pub fn list_trash(root: &Path) -> Result<Vec<TrashItem>> {
    let directory = internal_dir(root, "trash")?;
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for item in io(fs::read_dir(directory))?.flatten() {
        if !item.file_type().is_ok_and(|kind| kind.is_dir())
            || !item.path().join("payload").exists()
        {
            continue;
        }
        if let Ok(bytes) = fs::read(item.path().join("item.json")) {
            if let Ok(entry) = serde_json::from_slice::<TrashItem>(&bytes) {
                items.push(entry);
            }
        }
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.timestamp));
    Ok(items)
}

pub fn delete_trash(root: &Path, id: &str) -> Result<()> {
    let folder = trash_dir(root, id)?;
    let item: TrashItem = serde_json::from_slice(&io(fs::read(folder.join("item.json")))?)
        .map_err(|error| error.to_string())?;
    if item.id != id || !folder.join("payload").exists() {
        return Err("回收站记录无效。".into());
    }
    io(fs::remove_dir_all(folder))
}

pub fn clear_trash(root: &Path) -> Result<()> {
    for item in list_trash(root)? {
        delete_trash(root, &item.id)?;
    }
    Ok(())
}

pub fn system_path(root: &Path, relative: &str) -> Result<PathBuf> {
    if relative.is_empty() {
        return Err("文件路径无效。".into());
    }
    let path = safe_path(root, Path::new(relative), false)?;
    if !path.exists() {
        return Err("文件不存在。".into());
    }
    Ok(path)
}

pub fn restore_trash(root: &Path, id: &str) -> Result<String> {
    let folder = trash_dir(root, id)?;
    let item: TrashItem = serde_json::from_slice(&io(fs::read(folder.join("item.json")))?)
        .map_err(|error| error.to_string())?;
    let destination = safe_path(root, Path::new(&item.path), false)?;
    if item.path.is_empty() {
        return Err("回收站记录无效。".into());
    }
    ensure_unused(&destination)?;
    io(fs::create_dir_all(
        destination.parent().ok_or("原目录不可用。")?,
    ))?;
    let relative = Path::new(".znote/trash").join(id);
    let payload = safe_path(root, &relative.join("payload"), true)?;
    let history = safe_path(root, &relative.join("history"), true)?;
    let mut transfers = Vec::new();
    if entry_exists(&history)? {
        for record in io(fs::read_dir(&history))? {
            let record = io(record)?;
            let key = record.file_name();
            if io(record.file_type())?.is_dir()
                && key.to_str().is_some_and(|key| {
                    key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
                })
            {
                transfers.push((
                    record.path(),
                    safe_path(root, &Path::new(".znote/history").join(key), true)?,
                ));
            }
        }
    }
    transfer_history(root, transfers, || {
        ensure_unused(&destination)?;
        io(fs::rename(payload, &destination))
    })?;
    let _ = fs::remove_file(folder.join("item.json"));
    let _ = fs::remove_dir(history);
    let _ = fs::remove_dir(folder);
    Ok(item.path)
}

fn history_key(relative: &str) -> String {
    version(relative.as_bytes())
}

fn history_dir(root: &Path, relative: &str) -> Result<PathBuf> {
    safe_path(
        root,
        &Path::new(".znote/history").join(history_key(relative)),
        true,
    )
}

fn transfer_history<T>(
    root: &Path,
    transfers: Vec<(PathBuf, PathBuf)>,
    action: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let mut moved = Vec::new();
    let result = (|| {
        let mut move_directory = |from: PathBuf, to: PathBuf| -> Result<()> {
            io(fs::create_dir_all(
                to.parent().ok_or("历史版本目录不可用。")?,
            ))?;
            ensure_unused(&to)?;
            io(fs::rename(&from, &to))?;
            moved.push((from, to));
            Ok(())
        };
        for (from, to) in transfers {
            if from == to {
                continue;
            }
            if entry_exists(&to)? {
                // Earlier versions could leave an unrelated history at a vacant path.
                let unclaimed = internal_dir(root, "unclaimed-history")?
                    .join(Uuid::new_v4().to_string())
                    .join(to.file_name().ok_or("历史版本目录不可用。")?);
                move_directory(to.clone(), unclaimed)?;
            }
            if entry_exists(&from)? {
                move_directory(from, to)?;
            }
        }
        action()
    })();
    result.map_err(|mut error| {
        for (from, to) in moved.into_iter().rev() {
            if ensure_unused(&from)
                .and_then(|()| io(fs::rename(&to, &from)))
                .is_err()
            {
                error.push_str(&format!("；历史版本保留在 {}。", relative_path(root, &to)));
            }
        }
        error
    })
}

pub fn history(root: &Path, relative: &str) -> Result<Vec<HistoryItem>> {
    note_path(root, relative)?;
    let path = history_dir(root, relative)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in io(fs::read_dir(path))?.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let Some(id) = entry
            .file_name()
            .into_string()
            .ok()
            .filter(|id| valid_name(id))
        else {
            continue;
        };
        if let Some(time) = id
            .split('-')
            .next()
            .and_then(|value| value.parse::<u64>().ok())
        {
            items.push(HistoryItem {
                id,
                timestamp: time,
            });
        }
    }
    items.sort_by(|left, right| right.id.cmp(&left.id));
    Ok(items)
}

fn snapshot(root: &Path, relative: &str, bytes: &[u8], force: bool) -> Result<()> {
    let directory = history_dir(root, relative)?;
    let items = history(root, relative)?;
    let time = timestamp();
    if let Some(last) = items.first() {
        if !force && time.saturating_sub(last.timestamp) < 60_000 {
            return Ok(());
        }
        if io(fs::read(directory.join(&last.id)))? == bytes {
            return Ok(());
        }
    }
    io(fs::create_dir_all(&directory))?;
    let id = format!("{time:013}-{}-{}", depth(relative), Uuid::new_v4());
    atomic_write(&directory.join(id), bytes, true)?;
    let keep_original = matches!(
        extension(Path::new(relative)).as_str(),
        "xls" | "xlsb" | "xlsm" | "ods"
    );
    let removable = if keep_original {
        items.len().saturating_sub(1)
    } else {
        items.len()
    };
    for item in items[..removable]
        .iter()
        .skip(if keep_original { 6 } else { 7 })
    {
        let _ = fs::remove_file(directory.join(&item.id));
    }
    Ok(())
}

pub fn restore_history(root: &Path, relative: &str, id: &str, expected: &str) -> Result<()> {
    if !valid_name(id) || !history(root, relative)?.iter().any(|item| item.id == id) {
        return Err("历史版本不存在。".into());
    }
    let path = note_path(root, relative)?;
    let current = io(fs::read(&path))?;
    if version(&current) != expected {
        return Err("磁盘上的文件已经变化。请重新打开后再恢复。".into());
    }
    let bytes = io(fs::read(history_dir(root, relative)?.join(id)))?;
    let original_depth = id
        .split('-')
        .nth(1)
        .and_then(|value| value.parse().ok())
        .unwrap_or(depth(relative));
    let bytes = if document_kind(&extension(&path)) == Some("note") {
        relink_attachments(&bytes, original_depth, depth(relative)).unwrap_or(bytes)
    } else {
        bytes
    };
    snapshot(root, relative, &current, true)?;
    atomic_write(&path, &bytes, false)
}

pub fn store_attachment(root: &Path, document: &str, name: &str, data: &str) -> Result<String> {
    let path = note_path(root, document)?;
    if !path.is_file() {
        return Err("请先保存笔记。".into());
    }
    let extension = Path::new(name)
        .extension()
        .and_then(OsStr::to_str)
        .filter(|ext| ext.len() <= 10 && ext.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .unwrap_or("bin")
        .to_ascii_lowercase();
    let filename = format!("{}.{extension}", Uuid::new_v4());
    let directory = internal_dir(root, "attachments")?;
    io(fs::create_dir_all(&directory))?;
    atomic_write(&directory.join(&filename), &decode(data)?, true)?;
    Ok(format!("{}{filename}", attachment_prefix(depth(document))))
}

pub fn resolve_link(root: &Path, document: &str, link: &str) -> Result<PathBuf> {
    let document = note_path(root, document)?;
    let mut relative = document
        .parent()
        .ok_or("文件路径无效。")?
        .strip_prefix(root)
        .map_err(|_| "路径超出笔记库。")?
        .to_path_buf();
    for part in Path::new(link).components() {
        match part {
            Component::Normal(name) => relative.push(name),
            Component::CurDir => {}
            Component::ParentDir if relative.pop() => {}
            _ => return Err("路径超出笔记库。".into()),
        }
    }
    let managed_attachment =
        relative.starts_with(".znote/attachments") && relative.components().count() == 3;
    let path = safe_path(root, &relative, managed_attachment)?;
    if !path.is_file() {
        return Err("引用的文件不存在。".into());
    }
    Ok(path)
}

pub fn read_image(root: &Path, document: &str, link: &str) -> Result<Attachment> {
    let path = resolve_link(root, document, link)?;
    let mime = image_mime(&extension(&path)).ok_or("无法预览这张图片。")?;
    Ok(Attachment {
        data: STANDARD.encode(io(fs::read(path))?),
        mime,
    })
}

fn image_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

pub fn linked_document(root: &Path, path: &Path) -> Option<String> {
    let relative = relative_path(root, path);
    (!relative.starts_with(".znote/")).then_some(relative)
}
