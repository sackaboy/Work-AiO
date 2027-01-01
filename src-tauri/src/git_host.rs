//! GitHub and GitLab: which server a project belongs to, whose account is used
//! there, and its open pull requests. Accounts come from GitHub Desktop or from
//! glab; Carson CLI stores no token of its own.

use std::{
    collections::HashMap,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    sync::{LazyLock, Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    git_branches::{main_remote, output_of},
    git_changes::git,
};

const GITHUB: &str = "github.com";

/// Where the user's account comes from.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Account {
    /// GitHub Desktop for GitHub, glab for GitLab.
    #[default]
    Automatic,
    GithubDesktop,
    Glab,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Remote {
    /// `http` only when the remote itself is.
    pub scheme: String,
    /// With the port when it is not the usual one.
    pub host: String,
    /// Such as `owner/project`.
    pub path: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub author: String,
    pub branch: String,
    /// The branch is in someone's copy of the repository.
    pub fork: bool,
    pub draft: bool,
    pub updated: String,
    pub url: String,
}

impl Account {
    fn for_remote(self, remote: &Remote) -> Self {
        match self {
            Self::Automatic if remote.is_github() => Self::GithubDesktop,
            Self::Automatic => Self::Glab,
            chosen => chosen,
        }
    }

    /// Setting that lets git ask the account for a password. It holds for this
    /// server only: a submodule or a second remote must not get the token.
    pub fn credential_setting(self, remote: &Remote) -> Option<String> {
        let helper = self.credential_helper(remote)?;
        Some(format!("credential.{}.helper={helper}", remote.origin()))
    }

    /// The token passes from one program to the other and is never an argument.
    fn credential_helper(self, remote: &Remote) -> Option<String> {
        match self.for_remote(remote) {
            Self::Glab if remote.is_github() => None,
            Self::Glab => Some("!glab auth git-credential".to_owned()),
            _ => {
                let service = remote.desktop_service();
                Some(format!(
                    "!f() {{ test \"$1\" = get || exit 0; \
                     user=$(security find-generic-password -s '{service}' | sed -n 's/.*\"acct\"<blob>=\"\\(.*\\)\"$/\\1/p'); \
                     token=$(security find-generic-password -s '{service}' -w) || exit 0; \
                     printf 'username=%s\\npassword=%s\\n' \"$user\" \"$token\"; }}; f"
                ))
            }
        }
    }
}

impl Remote {
    pub fn of(root: &Path) -> Result<Self, String> {
        let name = main_remote(root)?;
        let output = output_of(git(root).args(["remote", "get-url", &name]))?;
        Self::parse(String::from_utf8_lossy(&output.stdout).trim())
            .ok_or_else(|| "the remote is not on GitHub or GitLab".to_owned())
    }

    /// Reads `https://host/a/b.git`, `ssh://git@host:22/a/b` and `git@host:a/b.git`.
    pub fn parse(address: &str) -> Option<Self> {
        let (scheme, host, path) = if let Ok(url) = url::Url::parse(address)
            && let Some(host) = url.host_str()
        {
            // The port of an ssh address says nothing about the web server.
            let web = matches!(url.scheme(), "http" | "https");
            let host = match url.port().filter(|_| web) {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            };
            let scheme = if url.scheme() == "http" {
                "http"
            } else {
                "https"
            };
            (scheme, host, url.path().to_owned())
        } else {
            if address.contains("://") {
                return None;
            }
            let (login, path) = address.split_once(':')?;
            let host = login.rsplit('@').next()?;
            if host.contains('/') {
                return None;
            }
            ("https", host.to_owned(), path.to_owned())
        };
        let path = path.trim_matches('/').trim_end_matches(".git").to_owned();
        // Both go into addresses, and the host into a shell command.
        let only = |text: &str, others: &str| {
            !text.is_empty()
                && text
                    .chars()
                    .all(|letter| letter.is_alphanumeric() || others.contains(letter))
        };
        (host.is_ascii() && only(&host, "-.:") && only(&path, "-_./~+") && path.contains('/'))
            .then_some(Self {
                scheme: scheme.to_owned(),
                host,
                path,
            })
    }

    fn origin(&self) -> String {
        format!("{}://{}", self.scheme, self.host)
    }

    pub fn is_github(&self) -> bool {
        self.host == GITHUB
    }

    /// Name under which GitHub Desktop keeps the account of this server.
    fn desktop_service(&self) -> String {
        if self.is_github() {
            "GitHub - https://api.github.com".to_owned()
        } else {
            format!("GitHub - {}/", self.origin())
        }
    }

    /// Where the server keeps the commits of a pull request, also from a fork.
    pub fn pull_reference(&self, number: u64) -> String {
        if self.is_github() {
            format!("refs/pull/{number}/head")
        } else {
            format!("refs/merge-requests/{number}/head")
        }
    }

    /// Picture of the account with this email address. GitHub only: no other
    /// server is told who writes commits.
    pub fn avatar_url(&self, email: &str) -> Option<String> {
        if !self.is_github() || email.is_empty() {
            return None;
        }
        // GitHub's addresses for people who hide theirs: `<account>+<name>@…`.
        let account = email
            .strip_suffix("@users.noreply.github.com")
            .and_then(|name| name.split_once('+'))
            .map(|(account, _)| account)
            .filter(|account| account.bytes().all(|byte| byte.is_ascii_digit()));
        let query = match account {
            Some(account) => format!("{account}?"),
            None => format!("e?email={}&", encode(email)),
        };
        Some(format!(
            "https://avatars.githubusercontent.com/u/{query}s=64"
        ))
    }

    /// Page on which a pull request for `branch` is written.
    pub fn new_pull_url(&self, branch: &str) -> String {
        let (origin, path) = (self.origin(), &self.path);
        let branch = encode(branch);
        if self.is_github() {
            format!("{origin}/{path}/compare/{branch}?expand=1")
        } else {
            format!(
                "{origin}/{path}/-/merge_requests/new?merge_request%5Bsource_branch%5D={branch}"
            )
        }
    }
}

fn encode(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}

pub fn list_pulls(root: &Path, account: Account) -> Result<Vec<PullRequest>, String> {
    let remote = Remote::of(root)?;
    let project = encode(&remote.path);
    let query = "state=opened&order_by=updated_at&per_page=50";
    match (remote.is_github(), account.for_remote(&remote)) {
        (true, Account::Glab) => {
            Err("glab works with GitLab only. Choose GitHub Desktop for this project.".to_owned())
        }
        (true, _) => {
            let path = &remote.path;
            parse_github(&request(
                &remote,
                &format!(
                    "https://api.github.com/repos/{path}/pulls?state=open&sort=updated&direction=desc&per_page=50"
                ),
                "Authorization: Bearer",
            )?)
        }
        (false, Account::Glab) => {
            let mut command = Command::new("glab");
            command
                .args(["api", "--hostname", &remote.host])
                .arg(format!("projects/{project}/merge_requests?{query}"))
                .current_dir(root)
                .env("PATH", crate::tools::search_path())
                .env("NO_PROMPT", "1")
                .stdin(Stdio::null());
            let output = output_of(&mut command)
                .map_err(|error| format!("could not start glab: {error}"))?;
            if !output.status.success() {
                let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                return Err(format!("glab: {message}"));
            }
            parse_gitlab(&String::from_utf8_lossy(&output.stdout))
        }
        (false, _) => parse_gitlab(&request(
            &remote,
            &format!(
                "{}/api/v4/projects/{project}/merge_requests?{query}",
                remote.origin()
            ),
            "PRIVATE-TOKEN:",
        )?),
    }
}

/// Asks the server as the account of GitHub Desktop. curl reads the token from
/// its input, so it does not show up in the list of running programs.
fn request(remote: &Remote, address: &str, header: &str) -> Result<String, String> {
    let service = remote.desktop_service();
    let token = desktop_token(&service)?;
    let mut child = Command::new("/usr/bin/curl")
        .args([
            "--silent",
            "--show-error",
            "--max-time",
            "30",
            "--config",
            "-",
        ])
        .args([
            "--write-out",
            "\n%{http_code}",
            "--user-agent",
            "carson-cli",
        ])
        .arg(address)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    if let Some(mut input) = child.stdin.take() {
        writeln!(input, "header = \"{header} {token}\"").map_err(|error| error.to_string())?;
    }
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    let answer = String::from_utf8_lossy(&output.stdout).into_owned();
    let (body, code) = answer.rsplit_once('\n').unwrap_or((&answer, ""));
    match code {
        "200" => Ok(body.to_owned()),
        "401" | "403" => {
            tokens().remove(&service);
            Err(format!(
                "{} did not accept the account of GitHub Desktop.",
                remote.host
            ))
        }
        "404" => Err(format!(
            "{} has no project {} for this account.",
            remote.host, remote.path
        )),
        _ => Err(format!("{} answered with {code}.", remote.host)),
    }
}

/// Kept while the app runs, so that macOS asks for permission once.
fn tokens() -> MutexGuard<'static, HashMap<String, String>> {
    static TOKENS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);
    TOKENS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// GitHub Desktop keeps its accounts in the Keychain; macOS asks the user.
