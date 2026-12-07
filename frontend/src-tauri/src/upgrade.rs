use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn legacy_db_candidates(app_data_dir: &Path) -> Vec<PathBuf> {
    vec![
        app_data_dir.join("lamsuite.db"),
        app_data_dir.join("lamsuite.sqlite"),
    ]
}

fn read_pending_rows_via_sqlite_cli(db_path: &Path) -> Vec<Value> {
    let sql = "SELECT id, table_name, data FROM kv_store WHERE table_name IN ('sync_queue', 'offline_durable_queue') LIMIT 500;";
    let output = std::process::Command::new("sqlite3")
        .arg("-readonly")
        .arg("-json")
        .arg(db_path)
        .arg(sql)
        .output();

    match output {
        Ok(out) if out.status.success() => {
            serde_json::from_slice::<Vec<Value>>(&out.stdout).unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

pub fn wipe_legacy_dir(app_data_dir: &Path) -> Result<Vec<String>, String> {
    let mut removed = Vec::new();
    let targets = [
        "lamsuite.db",
        "lamsuite.db-wal",
        "lamsuite.db-shm",
        "lamsuite.sqlite",
        "lamsuite.sqlite-wal",
        "lamsuite.sqlite-shm",
        "backups",
        "sync_cache",
    ];

    for name in targets {
        let p = app_data_dir.join(name);
        if p.exists() {
            if p.is_dir() {
                fs::remove_dir_all(&p).map_err(|e| format!("Failed to remove {}: {}", p.display(), e))?;
            } else {
                fs::remove_file(&p).map_err(|e| format!("Failed to remove {}: {}", p.display(), e))?;
            }
            removed.push(name.to_string());
        }
    }

    Ok(removed)
}

#[tauri::command]
pub fn upgrade_probe_legacy_db(app_handle: AppHandle) -> Result<Value, String> {
    let dir = app_handle
        .path_resolver()
        .app_data_dir()
        .ok_or_else(|| "Unable to resolve app_data_dir".to_string())?;

    for candidate in legacy_db_candidates(&dir) {
        if candidate.exists() {
            let pending = read_pending_rows_via_sqlite_cli(&candidate);
            return Ok(json!({
                "has_legacy_db": true,
                "db_path": candidate.to_string_lossy().to_string(),
                "pending_items": pending,
            }));
        }
    }

    Ok(json!({
        "has_legacy_db": false,
        "db_path": Value::Null,
        "pending_items": [],
    }))
}

#[tauri::command]
pub fn upgrade_wipe_legacy_files(app_handle: AppHandle) -> Result<Value, String> {
    let dir = app_handle
        .path_resolver()
        .app_data_dir()
        .ok_or_else(|| "Unable to resolve app_data_dir".to_string())?;

    let removed = wipe_legacy_dir(&dir)?;
    Ok(json!({
        "wiped": true,
        "removed": removed,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wipe_removes_legacy_db_and_preserves_preferences() {
        let temp = std::env::temp_dir().join(format!("lamsuite_upg_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(temp.join("backups")).unwrap();
        fs::write(temp.join("lamsuite.db"), b"sqlite-bytes").unwrap();
        fs::write(temp.join("lamsuite.db-wal"), b"wal-bytes").unwrap();
        fs::write(temp.join("backups/snap.db"), b"bak").unwrap();
        fs::write(temp.join("preferences.json"), b"{\"theme\":\"dark\"}").unwrap();

        let removed = wipe_legacy_dir(&temp).unwrap();
        assert!(removed.contains(&"lamsuite.db".to_string()));
        assert!(!temp.join("lamsuite.db").exists());
        assert!(!temp.join("lamsuite.db-wal").exists());
        assert!(!temp.join("backups").exists());
        assert!(temp.join("preferences.json").exists());

        let _ = fs::remove_dir_all(&temp);
    }
}
