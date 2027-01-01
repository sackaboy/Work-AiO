//! CarsonCurl: calls the endpoints that the code declares, and keeps the requests.

pub mod config;
mod example;
pub mod history;
pub mod samples;
pub mod send;
pub mod store;

use std::{collections::BTreeMap, path::Path, rc::Rc, sync::LazyLock};

use regex::Regex;
use serde::{Deserialize, Serialize};

use self::{
    config::{Config, DEFAULT, Environment, is_production, module_of, with_scheme},
    example::{Annotation, Json, Place, Types, Variable, find, parameters, unknown_constant},
    samples::Sample,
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
    /// The method that it was made from. Nothing when the user wrote or imported it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
}

/// A method in the code of a project.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Source {
    pub space_id: i64,
    pub project: Option<String>,
    /// The folder of the project: the id of one that was removed can be given to another.
    /// Requests that were saved before this was kept have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(flatten)]
    pub place: CodePlace,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct CodePlace {
    pub path: String,
    pub class: String,
    pub function: String,
    /// With `url` it tells methods of the same name apart.
    pub method: String,
    pub url: String,
    /// What is between the brackets of the method, which finds it again once its path was changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parameters: Option<String>,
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
    #[serde(skip)]
    pub place: CodePlace,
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

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The line where the method of a request is now, if it is still in `source`.
pub fn find_place(directory: &Path, place: &CodePlace, source: &str) -> Option<usize> {
    let mut found = handlers(directory, &place.path, source);
    found.retain(|handler| handler.class == place.class && handler.name == place.function);
    let is_same = |handler: &&Handler| {
        handler.method == place.method
            && handler
                .urls
                .iter()
                .any(|url| plain_variables(url) == place.url)
    };
    // Its annotation may have been changed since. Another method of the same name is not it.
    let is_changed = |handler: &&Handler| place.parameters == Some(one_line(&handler.parameters));
    let handler = found
        .iter()
        .find(is_same)
        .or_else(|| found.iter().find(is_changed))?;
    Some(handler.line)
}

/// Makes the request of the annotation at `line`; `index` is the place of its path.
/// `samples` fill in what has their names.
pub fn prepare(
    directory: &Path,
    path: &str,
    source: &str,
    line: usize,
    index: usize,
    samples: &[Sample],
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

    let mut inputs = Inputs::read(&handler, &types, &Place::new(path), path.ends_with(".kt"));
    inputs.fill(samples);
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
            let context = config.resolve(config.context_path(module), module, DEFAULT);
            let path = config.resolve(url, module, DEFAULT);
            request.url = format!("{LOCAL}{}", plain_path(&joined(&context, &path)));
        }
        Some(server) => {
            request.environments = config.environments(server, module, &handler.headers);
            // The name can go on with a module.
            let profile_of = |name: &str| name.split(" · ").next().unwrap_or(name).to_owned();
            let base = match request.environments.first() {
                Some(first) if is_production(&profile_of(&first.name)) => {
                    notes.push(
                        "The settings have an address for production only, so nothing is chosen."
                            .to_owned(),
                    );
                    "{server}".to_owned()
                }
                Some(first) => {
                    request.environment = Some(first.name.clone());
                    first.url.clone()
                }
                None if server.is_empty() => {
                    notes.push("The code does not say which server this client calls.".to_owned());
                    LOCAL.to_owned()
                }
                None => with_scheme(&config.resolve(server, module, DEFAULT)),
            };
            let path_in = |profile: &str| {
                let path = plain_path(&config.resolve(url, module, profile));
                if path == "/" { String::new() } else { path }
            };
            let paths: Vec<String> = request
                .environments
                .iter()
                .map(|item| path_in(&profile_of(&item.name)))
                .collect();
            request.url = base + &paths.first().cloned().unwrap_or_else(|| path_in(DEFAULT));
            if paths.iter().any(|path| *path != paths[0]) {
                for (item, path) in request.environments.iter_mut().zip(paths) {
                    item.path = Some(path);
                }
            }
        }
    }
    // `{server}` waits for an environment to be chosen.
    let address = request.url.strip_prefix("{server}");
    request.variables = variables_in(address.unwrap_or(&request.url))
        .filter_map(|name| Some((name.to_owned(), samples::find(samples, name)?.to_owned())))
        .collect();
    if request.url.contains("${") {
        notes.push(format!(
            "The settings of the project do not say what {} is.",
            request.url
        ));
    }

    for (name, value) in &handler.headers {
        let mut places = request.environments.iter();
        let own = |item: &Environment| item.headers.iter().find(|own| own.name == *name).cloned();
        // Its value comes with the environment, once that is chosen.
        let is_open = request.environment.is_none() && !request.environments.is_empty();
        let mut header = match places.next().and_then(own) {
            Some(_) if is_open => field(name, "", false),
            Some(header) => header,
            None => config.header(name, value, module, DEFAULT),
        };
        // `{method}` is worked out by the code of the client.
        if name.is_empty() || header.value.contains('{') {
            continue;
        }
        // What the settings say comes first, also when only another environment has it.
        let mut others = request.environments.iter().filter_map(own);
        let is_known = !header.value.is_empty() || others.any(|own| own.enabled);
        if !is_known && samples::fill(samples, &mut header) {
            request.headers.push(header);
            continue;
        }
        let unset: Vec<&str> = request
            .environments
            .iter()
            .filter(|item| own(item).is_some_and(|own| !own.enabled))
            .map(|item| item.name.as_str())
            .collect();
        if !unset.is_empty() {
            notes.push(format!(
                "The settings do not say what the header {name} is in {}.",
                unset.join(", ")
            ));
        } else if !header.enabled && !is_open {
            notes.push(format!(
                "The settings do not say what the header {name} is."
            ));
        }
        request.headers.push(header);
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
        let pair = |name: &String| {
            let value = samples::find(samples, name).unwrap_or_default();
            let value: String = url::form_urlencoded::byte_serialize(value.as_bytes()).collect();
            format!("{name}={value}")
        };
        let pairs: Vec<String> = form.iter().map(pair).collect();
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
    if let Some(depth) = types.stopped_at.get() {
        notes.push(format!(
            "The body would hold too many types, so it stops {depth} levels deep."
        ));
    }
    let missing = types.missing.borrow();
    if !missing.is_empty() {
        notes.push(format!(
            "Not in this project, so the fields are unknown: {}.",
            missing.join(", ")
        ));
    }
    notes.append(&mut types.unsure.borrow_mut());
    Ok(Prepared {
        place: CodePlace {
            path: path.to_owned(),
            class: handler.class,
            function: handler.name.clone(),
            method: handler.method,
            url: plain_variables(url),
            parameters: Some(one_line(&handler.parameters)),
        },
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

/// The names in `/orders/{id}`, but not those of settings, as in `${orders.url}`.
fn variables_in(url: &str) -> impl Iterator<Item = &str> {
    static VARIABLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\$?)\{([^{}]+)\}").unwrap());
    VARIABLE
        .captures_iter(url)
        .map(|found| found.extract::<2>().1)
        .filter(|[mark, _]| mark.is_empty())
        .map(|[_, name]| name)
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

/// Settings can start and end with a slash like the path around them.
fn plain_path(path: &str) -> String {
    let mut path = plain_variables(path);
    while path.contains("//") {
        path = path.replace("//", "/");
    }
    path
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

    /// What the user keeps for a name comes before what the code says.
    fn fill(&mut self, samples: &[Sample]) {
        for field in self.params.iter_mut().chain(&mut self.headers) {
            // The name of a cookie is in the value of its header.
            let Some((name, _)) = field
                .value
                .split_once('=')
                .filter(|_| field.name == "Cookie")
            else {
                samples::fill(samples, field);
                continue;
            };
            if let Some(value) = samples::find(samples, name) {
                field.value = format!("{name}={value}");
                field.enabled = true;
            }
        }
        if let Some(body) = &mut self.body {
            body.fill(samples);
        }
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
                self.params.push(named(parameter, found, types, place));
            }
        } else if let Some(found) = given(&["RequestHeader", "HeaderParam", "RestHeader"]) {
            if types.is_plain(kind, place) {
                self.headers.push(named(parameter, found, types, place));
            }
        } else if let Some(found) = given(&["CookieValue", "CookieParam", "RestCookie"]) {
            let cookie = named(parameter, found, types, place);
            let value = format!("{}={}", cookie.name, cookie.value);
            self.headers.push(field("Cookie", &value, cookie.enabled));
        } else if let Some(found) = given(&["FormParam", "RestForm"]) {
            self.form.push(named(parameter, found, types, place).name);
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
fn named(parameter: &Variable, found: &Annotation, types: &Types, place: &Place) -> Field {
    let argument = |found: &Annotation, names: &[&str]| {
        let text = types.argument(found, names, place)?;
        let Some(constant) = unknown_constant(&text) else {
            return Some(text);
        };
        types.unsure.borrow_mut().push(format!(
            "The code of the project does not say what {constant} is."
        ));
        None
    };
    let default = argument(found, &["defaultValue"]).or_else(|| {
        find(&parameter.annotations, &["DefaultValue"])
            .and_then(|found| argument(found, &["", "value"]))
    });
    let has_default = default.is_some() || found.1.contains("defaultValue");
    let is_optional = types
        .argument(found, &["required"], place)
        .is_some_and(|text| text.contains("false"))
        || parameter.kind.starts_with("Optional<")
        || has_default;
    Field {
        name: argument(found, &["", "value", "name"]).unwrap_or_else(|| parameter.name.clone()),
        value: default.unwrap_or_default(),
        enabled: !is_optional,
    }
}
