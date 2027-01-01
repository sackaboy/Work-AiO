# Work-AiO

An all-in-one workspace for developers on **macOS**. At its heart is **Carson CLI**: a
home for terminals and AI coding agents for all your projects. Around it are the tools
you would otherwise keep open in separate apps: Jira and Confluence, an HTTP client,
a database client and your notes.

- **Carson CLI** *(main window)* – terminals and coding agents (Claude Code, Codex,
  Gemini, OpenCode) in tabs per project. See which agents are working or idle, pick up
  past chats, and restore agents after a restart. Comes with a file tree, an editor
  with IntelliJ-style navigation and search, and Git: changes, commits, branches, pull
  and merge requests, and history.
- **Jira & Confluence notifications** – tickets assigned to you or created by you,
  bookmarks and JQL queries, and an Activity feed with macOS notifications for new
  assignments, ticket progress, comments and wiki mentions. Read-only: nothing is ever
  changed in Jira or Confluence.
- **CarsonCurl** – a `▶` on every Spring or Quarkus endpoint and HTTP client in your
  code opens a ready-made request. Save requests in folders, switch environments taken
  from the project's config, and import or export Postman, Hoppscotch and OpenAPI.
- **Databases** – MySQL, MariaDB, PostgreSQL, Oracle, SQL Server, Redis and MongoDB per
  project and environment, with table editing and a console. Read-only by default.
- **Carson Notes** – Markdown notes in vaults that are compatible with Obsidian: Live
  Preview, `[[links]]`, tags, templates, daily notes and Mermaid.
- **Notes MCP for AI agents** – one switch gives Claude Code and Codex an MCP server and
  a skill (`carson-notes`), so they can search, read, create and update your notes.
