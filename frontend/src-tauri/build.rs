use std::path::{Path, PathBuf};

/// Every compiled shim object: the C file, plus the 32-bit import table on x86.
fn find_objs(dir: &Path, found: &mut Vec<PathBuf>) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                find_objs(&path, found);
            } else if let Some(ext) = path.extension() {
                if (ext == "obj" || ext == "o")
                    && path
                        .file_name()
                        .map_or(false, |n| n.to_string_lossy().contains("win7_compat_shim"))
                {
                    found.push(path);
                }
            }
        }
    }
}

fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    if target_os == "windows" {
        cc::Build::new()
            .file("src/win7_compat_shim.c")
            .compile("win7_compat_shim");

        let is_x86 = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default() == "x86";
        if is_x86 && target_env == "msvc" {
            cc::Build::new()
                .file("src/win7_compat_shim_x86.asm")
                .compile("win7_compat_shim_x86");
        }

        if target_env == "msvc" {
            let out_dir = std::env::var("OUT_DIR").unwrap();
            let out_path = Path::new(&out_dir);

            let mut objs = Vec::new();
            find_objs(out_path, &mut objs);
            for obj in objs {
                println!("cargo:rustc-link-arg={}", obj.display());
            }

            println!("cargo:rustc-link-arg=/FORCE:MULTIPLE");
            println!("cargo:rustc-link-arg=/NODEFAULTLIB:synchronization.lib");
            println!("cargo:rustc-link-arg=/NODEFAULTLIB:bcryptprimitives.lib");
        }
    }

    tauri_build::build();
}
