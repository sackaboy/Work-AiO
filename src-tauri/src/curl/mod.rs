//! CarsonCurl: calls the endpoints that the code declares, and keeps the requests.

pub mod config;
mod example;
pub mod send;
pub mod store;

use std::{collections::BTreeMap, path::Path, rc::Rc};

use serde::{Deserialize, Serialize};

use self::{
    config::{Config, Environment, module_of, with_scheme},
    example::{Json, Place, Types, Variable, argument, find, parameters},
};
use crate::endpoints::{Handler, end_of_brackets, handlers, joined, without_comments};

const LOCAL: &str = "http://localhost:8080";

/// A query parameter or a header. Only an enabled one is sent.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Field {
    pub name: String,
    pub value: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct CurlRequest {
    pub method: String,
    /// Can have variables, as in `/orders/{id}`.
    pub url: String,
    /// What the user filled in for the variables.
    pub variables: BTreeMap<String, String>,
    pub params: Vec<Field>,
    pub headers: Vec<Field>,
    pub body: String,
    /// Where the service runs, when the request comes from a client.
    pub environments: Vec<Environment>,
    /// The one that `url` starts with.
    pub environment: Option<String>,
}

/// An annotation that can be run.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct RunPoint {
    pub line: usize,
    pub method: String,
    pub urls: Vec<String>,
}

/// A request made from the code.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Prepared {
    pub name: String,
    pub request: CurlRequest,
    /// What the code did not tell.
    pub notes: Vec<String>,
}

/// `source` is the text of the file at `path`, which may not be saved.
pub fn run_points(directory: &Path, path: &str, source: &str) -> Vec<RunPoint> {
    handlers(directory, path, source)
        .into_iter()
        .map(|handler| RunPoint {
            line: handler.annotation,
            method: handler.method,
            urls: handler
                .urls
                .iter()
                .map(|url| plain_variables(url))
                .collect(),
        })
        .collect()
}

/// Makes the request of the annotation at `line`; `index` is the place of its path.
pub fn prepare(
    directory: &Path,
    path: &str,
    source: &str,
    line: usize,
    index: usize,
) -> Result<Prepared, String> {
    let handler = handlers(directory, path, source)
        .into_iter()
        .find(|handler| handler.annotation == line)
        .ok_or("this endpoint is not there any more")?;
    let url = handler.urls.get(index).map_or("/", String::as_str);
    let config = Config::read(directory);
    let module = module_of(path);
    let naming = config.naming(module).unwrap_or_default();
    let is_client = handler.client.is_some();
    let types = Types::new(directory, path, source, naming, is_client);
    let mut notes = Vec::new();

    let inputs = Inputs::read(&handler, &types, &Place::new(path), path.ends_with(".kt"));
    let mut request = CurlRequest {
        method: match handler.method.split(',').next() {
            Some("ANY") | None if inputs.body.is_some() => "POST".to_owned(),
            Some("ANY") | None => "GET".to_owned(),
            Some(method) => method.to_owned(),
        },
        params: inputs.params,
        ..Default::default()
    };
    match &handler.client {
        None => {
            let base = joined(config.context_path(module), url);
            request.url = format!("{LOCAL}{}", plain_variables(&base));
        }
        Some(server) => {
            request.environments = config.environments(server, module);
            let base = match request.environments.first() {
                Some(first) => {
                    request.environment = Some(first.name.clone());
                    first.url.clone()
                }
                None if server.is_empty() => {
                    notes.push("The code does not say which server this client calls.".to_owned());
                    LOCAL.to_owned()
                }
                None => with_scheme(&config.resolve(server, module, "default")),
            };
            if base.contains("${") {
                notes.push(format!(
                    "The settings of the project do not say what {base} is."
                ));
            }
            request.url = base + plain_variables(url).trim_end_matches('/');
        }
    }

    for (name, value) in &handler.headers {
        let value = config.resolve(value, module, "default");
        // `{method}` is worked out by the code of the client.
        if !name.is_empty() && !value.contains('{') {
            request.headers.push(field(name, &value, true));
        }
    }
    request.headers.extend(inputs.headers);
    let consumes = handler.consumes.to_uppercase().replace('-', "_");
    if consumes.contains("MULTIPART") || inputs.files {
        notes.push("This endpoint takes files, which cannot be sent from here yet.".to_owned());
    } else if consumes.contains("FORM_URLENCODED") || !inputs.form.is_empty() {
        let mut form = inputs.form;
        if let Some(Json::Object(fields)) = &inputs.body {
            form.extend(fields.iter().map(|(name, _)| name.clone()));
        }
        let pairs: Vec<String> = form.iter().map(|name| format!("{name}=")).collect();
        request.body = pairs.join("&");
        let kind = "application/x-www-form-urlencoded";
        request.headers.insert(0, field("Content-Type", kind, true));
    } else if let Some(body) = &inputs.body {
        request.body = body.pretty();
        let has_type = |header: &Field| header.name.eq_ignore_ascii_case("content-type");
        if !request.headers.iter().any(has_type) {
            let header = field("Content-Type", "application/json", true);
            request.headers.insert(0, header);
        }
    }
    let missing = types.missing.borrow();
    if !missing.is_empty() {
        notes.push(format!(
            "Not in this project, so the fields are unknown: {}.",
            missing.join(", ")
        ));
    }
    Ok(Prepared {
        name: handler.name,
        request,
        notes,
    })
}

