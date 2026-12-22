//! A credential vault that keeps one sealed file per item.
//!
//! The platform supplies the sealing (`SecretProtector`): Windows uses DPAPI, which ties the file to the signed-in user. This module owns what is the same everywhere: item names that cannot escape the vault folder, atomic writes, owner-only permissions, and listing.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub trait SecretProtector: Send + Sync {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String>;
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String>;
}

pub struct FileVault {
    root: PathBuf,
    protector: Box<dyn SecretProtector>,
}

const EXTENSION: &str = ".secret";

/// Percent-encodes every byte outside `[A-Za-z0-9_-]`, including `.` and the path separators, so a name is one safe file name.
pub fn encode_component(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-' {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn decode_component(encoded: &str) -> Option<String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

impl FileVault {
    pub fn new(root: PathBuf, protector: Box<dyn SecretProtector>) -> Self {
        Self { root, protector }
    }

    fn namespace_dir(&self, namespace: &str) -> Result<PathBuf, String> {
        if namespace.is_empty() {
            return Err("the vault namespace is empty".to_string());
        }
        Ok(self.root.join(encode_component(namespace)))
    }

    fn item_path(&self, namespace: &str, key: &str) -> Result<PathBuf, String> {
        if key.is_empty() {
            return Err("the vault key is empty".to_string());
        }
        Ok(self.namespace_dir(namespace)?.join(format!("{}{EXTENSION}", encode_component(key))))
    }

    pub fn get(&self, namespace: &str, key: &str) -> Result<Option<String>, String> {
        let path = self.item_path(namespace, key)?;
        let sealed = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("could not read the vault item: {e}")),
        };
        let plain = self.protector.unprotect(&sealed)?;
        String::from_utf8(plain).map(Some).map_err(|_| "the vault item is not text".to_string())
    }

    pub fn set(&self, namespace: &str, key: &str, value: &str) -> Result<(), String> {
        let path = self.item_path(namespace, key)?;
        let dir = path.parent().ok_or("the vault path has no folder")?;
        create_private_dir(dir)?;
        let sealed = self.protector.protect(value.as_bytes())?;
        let temporary = path.with_extension("secret.tmp");
        {
            let mut file = fs::File::create(&temporary).map_err(|e| format!("could not write the vault item: {e}"))?;
            restrict_file(&temporary);
            file.write_all(&sealed).and_then(|_| file.sync_all()).map_err(|e| format!("could not write the vault item: {e}"))?;
        }
        fs::rename(&temporary, &path).map_err(|e| {
            let _ = fs::remove_file(&temporary);
            format!("could not save the vault item: {e}")
        })
    }

    /// Deleting an item that does not exist succeeds.
    pub fn delete(&self, namespace: &str, key: &str) -> Result<(), String> {
        let path = self.item_path(namespace, key)?;
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("could not delete the vault item: {e}")),
        }
    }

    pub fn list(&self, namespace: &str) -> Result<Vec<String>, String> {
        let dir = self.namespace_dir(namespace)?;
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("could not list the vault: {e}")),
        };
        let mut keys: Vec<String> = entries
            .flatten()
            .filter_map(|entry| entry.file_name().to_str().and_then(|name| name.strip_suffix(EXTENSION)).and_then(decode_component))
            .collect();
        keys.sort();
        Ok(keys)
    }
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).map_err(|e| format!("could not create the vault folder: {e}"))
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("could not create the vault folder: {e}"))
}

#[cfg(unix)]
fn restrict_file(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict_file(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    struct Reverse;
    impl SecretProtector for Reverse {
        fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
            Ok(plain.iter().rev().copied().collect())
        }
        fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
            Ok(sealed.iter().rev().copied().collect())
        }
    }

    struct Refuses;
    impl SecretProtector for Refuses {
        fn protect(&self, _: &[u8]) -> Result<Vec<u8>, String> {
            Err("sealing failed".to_string())
        }
        fn unprotect(&self, _: &[u8]) -> Result<Vec<u8>, String> {
            Err("wrong user".to_string())
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("basil-vault-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn items_round_trip_list_and_delete_and_the_file_holds_only_the_sealed_bytes() {
        let root = scratch("roundtrip");
        let vault = FileVault::new(root.clone(), Box::new(Reverse));
        assert_eq!(vault.get("ns", "tok").unwrap(), None);
        vault.set("ns", "tok", "abc123 \u{1F33F}").unwrap();
        vault.set("ns", "other", "x").unwrap();
        assert_eq!(vault.get("ns", "tok").unwrap().as_deref(), Some("abc123 \u{1F33F}"));
        assert_eq!(vault.list("ns").unwrap(), vec!["other", "tok"]);
        let on_disk = fs::read(root.join("ns").join("tok.secret")).unwrap();
        assert_ne!(on_disk, "abc123 \u{1F33F}".as_bytes());
        vault.set("ns", "tok", "replaced").unwrap();
        assert_eq!(vault.get("ns", "tok").unwrap().as_deref(), Some("replaced"));
        vault.delete("ns", "tok").unwrap();
        vault.delete("ns", "tok").unwrap();
        assert_eq!(vault.get("ns", "tok").unwrap(), None);
        assert_eq!(vault.list("missing").unwrap(), Vec::<String>::new());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn names_cannot_escape_the_vault_folder_and_empty_names_are_refused() {
        let root = scratch("escape");
        let vault = FileVault::new(root.clone(), Box::new(Reverse));
        vault.set("../../outside", "..\\..\\evil/../key", "v").unwrap();
        assert_eq!(vault.get("../../outside", "..\\..\\evil/../key").unwrap().as_deref(), Some("v"));
        assert_eq!(vault.list("../../outside").unwrap(), vec!["..\\..\\evil/../key"]);
        assert!(!root.parent().unwrap().join("outside").exists());
        assert!(vault.set("", "k", "v").is_err());
        assert!(vault.set("ns", "", "v").is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_protector_failure_is_reported_and_leaves_no_partial_file() {
        let root = scratch("failure");
        let good = FileVault::new(root.clone(), Box::new(Reverse));
        good.set("ns", "k", "v").unwrap();
        let bad = FileVault::new(root.clone(), Box::new(Refuses));
        assert_eq!(bad.get("ns", "k").unwrap_err(), "wrong user");
        assert_eq!(bad.set("ns", "k2", "v").unwrap_err(), "sealing failed");
        assert_eq!(good.list("ns").unwrap(), vec!["k"]);
        let leftovers: Vec<_> = fs::read_dir(root.join("ns")).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(leftovers.len(), 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn component_encoding_round_trips_and_rejects_malformed_escapes() {
        for name in ["plain-name_1", "has space", "a.b/c\\d", "\u{e9}\u{1F33F}", "%25"] {
            assert_eq!(decode_component(&encode_component(name)).as_deref(), Some(name));
        }
        assert_eq!(decode_component("%zz"), None);
        assert_eq!(decode_component("%4"), None);
    }

    #[cfg(unix)]
    #[test]
    fn files_and_folders_are_private_to_the_owner() {
        use std::os::unix::fs::PermissionsExt;
        let root = scratch("perms");
        let vault = FileVault::new(root.clone(), Box::new(Reverse));
        vault.set("ns", "k", "v").unwrap();
        assert_eq!(fs::metadata(root.join("ns")).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(root.join("ns").join("k.secret")).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = fs::remove_dir_all(root);
    }
}
