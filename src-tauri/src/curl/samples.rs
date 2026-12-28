//! Values that the user keeps for names, which fill in the requests that are made from code.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::Field;
use crate::repository::Repository;

const KEY: &str = "curl_samples";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Sample {
    pub name: String,
    pub value: String,
}

/// `userId`, `user_id` and `User-Id` are the same.
fn normal(name: &str) -> String {
    name.trim().to_lowercase().replace(['-', '_'], "")
}

/// The value for `name`. One that is empty fills in nothing.
pub fn find<'a>(samples: &'a [Sample], name: &str) -> Option<&'a str> {
    let name = normal(name);
    samples
        .iter()
        .find(|sample| normal(&sample.name) == name)
        .map(|sample| sample.value.as_str())
        .filter(|value| !value.is_empty())
}

/// Returns whether there is a value for the field, which is then sent.
pub fn fill(samples: &[Sample], field: &mut Field) -> bool {
    let Some(value) = find(samples, &field.name) else {
        return false;
    };
    field.value = value.to_owned();
    field.enabled = true;
    true
}

impl Repository {
    pub fn curl_samples(&self) -> Result<Vec<Sample>, String> {
        let stored: Option<String> = self
            .lock()?
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                [KEY],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        stored.map_or(Ok(Vec::new()), |text| {
            serde_json::from_str(&text).map_err(|error| error.to_string())
        })
    }

    /// Takes the place of all that were kept before.
    pub fn save_curl_samples(&self, samples: &[Sample]) -> Result<(), String> {
        for (index, sample) in samples.iter().enumerate() {
            let name = normal(&sample.name);
            if name.is_empty() {
                return Err("Name is required".to_owned());
            }
            let same = samples[..index]
                .iter()
                .find(|other| normal(&other.name) == name);
            if let Some(other) = same {
                return Err(format!(
                    "“{}” and “{}” are the same name",
                    other.name, sample.name
                ));
            }
        }
        let text = serde_json::to_string(samples).map_err(|error| error.to_string())?;
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?1, ?2)",
                params![KEY, text],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}
