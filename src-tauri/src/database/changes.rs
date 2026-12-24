//! Changes to the rows of a table, as the user made them on the page.

use serde::Deserialize;

use super::engine::Engine;

/// Columns with their values, written as the page shows them. Nothing is NULL.
type Values = Vec<(String, Option<String>)>;

#[derive(Clone, Debug, Deserialize)]
pub struct TableChanges {
    pub schema: String,
    pub table: String,
    pub changes: Vec<Change>,
}

/// `key` finds the row, and `old` is what the page showed: when it is something else
/// by now, somebody changed the row meanwhile. `label` names the row in an error.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Change {
    Update {
        label: String,
        key: Values,
        old: Values,
        set: Values,
    },
    Insert {
        label: String,
        set: Values,
    },
    Delete {
        label: String,
        key: Values,
        old: Values,
        /// Columns of which the page showed only a part, with the fingerprint of the whole.
        #[serde(default)]
        cut: Values,
    },
}

impl TableChanges {
    /// The statements as text for the user to read. They are not run like this.
    pub fn preview(&self, engine: Engine) -> Result<String, String> {
        let mut text = String::new();
        for change in &self.changes {
            let sql = self.statement(engine, change, &mut |_, value| engine.literal(value))?;
            text += &format!("{sql};\n");
        }
        Ok(text)
    }

    /// What the bridge needs to make the changes: the table, how many there are, and
    /// for each its label, a query that locks the row and reads what the page
    /// showed, and the statement, all with their values.
    pub fn arguments(&self, engine: Engine) -> Result<Vec<String>, String> {
        let table = engine.table(&self.schema, &self.table);
        let mut arguments = vec![
            self.schema.clone(),
            self.table.clone(),
            format!("SELECT * FROM {table} WHERE 1 = 0"),
            self.changes.len().to_string(),
        ];
        for change in &self.changes {
            let none = Values::new();
            let (label, check) = match change {
                Change::Insert { label, .. } => (label, None),
                Change::Update {
                    label, key, old, ..
                } => (label, Some((key, old, &none))),
                Change::Delete {
                    label,
                    key,
                    old,
                    cut,
                } => (label, Some((key, old, cut))),
            };
            arguments.push(label.clone());
            if let Some((key, old, cut)) = check {
                let columns: Vec<_> = old
                    .iter()
                    .chain(cut)
                    .map(|(name, _)| engine.quote(name))
                    .collect();
                if columns.is_empty() {
                    return Err("there is nothing to compare the row with".to_owned());
                }
                let mut found = Vec::new();
                let filter = key_filter(engine, key, &mut |name, value| {
                    found.push((name.to_owned(), value.map(str::to_owned)));
                    "?".to_owned()
                })?;
                arguments.push(format!(
                    "SELECT {} FROM {table} WHERE {filter} FOR UPDATE",
                    columns.join(", ")
                ));
                push_values(&mut arguments, &found);
                push_values(&mut arguments, old);
                push_values(&mut arguments, cut);
            } else {
                arguments.push(String::new());
            }
            let mut values = Vec::new();
            let sql = self.statement(engine, change, &mut |name, value| {
                values.push((name.to_owned(), value.map(str::to_owned)));
                "?".to_owned()
            })?;
            arguments.push(sql);
            push_values(&mut arguments, &values);
        }
        Ok(arguments)
    }

    /// `place` gets each value with its column, and returns what stands for it.
    fn statement(
        &self,
        engine: Engine,
        change: &Change,
        place: &mut dyn FnMut(&str, Option<&str>) -> String,
    ) -> Result<String, String> {
        let table = engine.table(&self.schema, &self.table);
        Ok(match change {
            Change::Update { key, set, .. } => {
                if set.is_empty() {
                    return Err("there is nothing to change".to_owned());
                }
                let set: Vec<_> = set
                    .iter()
                    .map(|(name, value)| {
                        format!("{} = {}", engine.quote(name), place(name, value.as_deref()))
                    })
                    .collect();
                let filter = key_filter(engine, key, place)?;
                format!("UPDATE {table} SET {} WHERE {filter}", set.join(", "))
            }
            Change::Insert { set, .. } if set.is_empty() => {
                format!("INSERT INTO {table} {}", engine.empty_row())
            }
            Change::Insert { set, .. } => {
                let names: Vec<_> = set.iter().map(|(name, _)| engine.quote(name)).collect();
                let values: Vec<_> = set
                    .iter()
                    .map(|(name, value)| place(name, value.as_deref()))
                    .collect();
                format!(
                    "INSERT INTO {table} ({}) VALUES ({})",
                    names.join(", "),
                    values.join(", ")
                )
            }
            Change::Delete { key, .. } => {
                format!(
                    "DELETE FROM {table} WHERE {}",
                    key_filter(engine, key, place)?
                )
            }
        })
    }
}

fn key_filter(
    engine: Engine,
    key: &Values,
    place: &mut dyn FnMut(&str, Option<&str>) -> String,
) -> Result<String, String> {
    if key.is_empty() || key.iter().any(|(_, value)| value.is_none()) {
        return Err("a row without a key cannot be changed".to_owned());
    }
    let parts: Vec<_> = key
        .iter()
        .map(|(name, value)| format!("{} = {}", engine.quote(name), place(name, value.as_deref())))
        .collect();
    Ok(parts.join(" AND "))
}

/// The number of values, then each column with a mark: `=` before a value, or `0` for NULL.
fn push_values(arguments: &mut Vec<String>, values: &Values) {
    arguments.push(values.len().to_string());
    for (name, value) in values {
        arguments.push(name.clone());
        arguments.push(
            value
                .as_ref()
                .map_or_else(|| "0".to_owned(), |value| format!("={value}")),
        );
    }
}
