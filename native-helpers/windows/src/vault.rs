//! The credential vault: one DPAPI-sealed file per item under Basil's own data folder.
//!
//! DPAPI ties each file to the signed-in Windows account, so the file is useless if copied to another user or machine, and there is no size limit like Credential Manager's 2,560-byte blobs.

use basil_helper_core::file_vault::{FileVault, SecretProtector};
use std::path::PathBuf;
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

/// Mixed into every seal, so a blob from another DPAPI user of the same account is not accepted as a vault item.
const ENTROPY: &[u8] = b"basil-native-vault-v1";

struct Dpapi;

fn blob(bytes: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr() as *mut u8 }
}

fn take(output: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    unsafe {
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
        bytes
    }
}

impl SecretProtector for Dpapi {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(plain);
        let entropy = blob(ENTROPY);
        let mut output = CRYPT_INTEGER_BLOB::default();
        unsafe { CryptProtectData(&input, None, Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output) }.map_err(|e| format!("DPAPI could not seal the item: {e}"))?;
        Ok(take(output))
    }

    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(sealed);
        let entropy = blob(ENTROPY);
        let mut output = CRYPT_INTEGER_BLOB::default();
        unsafe { CryptUnprotectData(&input, None, Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output) }
            .map_err(|e| format!("DPAPI could not open the item (it may belong to another Windows account): {e}"))?;
        Ok(take(output))
    }
}

/// The folder the vault lives in: the host's app-data override when it set one (validation sessions do, so they never touch the real vault), otherwise `%LOCALAPPDATA%\Basil`.
pub fn vault_root() -> PathBuf {
    let override_dir = ["BASIL_APP_SUPPORT_DIR", "BASIL_APP_DATA_DIR"].iter().filter_map(|name| std::env::var(name).ok()).map(|v| v.trim().to_string()).find(|v| !v.is_empty());
    let base = match override_dir {
        Some(dir) => PathBuf::from(dir),
        None => {
            let local = std::env::var("LOCALAPPDATA").ok().filter(|v| !v.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| {
                PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default()).join("AppData").join("Local")
            });
            local.join("Basil")
        }
    };
    base.join("NativeVault")
}

pub fn open_vault() -> FileVault {
    FileVault::new(vault_root(), Box::new(Dpapi))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_seals_and_opens_and_rejects_a_tampered_blob() {
        let sealed = Dpapi.protect(b"secret \xF0\x9F\x8C\xBF").unwrap();
        assert!(!sealed.windows(6).any(|w| w == b"secret"));
        assert_eq!(Dpapi.unprotect(&sealed).unwrap(), b"secret \xF0\x9F\x8C\xBF");
        let mut tampered = sealed.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xFF;
        assert!(Dpapi.unprotect(&tampered).is_err());
        assert!(Dpapi.unprotect(b"not a blob").is_err());
    }

    #[test]
    fn the_vault_honors_the_app_data_override() {
        std::env::set_var("BASIL_APP_SUPPORT_DIR", r"C:\basil-vault-test");
        assert_eq!(vault_root(), PathBuf::from(r"C:\basil-vault-test").join("NativeVault"));
        std::env::remove_var("BASIL_APP_SUPPORT_DIR");
    }
}