fn field(name: &str, value: &str, enabled: bool) -> Field {
    Field {
        name: name.to_owned(),
        value: value.to_owned(),
        enabled,
    }
}

/// `{id:[0-9]{1,3}}` becomes `{id}`.
fn plain_variables(url: &str) -> String {
    let mut done = String::new();
    let mut at = 0;
    while let Some(start) = url[at..].find('{').map(|start| at + start) {
        let end = end_of_brackets(url.as_bytes(), start);
        let inner = url[start..end].trim_matches(['{', '}']);
        let name = inner.split(':').next().unwrap_or(inner).trim();
        done.push_str(&url[at..start]);
        done.push_str(&format!("{{{name}}}"));
        at = end;
    }
    done + &url[at..]
}

/// What the parameters of a method ask for.
#[derive(Default)]
struct Inputs {
    params: Vec<Field>,
    headers: Vec<Field>,
    form: Vec<String>,
    body: Option<Json>,
    files: bool,
}

impl Inputs {
    fn read(handler: &Handler, types: &Types, place: &Rc<Place>, kotlin: bool) -> Self {
        let mut inputs = Self::default();
        let source = without_comments(&handler.parameters);
        for parameter in parameters(&source, kotlin) {
            inputs.add(&parameter, handler, types, place);
        }
        inputs
    }

    fn add(&mut self, parameter: &Variable, handler: &Handler, types: &Types, place: &Rc<Place>) {
        let Variable {
            annotations, kind, ..
        } = parameter;
        let given = |names: &[&str]| find(annotations, names);
        let takes_body = !matches!(handler.method.as_str(), "GET" | "HEAD");
        if kind.contains("MultipartFile")
            || kind.contains("FileUpload")
            || given(&["RequestPart"]).is_some()
        {
            self.files = true;
        } else if given(&["PathVariable", "PathParam", "RestPath"]).is_some() {
            // Its place is in the address.
        } else if given(&["RequestBody"]).is_some() {
            self.body = Some(types.example(kind, place));
        } else if let Some(found) = given(&["RequestParam", "QueryParam", "RestQuery"]) {
            if types.is_plain(kind, place) {
                self.params.push(named(parameter, found));
            }
        } else if let Some(found) = given(&["RequestHeader", "HeaderParam", "RestHeader"]) {
            if types.is_plain(kind, place) {
                self.headers.push(named(parameter, found));
            }
        } else if let Some(found) = given(&["CookieValue", "CookieParam", "RestCookie"]) {
            let cookie = named(parameter, found);
            let value = format!("{}={}", cookie.name, cookie.value);
            self.headers.push(field("Cookie", &value, cookie.enabled));
        } else if let Some(found) = given(&["FormParam", "RestForm"]) {
            self.form.push(named(parameter, found).name);
        } else if given(&["BeanParam"]).is_some() {
            for inner in types.plain_fields(kind, place) {
                if !inner.annotations.is_empty() {
                    self.add(&inner, handler, types, place);
                }
            }
        } else if given(&["ModelAttribute", "SpringQueryMap", "ParameterObject"]).is_some() {
            self.add_fields(kind, types, place);
        } else if !annotations.iter().all(|(name, _)| is_check(name)) {
            // Filled in by the server, such as the user who is signed in.
        } else if handler.jax_rs || handler.client.is_some() {
            if takes_body && types.has(kind, place) {
                self.body = Some(types.example(kind, place));
            }
        } else if types.is_plain(kind, place) {
            self.params.push(field(&parameter.name, "", false));
        } else {
            self.add_fields(kind, types, place);
        }
    }

    /// Spring fills an object with the parameters of the address.
    fn add_fields(&mut self, kind: &str, types: &Types, place: &Rc<Place>) {
        for inner in types.plain_fields(kind, place) {
            let needed = ["NotNull", "NotBlank", "NotEmpty"];
            let enabled = find(&inner.annotations, &needed).is_some();
            self.params.push(field(&inner.name, "", enabled));
        }
    }
}

/// Annotations that only check or describe a parameter.
fn is_check(name: &str) -> bool {
    [
        "Valid",
        "Validated",
        "NotNull",
        "NotBlank",
        "NotEmpty",
        "Nullable",
        "NonNull",
        "Parameter",
        "Schema",
        "ApiParam",
        "ApiIgnore",
        "Min",
        "Max",
        "Size",
        "Positive",
        "Pattern",
        "DateTimeFormat",
    ]
    .contains(&name)
}

/// Reads the name, the default value and whether it can be left out.
fn named(parameter: &Variable, found: &(String, String)) -> Field {
    let default = argument(found, &["defaultValue"]).or_else(|| {
        find(&parameter.annotations, &["DefaultValue"])
            .and_then(|found| argument(found, &["", "value"]))
    });
    let is_optional = argument(found, &["required"]).is_some_and(|text| text.contains("false"))
        || parameter.kind.starts_with("Optional<")
        || default.is_some();
    Field {
        name: argument(found, &["", "value", "name"]).unwrap_or_else(|| parameter.name.clone()),
        value: default.unwrap_or_default(),
        enabled: !is_optional,
    }
}