fn desktop_token(service: &str) -> Result<String, String> {
    if let Some(token) = tokens().get(service) {
        return Ok(token.clone());
    }
    let output = output_of(
        Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", service, "-w"])
            .stdin(Stdio::null()),
    )?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let plain = token
        .chars()
        .all(|letter| letter.is_ascii_graphic() && letter != '"' && letter != '\\');
    if !output.status.success() || token.is_empty() || !plain {
        return Err(
            "GitHub Desktop has no account for this server, or macOS was not allowed to read it."
                .to_owned(),
        );
    }
    tokens().insert(service.to_owned(), token.clone());
    Ok(token)
}

fn parse(
    body: &str,
    read: impl Fn(&Value) -> Option<PullRequest>,
) -> Result<Vec<PullRequest>, String> {
    let list: Vec<Value> = serde_json::from_str(body)
        .map_err(|_| "the server sent an unexpected answer".to_owned())?;
    Ok(list.iter().filter_map(read).collect())
}

pub fn parse_github(body: &str) -> Result<Vec<PullRequest>, String> {
    parse(body, |item| {
        // The fork may have been deleted, then its repository is null.
        let from = &item["head"]["repo"]["full_name"];
        Some(PullRequest {
            number: item["number"].as_u64()?,
            title: item["title"].as_str()?.to_owned(),
            author: item["user"]["login"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            branch: item["head"]["ref"].as_str()?.to_owned(),
            fork: from.is_null() || *from != item["base"]["repo"]["full_name"],
            draft: item["draft"].as_bool().unwrap_or(false),
            updated: item["updated_at"].as_str()?.to_owned(),
            url: item["html_url"].as_str()?.to_owned(),
        })
    })
}

pub fn parse_gitlab(body: &str) -> Result<Vec<PullRequest>, String> {
    parse(body, |item| {
        Some(PullRequest {
            number: item["iid"].as_u64()?,
            title: item["title"].as_str()?.to_owned(),
            author: item["author"]["username"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            branch: item["source_branch"].as_str()?.to_owned(),
            fork: item["source_project_id"] != item["target_project_id"],
            draft: item["draft"].as_bool().unwrap_or(false),
            updated: item["updated_at"].as_str()?.to_owned(),
            url: item["web_url"].as_str()?.to_owned(),
        })
    })
}
