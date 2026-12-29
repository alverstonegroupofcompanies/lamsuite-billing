//! Windows 7 PCs that have missed root updates do not trust ISRG Root X1, the
//! root behind the store server's certificate, so the till cannot reach it.
//! The legacy build carries the root and adds it on startup when it is missing.

/// Public certificate, SHA-1 CABD2A79A1076A31F21D253635CB039D4329A5E8.
const ISRG_ROOT_X1: &[u8] = include_bytes!("isrg_root_x1.der");
const THUMBPRINT: &str = "CABD2A79A1076A31F21D253635CB039D4329A5E8";

/// Adds the root to the current user's trusted store, which needs no
/// administrator. Windows asks the user to confirm; a refusal is asked again on
/// the next launch.
#[cfg(target_os = "windows")]
pub fn ensure_isrg_root_x1() {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    fn certutil(args: &[&std::ffi::OsStr]) -> bool {
        Command::new("certutil")
            .args(args)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status()
            .map_or(false, |s| s.success())
    }

    // The machine store first, then this user's own.
    if certutil(&["-store".as_ref(), "Root".as_ref(), THUMBPRINT.as_ref()])
        || certutil(&["-user".as_ref(), "-store".as_ref(), "Root".as_ref(), THUMBPRINT.as_ref()])
    {
        return;
    }

    let file = std::env::temp_dir().join(format!("lamsuite-isrg-root-x1-{}.der", std::process::id()));
    if let Err(err) = std::fs::write(&file, ISRG_ROOT_X1) {
        eprintln!("Could not write the root certificate: {err}");
        return;
    }
    if !certutil(&["-user".as_ref(), "-addstore".as_ref(), "Root".as_ref(), file.as_os_str()]) {
        eprintln!("ISRG Root X1 was not added to the trusted root store.");
    }
    let _ = std::fs::remove_file(&file);
}

#[cfg(not(target_os = "windows"))]
pub fn ensure_isrg_root_x1() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_certificate_is_a_complete_der_sequence() {
        assert_eq!(ISRG_ROOT_X1[..2], [0x30, 0x82]);
        let body = u16::from_be_bytes([ISRG_ROOT_X1[2], ISRG_ROOT_X1[3]]) as usize;
        assert_eq!(ISRG_ROOT_X1.len(), body + 4);
        assert_eq!(THUMBPRINT.len(), 40);
    }
}
