//! The credential vault, stored in the desktop's Secret Service (GNOME Keyring, KWallet, or a compatible provider).
//!
//! Each item carries three attributes (`application`, `basil-namespace`, `basil-key`), so one namespace and key map to exactly one item, and a namespace can be listed.

use crate::runtime::block_on;
use oo7::{Item, Keyring, Secret};
use std::collections::HashMap;
use tokio::sync::OnceCell;

const APPLICATION: &str = "com.basil.native-helper";
const NAMESPACE_ATTRIBUTE: &str = "basil-namespace";
const KEY_ATTRIBUTE: &str = "basil-key";

pub struct SecretServiceVault {
    keyring: OnceCell<Keyring>,
}

fn address<'a>(namespace: &'a str, key: &'a str) -> HashMap<&'static str, &'a str> {
    HashMap::from([("application", APPLICATION), (NAMESPACE_ATTRIBUTE, namespace), (KEY_ATTRIBUTE, key)])
}

impl SecretServiceVault {
    pub fn new() -> Self {
        Self { keyring: OnceCell::new() }
    }

    async fn keyring(&self) -> Result<&Keyring, String> {
        self.keyring
            .get_or_try_init(|| async {
                let keyring = Keyring::new().await.map_err(|e| format!("the Secret Service is not available (is a keyring such as GNOME Keyring running?): {e}"))?;
                keyring.unlock().await.map_err(|e| format!("the keyring could not be unlocked: {e}"))?;
                Ok(keyring)
            })
            .await
    }

    async fn find(&self, namespace: &str, key: &str) -> Result<Option<Item>, String> {
        let keyring = self.keyring().await?;
        let mut items = keyring.search_items(&address(namespace, key)).await.map_err(|e| format!("could not search the keyring: {e}"))?;
        Ok(if items.is_empty() { None } else { Some(items.remove(0)) })
    }

    pub fn get(&self, namespace: &str, key: &str) -> Result<Option<String>, String> {
        block_on(async {
            let Some(item) = self.find(namespace, key).await? else { return Ok(None) };
            let secret = item.secret().await.map_err(|e| format!("could not read the item: {e}"))?;
            String::from_utf8(secret.as_bytes().to_vec()).map(Some).map_err(|_| "the stored item is not valid text".to_string())
        })
    }

    pub fn set(&self, namespace: &str, key: &str, value: &str) -> Result<(), String> {
        block_on(async {
            let keyring = self.keyring().await?;
            let label = format!("Basil: {namespace}/{key}");
            keyring.create_item(&label, &address(namespace, key), Secret::text(value), true).await.map_err(|e| format!("could not store the item: {e}"))
        })
    }

    pub fn delete(&self, namespace: &str, key: &str) -> Result<(), String> {
        block_on(async {
            let keyring = self.keyring().await?;
            keyring.delete(&address(namespace, key)).await.map_err(|e| format!("could not delete the item: {e}"))
        })
    }

    pub fn list(&self, namespace: &str) -> Result<Vec<String>, String> {
        block_on(async {
            let keyring = self.keyring().await?;
            let filter = HashMap::from([("application", APPLICATION), (NAMESPACE_ATTRIBUTE, namespace)]);
            let items = keyring.search_items(&filter).await.map_err(|e| format!("could not search the keyring: {e}"))?;
            let mut keys = Vec::new();
            for item in items {
                if let Some(key) = item.attributes().await.map_err(|e| format!("could not read item attributes: {e}"))?.remove(KEY_ATTRIBUTE) {
                    keys.push(key);
                }
            }
            keys.sort();
            Ok(keys)
        })
    }
}