- **Plugins** – add themes, file icons, run and debug commands, code checks and panels
  from GitHub, for example Java, Maven and Go
  ([all plugins](https://github.com/orgs/work-aio/repositories)).

It runs locally, keeps its data on your Mac and needs no Apple Developer account. Built
with [Tauri 2](https://tauri.app) (Rust) and a TypeScript/Vite frontend.

> **Platform:** only macOS is supported. The code uses macOS APIs (Trash, Keychain,
> `java_home`, Unix file system calls), so it does not build for Windows or Linux.

**Contents:** [Screenshots](#screenshots) · [Features](#features) · [Requirements](#requirements) ·
[Run locally](#run-locally) · [Build for macOS](#build-for-macos) · [First run](#first-run) ·
[Carson CLI](#carson-cli) · [Carson Notes](#carson-notes) ·
[Notifications](#notification-start-time) · [Known limits](#known-limits) · [License](#license)

## Screenshots

The projects, people and tickets in these pictures are made up.

**Carson CLI** – projects, an editor with a `▶` on every endpoint, and the history of the branch:

![Carson CLI with a Java controller in the editor and the commits of the branch](docs/images/carson-cli.png)

**Coding agents** – Claude Code in a tab. Images that it names are shown at the right; click one to enlarge it:

![Claude Code compares two pictures, which are shown small at the right of the terminal](docs/images/claude-code.png)

**Jira & Wiki** – the tickets assigned to you, with a read-only quick view:

![The list of assigned tickets with the description and comments of one](docs/images/jira-wiki.png)

**CarsonCurl** – a request made from the code, its answer, and the saved requests:

![A POST request with its JSON body and the answer 201 Created](docs/images/carson-curl.png)

**Carson Notes** – Live Preview with links, a callout, a Mermaid diagram and backlinks:

![A note with a flow chart and the list of notes that link to it](docs/images/carson-notes.png)

## Features

**Carson CLI** – the window the app starts with ([details](#carson-cli)):

- Spaces for your projects, with tabs for terminals and coding agents, an overview of
  running agents, and the past chats of Claude Code and Codex to go on with.
- A file tree and an editor with *go to declaration*, usages and search everywhere, as
  in IntelliJ, without an index to build.
- Changes, commits, branches, pull and merge requests, and the history of a branch.
- **DB** – MySQL, MariaDB, PostgreSQL, Oracle, SQL Server, Redis and MongoDB, read-only by
  default ([details](#databases)).
- **CarsonCurl** – run the HTTP endpoints of Spring and Quarkus code, keep requests, import
  and export Postman, Hoppscotch and OpenAPI ([details](#carsoncurl)).
- **Plugins** from GitHub: themes, file icons, run and debug commands, checks and panels
  ([details](#plugins), [all plugins](https://github.com/orgs/work-aio/repositories)).

**Jira & Wiki** – open with `Cmd+Shift+J`, **Window → Open Jira & Wiki** or the menu bar icon:

- **Assigned to me** – every ticket currently assigned to you (open ones by default, with
  an *All* switch), with search, status filter, sort, paging and a read-only quick view.
- **Created by me** and **Activity** – tickets you created, and a feed of events (new
  assignment, ticket progress, comments, wiki mentions) with unread badges.
- **Bookmarks** – nested folders holding Jira issues, JQL queries, Confluence pages and
  any web page. JQL bookmarks run on the Jira server.
- **Settings** – connections, the date and time from which new assignments are announced,
  which notification types are on, the check interval, *Run at login* and where tickets
  and wiki pages open (in the app or in the browser). The choice applies to clicking a
  system notification and to Activity entries; every ticket and Activity entry also has an
  *Open in browser* button. Wiki pages have no in-app reader, so the app setting shows
  them in Activity.

**Carson Notes** – open with `Cmd+Shift+N` ([details](#carson-notes)): vaults of Markdown
files, Live Preview, `[[links]]`, tags, templates, daily notes, Mermaid, and optional
access for AI agents.

## Requirements

To build and run from source:

| Tool | Version | Check | Install |
| --- | --- | --- | --- |
| macOS | Apple Silicon or Intel | | |
| Xcode Command Line Tools | | `xcode-select -p` | `xcode-select --install` |
| Node.js (with `npm`, `npx`) | **22.13+** or 24+ | `node -v` | [nodejs.org](https://nodejs.org), `brew install node` or nvm |
| Rust (`cargo`) | **1.85+** (edition 2024) | `cargo -V` | [rustup.rs](https://rustup.rs), then `rustup update` |

Vitest and jsdom refuse older versions of Node, so `npm run verify` fails on Node 20.

Optional, for some features:

- **Jira / Confluence** – an MCP endpoint and a personal token for each. The app talks to
  them through [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) (pinned to
  `0.17.2`), started with `npx` on demand; the first start downloads it. Node.js is
  therefore also needed on Macs that only run the built app.
- **DB panel** – a JDK, version 17 or newer, that includes `javac`. The app finds it with
  `/usr/libexec/java_home -v 17+`, or uses the JDK that comes with IntelliJ IDEA.
  `brew install openjdk@21` works, once it is linked as Homebrew explains.
- **Coding agents** – Claude Code, Codex, Gemini or OpenCode, installed and signed in as
  usual. The app offers those it finds.
- **Git accounts** – `glab` for GitLab, GitHub Desktop for GitHub.

## Run locally

```bash
git clone https://github.com/sackaboy/Work-AiO.git
cd Work-AiO
npm install
npm run tauri dev
```

`npm run tauri dev` starts Vite on `http://127.0.0.1:1420` and opens the app with hot
reload for the frontend. Changes to Rust code rebuild and restart the app; the first
build of the Rust part takes a few minutes.

> **The development build uses the same data as the installed app**
> (`~/Library/Application Support/net.carson.worknoti/`: settings, tokens, bookmarks,
> spaces, connections). Quit an installed Work-AiO before you start it, and back the
> folder up before you work on database migrations.

Other commands:

```bash
npm run verify    # typecheck + build, frontend tests, Rust fmt + tests, secret scan
npm test          # frontend tests in watch mode (Vitest)
cargo test --manifest-path src-tauri/Cargo.toml   # Rust tests only
```

Run `npm run verify` before every commit. Tests against real database servers are left
out by default; `src-tauri/tests/database_test.rs` says how to run them.

### Project layout

| Path | What it holds |
| --- | --- |
| `index.html`, `cli.html`, `notes.html` | The three windows: Jira & Wiki, Carson CLI, Carson Notes |
| `src/` | Frontend (TypeScript, no UI framework); `src/cli/` and `src/notes/` for those windows, tests in `__tests__` |
| `src-tauri/src/` | Rust backend: commands, Jira/Confluence sync, terminals, Git, databases, plugins, notes |
| `src-tauri/bridge/` | Java programs that talk to database drivers, compiled on the user's Mac |
| `src-tauri/migrations/` | SQLite schema, applied in order at start |
| `docs/plugins.md` | How to write a plugin |
| `docs/release-notes/` | Release notes per version |
| `plans/`, `docs/superpowers/` | Design plans of features |

## Build for macOS

```bash
npm install
npm run tauri build
```

This typechecks and builds the frontend, compiles Rust in release mode and writes:

- `src-tauri/target/release/bundle/macos/Work-AiO.app` – the app
- `src-tauri/target/release/bundle/dmg/Work-AiO_<version>_<arch>.dmg` – a disk image to hand out

The build runs on the chip of the Mac that builds it: `aarch64` on Apple Silicon, `x64`
on Intel. For one app that runs on both:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

It is then written to `src-tauri/target/universal-apple-darwin/release/bundle/`.

### Install

Drag `Work-AiO.app` into *Applications* (or open the `.dmg` and drag it there), then
start it from Launchpad or Finder. To try the build where it is:

```bash
open "src-tauri/target/release/bundle/macos/Work-AiO.app"
```

The app is **not signed or notarized**. On the Mac that built it, it opens as usual. On
another Mac, Gatekeeper says that it cannot be checked: right-click the app, choose
*Open* and confirm, or allow it in *System Settings → Privacy & Security*. Or remove the
quarantine flag once:

```bash
xattr -dr com.apple.quarantine /Applications/Work-AiO.app
```

### Release a new version

1. Raise the version in `package.json`, `src-tauri/Cargo.toml` and
   `src-tauri/tauri.conf.json` (all three must agree).
2. Add `docs/release-notes/<version>.md`.
3. `npm run verify`, then `npm run tauri build`.

### Troubleshooting

- **"could not find npx"** – an app started from Finder has a minimal PATH, so Work-AiO
  looks for `npx` in the usual places (Homebrew, nvm, Volta). Set `WORK_NOTI_NPX` to the
  full path of `npx` if yours is elsewhere.
- **No notifications** – allow them for Work-AiO in *System Settings → Notifications*.
  **Send test notification** and **Open notification settings** in Settings help to check.
- **"Database drivers need Java"** – install a JDK 17+ as above; a JRE without `javac`
  is not enough.
- **Rust build fails with "edition 2024"** – run `rustup update`.

## First run

1. Press `Cmd+Shift+J`, open **Settings → Connections** and enter your username, the MCP
   endpoint and a token for Jira (and Confluence if you want wiki mentions). Choose
   **Save connection**, then **Test connection**.
2. Optionally set the **Link URL** (for example `https://jira.example.com`) so that
   *Open in Jira* works. It is separate from the MCP endpoint.
3. Choose when new-assignment notifications should start, then **Save settings**.
4. In **Carson CLI**, press `＋` under *Spaces* to add a project or a folder of projects.

### Credentials

Tokens are stored in the app's SQLite database
(`~/Library/Application Support/net.carson.worknoti/work-noti.sqlite`), **not
encrypted**. Only your macOS account can read the file, but copies of it, such as
backups, contain the tokens too: do not share it. Tokens are never written to logs or
to Git, and the interface never shows a saved token again. They are handed to
`mcp-remote` through environment variables, not command-line arguments.

Earlier versions kept tokens in the Keychain. They are not taken over: after the update,
enter each token once more in **Settings → Connections**.

## Carson CLI

It opens when the app starts. If you closed it, click the Dock icon while no other window
is open, or choose **Open Carson CLI** from the menu bar icon or **Carson CLI** in the
sidebar of the Jira and wiki window.

- **Spaces** (left) – `＋` adds one project, or a folder whose git repositories are
  listed by themselves. Hover a space and choose `⋯` to rename it or take it off the
  list; files on disk are never touched. Search finds a project by name, with or
  without accents. 📌 keeps a project at the top. `⚙` next to *Pinned* lets you drag the
  pinned projects into another order; press it again, or `Esc`, when you are done.
  Right-click a project to open a terminal or an agent in it. A green dot marks the
  projects that have open tabs.
- **Agents** (left, next to Spaces) – every agent that is still running, in all
  projects, split into *Working* and *Idle*. Click one to go to it, or `×` to close it.
  An agent counts as working while it prints by itself. Agents that were open when the app
  was quit or went down come back as *Interrupted*, in the tabs of their projects. Click one
  to go on with its chat; nothing starts before that. Gemini and OpenCode begin a new chat.
- **Tabs** (middle) – every project has its own tabs, and nothing opens
  by itself. `＋` opens a terminal, or Claude
  Code, Codex, Gemini or OpenCode when they are installed. Closing the window keeps
  everything running; *Quit* stops it. A tab that still runs something asks before it
  closes. Click a tab with the wheel of the mouse to close it, too. Drag a tab to move it; `Esc` puts it back.
  When there are more tabs than fit, scroll them with the trackpad or the wheel of the mouse.
  Claude Code starts with `--dangerously-skip-permissions`: it runs commands and edits
  files without asking. *Claude Code (asks first)* starts it with its permission prompts;
  choose that for a project you do not trust.
  `Shift+Enter` starts a new line in Claude Code and Codex.
  Local images that an agent names on screen are shown small at the right of its terminal.
  Click one to enlarge it, and click again or press `Esc` to shrink it; `×` hides it.
- **AI Chat History** – past chats of the project with Claude Code and Codex, newest first.
  It is shown while no tab is open, and `＋` opens it as a tab. Click a chat to go on with
  it in a new tab, where Claude Code again does not ask before it acts. Chats started by
  scripts and archived Codex chats are left out. *Import chats…* copies chats with Claude
  Code from other projects on this computer into this one; the originals stay as they are.
  Right-click a chat with Claude Code to move it to the Trash, such as one imported by mistake.
- **Files** (right) – every file of the project, hidden ones included. Folders that hold
  nothing but the next one share a row, such as `com.example.app` in a Java project. Double-click a
  file to open it in a tab and edit it; `Cmd+S` saves. If another program, such as an
  agent, changed the file meanwhile, saving asks before it overwrites. To save all open
  files with changes every 5 seconds, turn that on in `⚙` → *Editor*.
  The file of the open tab is selected in the tree; `◎` turns that off and on.
  The field at the top finds files and folders by name (`orsi` finds `OrderServiceImpl`), or by
  path when there is a `/` in it. Double-click a result, or press `Enter` for the first one, to open
  the file or go to the folder in the tree. What is inside folders that git ignores is not found. Neither
  are empty folders or, in a project without git, empty files. Of a very large project the
  first 50,000 files and folders are searched, and the list says so.
  Right-click a folder to create a file or a folder in it, or next to the files to create it in the project. In a
  Java project the plugin for Java offers classes, packages and `package-info.java` there instead.
  Right-click a file or folder to copy, paste, rename or delete it, to read it from disk
  again, or to show it in Finder. Pasting never replaces a file, and *Delete* asks first
  and moves to the Trash.
- **Git** (right) – changes, branches and pull requests (merge requests on GitLab): switch,
  create, merge, fetch, pull, push, and check out a pull request. *Changes* lists the files that
  are not committed yet. Click one for a short look at its difference from the last commit, or
  double-click it to see the whole file in a tab, with added lines in green and removed ones in
  red; *Open file* there opens it to edit. Right-click one to discard its changes, to add it, its folder or all files of
  its kind to `.gitignore`, or to copy its path. *Discard Changes…* asks first and moves what is there to the Trash. *Commit* takes the ticked files as they are on disk; what else is staged stays staged. A merge is committed with
  what it brought and nothing else. A rebase that a pull began is continued or aborted here too.
  *History* lists the commits of the current branch by day. Click one to see its message and files
  below the list, or next to it when the right side is wide. Click a file to see what the commit
  changed in it, or double-click it (or use `⤢`) to see the whole file in a tab. Tags are yellow, and *Not pushed* marks
  commits that no remote has, as of the last fetch or push. In front are the author and everyone
  in `Co-Authored-By`. For a project on GitHub their pictures come from GitHub, which is asked
  with the email addresses in the commits; elsewhere the first letters of the name are shown.

- **DB** (right) – databases, see [below](#databases).
- **Curl** (right) – HTTP requests that you keep, see [below](#carsoncurl).

The buttons at the top right switch between these four, and those that [plugins](#plugins) add; the
active one hides the side. `⚙` next to them opens the settings of Carson CLI.

**Account** in Git chooses who signs in to the server. *Automatic* takes `glab` for
GitLab, also self-hosted, and GitHub Desktop for GitHub. Carson CLI stores no token of
its own: `glab` answers from its configuration, and GitHub Desktop keeps its accounts in
the Keychain, so macOS asks before they are read.

Drag the inner edge of the left list or of the right side to resize it; double-click the edge
to go back to the default width.

| In a terminal | |
| --- | --- |
| `Cmd+C` / `Cmd+V` | Copy the selection / paste text or an image |
| `Cmd+W` | Close the tab; it asks first when something still runs |
| `Shift` twice | Search everywhere, see below |
| `Cmd+Click` | Open the file or the class under the pointer in a tab, at its line, show the image, or open a web address in the default browser |
| `Option+Click` | Move the cursor to where you click |
| `Option+←` / `Option+→` | Move by word |
| `Cmd+←` / `Cmd+→` | Go to the start / end of the line |

Finding things in the chosen project works like in IntelliJ:

| Anywhere in the window | |
| --- | --- |
| `Shift` twice | Search classes, files and methods by name; `OrSeIm` finds `OrderServiceImpl`, `App.ts:20` opens line 20; `/{}/cancel`, `POST /orders` or a pasted address finds endpoints of Spring controllers |
| `Cmd+Shift+F` | Find text in all files, with case, whole words, regular expressions and file masks |

| In an open file | |
| --- | --- |
| `Cmd+Click` / `Cmd+B` | Go to the declaration; on the declaration itself, show implementations and usages |
| `Cmd+Option+Click` / `Cmd+Option+B` | Go to the implementations |
| `Option+F7` | Show the usages |
| `Cmd+F8`, or click left of the line numbers | Set or remove a breakpoint, in files that the debugger of a plugin can stop in |
| `F3` | Set or remove a bookmark in this line; `Cmd+F3` lists those of the project |
| `Ctrl+Option+Q`, or *Docs* | Show the doc comments of Java as they are meant to be read, or as they are written |
| Right-click left of the code | All of these, *Annotate with Git Blame*, *Collapse all* and *Expand all* |
| Right-click selected code | *Send to* an agent that is open in the project: shows its tab and types in the file and lines, such as `src/App.ts:3-7`. Also *Cut*, *Copy* and *Paste* |

Right-click a tab to close all code tabs, or all but that one. Terminals and agents stay open.

`Cmd+[` goes back to where you were before, also in another file or project, and `Cmd+]` forward again.
In the editor they no longer change the indentation; `Tab` and `Shift+Tab` do that.

**Authors** – behind each function and class is who wrote most of its lines, as git tells, with `+1` for each other
author and `*` when something is not committed yet. Turn it off in `⚙` → *Editor*. *Annotate with Git Blame* shows date and
author of every line; point at one to see its commit.

**Interfaces** – behind an interface of Java or TypeScript, and behind each method of one of Java, is how often it is used
and implemented. Click that, or the green `I` next to the line numbers, to go there. It counts what `Option+F7` lists: git
finds names, so a method of another class with the same name counts as well.

**Doc comments** – HTML in `/** … */` and Markdown after `///` are shown as text with lists, links and tables. For the
code of libraries that is on from the start. Double-click one to see how it is written, and to edit it.

Breakpoints and bookmarks move along with the code while you edit it here. When another program changes a file that is not open,
they stay at their lines. The boxes with `−` and `+` collapse and expand functions, classes and, in Go, structs and interfaces.

There is no index and nothing to install: git searches the files, and imports, packages
and declared types tell which declaration is meant. When that is not certain, you choose
from a list. Classes of libraries and the JDK are not part of the project, so only their
usages are shown, unless a plugin such as the one for Java opens their code.

In Java, TypeScript and JavaScript, a variable or parameter leads to the declaration that is in effect there, and its usages are
only those that mean it. With the plugin for Java, its compiler tells where every other name of a `.java` file is declared.

A pasted image is saved to a temporary file and its path is typed in, which is how
Claude Code and Codex take images.

Terminals start your login shell, so your profile, PATH and aliases apply. Only the
Carson CLI window can run programs; the other window, which shows text from Jira and
the wiki, cannot.

### CarsonCurl

CarsonCurl is a [plugin](#plugins) that comes with the app and is on. Open a `.java` or `.kt` file with HTTP annotations, and each of them has a `▶`. It opens the request in a
CarsonCurl tab; nothing is sent before you press *Send* (`Cmd+Enter`).

- **Controllers** of Spring (`@GetMapping`, `@RequestMapping`…) and Quarkus (`@GET`, `@Path`…) are called at
  `http://localhost:8080`, with the paths of the class and the method put together.
- **Clients** are those with `@FeignClient`, `@RegisterRestClient` or `@HttpExchange`. Their address comes from the
  `application` and `bootstrap` files of the project (`.yml`, `.yaml`, `.properties`): choose one of the profiles
  as the environment. The last choice is kept, unless it is production. When only production has an address, nothing
  is chosen, and nothing can be sent before you do. Paths and headers that take their value from these files change
  with the environment, but not over what you typed.

Parameters, headers and the JSON body are filled in from the parameters of the method and the fields of its types,
with the names that Jackson gives them. Those that can be left out are not ticked. Types of libraries are not part of
the project; the tab names them. `{id}` in an address has to be filled in under *Params*.

`＋` → *Sample variables* opens a tab where you keep values for names, such as `userId` = `42`, for all projects. The next
time you press `▶`, they fill in the variables of the address, parameters, headers, cookies, form fields and fields of
the JSON body that have the same name, and what they fill in is ticked. Capitals, `_` and `-` make no difference, so
`userId`, `user_id` and `User-Id` are one variable. They come before the default values and examples in the code, but not
before a header that the code or the settings of the project give. A value that does not fit the type of a field in the
body, such as `abc` for a number, is not used there. Saved and imported requests do not change. The values are stored on
this Mac as you write them.

*Save* (`Cmd+S`) keeps a request in the **Curl** list on the right, which is the same in all projects. Right-click a
folder or a request there to add a folder in it, or to rename, move or delete it; what is in a deleted folder moves up.
Requests are stored on this Mac as you write them, tokens in headers included, also those that the settings of the
project give to its other environments. The search field above the list finds requests by their name, their address and
the names of their folders.

*History* next to *Saved* lists what you sent, the last one first, with the status of the answer. Click one to open it
again as it was sent, in a tab where you can change, send or save it; the search field finds it by its address.
Right-click one to delete it or to clear the history. The last 500 are stored on this Mac with their headers and bodies,
tokens included, but without the answers.

A request that was made with `▶` remembers its method in the code, also after it is saved: `ƒ OrderController.cancel()`
in its tab goes there, and so does *Go to code* in the menu of the list, where such requests have an `ƒ`. The tab of the
file is used when there is one. Requests that you write or import, and those saved before this was added, have no `ƒ`.
When requests are saved for a method, `▶` asks whether to open one of them or a new one.

`＋` → *Import…* reads a file of Hoppscotch (JSON), Postman (Collection v2.0 and v2.1) or OpenAPI 3.0 and 3.1 (JSON and
YAML) into a new folder. Variables that have a value in the file are filled in; the others become `{name}` in an address,
and a header with one is not ticked. The servers of OpenAPI become environments. Scripts, GraphQL, bodies with files and
sign-in other than Bearer, Basic and API key are left out, and a message says so. Importing a file again adds it again.

*Export all…* in the same menu, and *Export…* in the menu of a folder or a request, write what is saved to a file of
Hoppscotch, Postman (v2.1) or OpenAPI 3.1 (JSON or YAML). Sign-in values (`Authorization`, cookies, tokens, keys) in
headers, parameters and variables are left empty unless you tick *Include sign-in values*; bodies and addresses are
written as they are. Only OpenAPI keeps the environments, but it has one request for each method and path, no value for
`Authorization`, and tags such as `Shop / Orders` in place of nested folders. Files never say which code a request is from.

Redirects are shown, not followed. Files cannot be sent, and only the first 5 MB of an answer are shown.

### Databases

*Drivers* lists the drivers for MySQL (also Aurora), MariaDB, PostgreSQL, Oracle, SQL Server,
Redis and MongoDB. *Download* gets one from Maven Central, where its maker publishes it, in a fixed
version; a file whose SHA-256 is not the expected one is deleted.

`＋` adds a **DB group**: one database, with its kind and a description. In it, add a
connection for each **environment**, such as dev, staging or production. Click a group to
fold it; drag groups, or the connections in a group, into another order. A group belongs to
the project unless *Show in all projects* is ticked.

Click a connection to see its schemas, tables, columns and indexes. Double-click a table for
its rows, 500 at a time, with *WHERE*, *ORDER BY*, the DDL (MySQL and MariaDB) and an export
of the page as CSV. `❯_` opens a console: `Cmd+Enter` runs the selection or the statement at
the cursor.

The bottom of a table or a console lists the statements that ran in it, with their time and
what came of them, also when they failed. Values that you submit in a table are written out.

Right-click a table and choose *View details* for its comment, engine and size, and for its
columns, keys, foreign keys, indexes, checks, triggers and grants. Click one of them for its
properties. Oracle and SQL Server show only columns and indexes.

At the top right, below the tabs, both name the server, whether data can be changed, and the
database with its environment, which is red when changes are possible.

Right-click the tab of a table or a console and choose *Pin tab in all projects*: it then
comes first in every project until you unpin or close it. Unpinned, it goes back to the
project it was opened in. Like all tabs, pinned ones are closed when you quit.

**Read-only** is on for every new connection: one statement that reads is let through at a
time, the server is asked to refuse changes, and every statement is rolled back. Untick it in
*Edit…* to change data; the name of the environment turns red then. Oracle and SQL Server can
only be read.

- **Rows** – double-click a cell to edit it, right-click for *Set to NULL* and *Delete row*,
  `＋ Row` adds one. *Submit* shows the statements and then writes all changes, or none when one
  fails; *Revert* drops them. A row is found by its primary key, or else by a unique index
  without NULL; a table that has neither can only be viewed, and so can a table without
  transactions, such as one of MyISAM. When somebody else changed a value meanwhile, nothing is
  written. Values that are only shown in part, which are texts of more than 10,000 characters
  and binary ones of more than 32 bytes, cannot be edited.
- **Console** – changes stay in a transaction until *Commit* or *Rollback*, which can only be
  used when the server says that something changed, or keeps rows locked. `UPDATE` and
  `DELETE` without `WHERE`, `DROP` and `TRUNCATE` ask first. MySQL and MariaDB commit statements
  such as `ALTER TABLE` by themselves, together with everything that waits and also when the
  statement fails. `USE` and `SET search_path` change the database or schema that is chosen above.

Changing a connection starts its open tabs anew, so a tab never writes to another server than
the one it names. Changes that are not submitted or committed are lost when you quit.

**Redis** – *All keys* under a database lists its keys with their type, how long they last, their
size and the start of a text. They are read with `SCAN`, which does not hold up the server, and
*MATCH* takes a pattern such as `user:*`; when few keys match, a page can be short although there
are more. Double-click a key for what is in it. Bytes that are no text are shown as `\xac`, and can
be typed like that between double quotes in a console, which runs one command per line. A cluster
is seen one node at a time.

**MongoDB** – a collection shows its documents with a column for each field; a field that a
document does not have is empty, and `NULL` is null. *FIND* and *SORT* take documents such as
`{status: "NEW"}` and `{_id: -1}`. A console takes statements like those of mongosh, such as
`db.orders.find({status: "NEW"}).limit(5)`. It is not JavaScript: Work-AiO knows the usual methods to
read, insert, update and delete, and tells which when it does not know one. Set `authSource` in
the parameters when the user is kept in another database. Addresses with `mongodb+srv` do not work.

In both, data is changed in a console only, at once and without *Commit*. What could delete or
change everything asks first. When the connection is read-only, only commands that read are run.

*Read-only* protects against mistakes, not against somebody who wants to get around it. For a
production database, connect with a user that may only read.

In an exported CSV file, text that a spreadsheet would run as a formula gets a `'` in front.

Passwords are kept in the app's own database, which only your account can read; they are
**not encrypted**. Each open connection runs its driver in a Java process of its own.

The tests against real servers are left out by default; `src-tauri/tests/database_test.rs`
says how to run them.

### Code style

`⚙` → *Code Style* says how code is laid out: the indent, the continuation indent, the tab size and whether tabs are
used, for each language. *Google Style* is the default, the one that Google published for IntelliJ. *Import…* adds
another one from a file that IntelliJ exports (*Settings → Editor → Code Style → ⚙ → Export → IntelliJ IDEA code style
XML*) or from `.idea/codeStyles/Project.xml`.

- **Tab, Shift+Tab and Enter** go by `.editorconfig`, else by what the file has, else by files like it in the project,
  else by the style. Turn off *While typing, follow the indentation…* to leave out the two in the middle.
- **Reformat file** (`⌥⌘L`, or in the menu of a tab) goes by `.editorconfig` and the style, with all that is in the
  imported file. It is an edit that you can undo, and that is not saved yet. It needs IntelliJ IDEA in *Applications*,
  which works on a copy, takes a few seconds, and keeps what it needs in `~/Library/Caches/net.carson.worknoti/intellij`.

### Plugins

`⚙` at the top right opens the settings of Carson CLI, with a menu on the left: *Plugins*, *Appearance* for the theme
and the file icons, *Editor*, *Code Style*, and *Checks*. *Plugins → Installed* lists the plugins and turns them on and off. What a plugin adds is gone while
it is off: *Curl*, the one that comes with the app, then has no list, no `▶` and no tabs, and keeps your requests.

Others are installed from GitHub. *Plugins → Marketplace* suggests some: themes, Java, Maven and Go. The full list of plugins is at
[github.com/orgs/work-aio/repositories](https://github.com/orgs/work-aio/repositories). For any other, enter `github.com/owner/repo`, or `github.com/owner/repo@v1.2.0` for a certain
version. A plugin can add themes, file icons, commands to run or debug code, checks that mark problems in it, and
panels. Before it is installed you see its version and every program that it can start. These programs can do
whatever you can, so install only what you trust. The app starts nothing else of a plugin, and nothing at all while
installing it. The page of a panel has no access to the app and can neither load nor send anything over the network, but
it can start the commands of its plugin, and it can make this Mac connect to a server whose name it chooses.

*Update…* shows a new version in the same way. The app remembers the commit of each version, and refuses one that
its author changed later. *Remove…* also deletes what the panels of the plugin saved.

Commands are in the menus of projects, files, tabs and selected code, and run in a tab. Debuggers run there too,
and stop at the breakpoints of the editor. *Check file* in the menu of a tab marks the problems that a plugin finds.
To check files whenever they are saved, turn that on in `⚙` → *Checks* for each project: a check can run code of the project.

A plugin can also have a *service*, as the one for Java has: a program that marks problems and suggests how to go on while you
type, without saving. It starts when you open one of its files, there is one for all projects together, and it ends when it was not used for
2 minutes.

[docs/plugins.md](docs/plugins.md) tells how to write a plugin.

## Carson Notes

Press `Cmd+Shift+N`, or choose **Open Carson Notes** in the Window menu or from the menu bar
icon, or **Carson Notes** in the sidebar of the Jira and wiki window.

A **vault** is a folder with Markdown files. There is no format of its own, so other programs can
use the same files. The name at the top left lists the vaults:

- *Create vault…* makes a folder in `~/Carson Notes`, or where you choose.
- *Open folder as vault…* uses a folder as it is, such as a vault of Obsidian. Both programs then
  work on the same files.
- *Import from Obsidian…* finds the vaults that Obsidian knows and copies those you tick to
  `~/Carson Notes`. The originals are only read, and the copies are not kept in step with them.
  Hidden files are left out, and so are links to other places and the settings of plugins, which
  can hold keys.
- *Take … off the list* leaves the files where they are.

What you type is saved by itself. When another program changed or removed the note meanwhile, you
choose which text to keep. A note can have up to 2 MB. *Delete* moves to the Trash. Drag a note or a folder in the tree to move it; links that
would no longer lead there are changed in all notes.

**Live Preview** shows formatting while you write, and its signs where the cursor is. **Reading** and
**Source** show only the one or the other. All know `[[links]]` with headings, blocks and other names,
`![[embeds]]` of notes and pictures, tags, properties, callouts, tables, tasks, highlights, footnotes
and Mermaid diagrams. Type `[[` or `#` for suggestions. A link to a note that is not there makes it.
Markup such as HTML is shown as text. Pictures from the web are loaded when a note is shown, as Obsidian
does, so their server sees that; mind this with notes that others or an AI wrote.

| Anywhere in the window | |
| --- | --- |
| `Cmd+O` | Go to a note by its name, with or without accents, or make it |
| `Cmd+P` | All commands, such as *Insert template* |
| `Cmd+Shift+F` | Search in all notes: all words must occur; also `"exact words"`, `-without`, `tag:name`, `path:folder` and `file:name` |
| `Cmd+N` / `Cmd+W` | New note / close the tab |
| `Cmd+E` | Switch between Live Preview and Reading |

*Today* opens the note of the day, in the folder `Daily`. Templates are the notes in the folder
`Templates`, where `{{title}}`, `{{date}}`, `{{time}}` and `{{date:DD/MM/YYYY}}` are filled in. A vault
that has its own settings for both from Obsidian keeps them.

Not supported: plugins of Obsidian, Canvas, Bases, formulas and Dataview queries, which are shown as
they are written. Links in the file system that are in a vault are not followed.

### AI access

It is off until you turn it on under `⚙`. Claude Code and Codex, when they are installed, then get an
MCP server and a skill, both called `carson-notes`; start a new session to use them. They can list,
search, read, create and change the notes of **all vaults** in Work-AiO, but not delete or rename them.
What they read goes to the company behind them. A change is refused when the note is no longer the
one that was read.

The server is the app itself, started by the agent as `work-noti notes-mcp`. It opens no port and also
works while Work-AiO is closed. Turning access off ends it at once, also for sessions that are running,
and takes the server and the skill away. A server or a skill of that name that you made yourself is
never replaced. When you move the app, turn access off and on again.

## Notification start time

*Notify about new assignments from* decides which assignments can notify you:

- The time is entered in your local timezone (shown next to the field), stored as UTC
  and shown back in local time after a restart.
- It is compared with **when the assignment happened** in Jira's history, not the
  ticket's creation or last-updated time. A ticket created last week and assigned to
  you at 10:00 today counts as a new assignment; one created today but assigned before
  the start time does not.
- It only affects *New assignment* notifications. The *Assigned to me* list always
  shows everything currently assigned to you. Other event types are followed from the
  moment you turn them on.
- A start time in the past runs a history lookup right after saving. Everything found
  is added to Activity and announced with **one** summary notification. Moving the start
  earlier scans the extra period without repeating events already handled; moving it
  later keeps Activity but drops unsent older notifications.
- A start time in the future is *scheduled*: nothing is sent before it.

### Limits of the history lookup

History comes from Jira's changelog via the MCP server. If the server cannot provide it,
Settings says *Historical assignments unavailable*. The app then only watches for tickets
that newly appear as assigned to you after the first successful sync, and it does not
claim to have scanned the past. The first sync of any source only records a starting
point and never notifies about everything that already exists.

Wiki mentions are found with the Confluence query `mention = "<username>"`; the date used
is the page's last modification, so editing a page that already mentions you can notify
again.

## Offline, background and quitting

- Tickets stay on screen if a refresh fails and the error is shown with *Retry*.
  Bookmarks and Activity are stored locally and always available.
- The app checks every 5 minutes by default (1–60 in Settings). **Refresh** syncs now.
- Closing the window hides it; syncing continues from the menu bar (*Open*, *Refresh now*,
  *Quit*). **Quit** stops the scheduler and the helper processes.
- *Run at login* is off until you enable it.
- If a notification cannot be shown (for example macOS permission is denied) the event
  still appears in Activity. Use **Send test notification** and **Open notification
  settings** in Settings to check.

## Updating from Carson

Until version 0.1.0 the app was called Carson. Your data stays where it is, but macOS and the agents
still point to `Carson.app`:

1. In Carson, turn off *Run at login* and, if you use it, **AI access**. Then quit it.
2. Put `Work-AiO.app` into *Applications*, delete `Carson.app` and turn both on again in Work-AiO.

## Known limits

- A crash in the instant between macOS showing a notification and the app recording it
  can show that one notification twice; there is no shared transaction between the two.
- Search and filters on ticket lists apply to the tickets already loaded; use a JQL
  bookmark to search the server.
- Quick view shows the description and the comments the server returns; some servers
  return less.

## License

Copyright (C) 2026 Văn Hạnh

Work-AiO is free software: you can redistribute it and/or modify it under the terms of
the [GNU General Public License, version 3](LICENSE), as published by the Free Software
Foundation. It is distributed in the hope that it will be useful, but **without any
warranty**; see the license for details.
