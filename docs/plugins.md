# Writing a plugin for Work-AiO

A plugin is a repository on GitHub with a file `plugin.json` at its top. It says what the plugin adds to
Carson CLI; the app draws it and runs the programs. No code of a plugin runs in the window of the app.

## Publishing

1. Push the repository to GitHub.
2. Tag a version, such as `v1.0.0`, and push the tag: `git tag v1.0.0 && git push origin v1.0.0`.

Users then install `github.com/owner/repo`, which takes the newest version, or
`github.com/owner/repo@v1.0.0`. Versions such as `v2.0.0-rc.1` are only taken when they are named.
Never move a tag: the app remembers the commit of each version and refuses another one.

Nothing in the repository is run when it is installed. It cannot have symbolic links, submodules are left
out, and it can have 2,000 files and 20 MB at most.

## plugin.json

```json
{
  "api": 1,
  "name": "Go",
  "description": "Runs, debugs and checks Go code.",
  "commands": [
    { "id": "run", "title": "Go: Run", "kind": "run", "run": ["go", "run", "${file}"] },
    { "id": "debug", "title": "Go: Debug", "kind": "debug", "run": ["dlv", "debug", "${project}"] }
  ],
  "menus": [
    { "in": "file", "command": "run", "files": ["*.go"] },
    { "in": "project", "command": "debug" }
  ],
  "checks": [
    {
      "id": "vet",
      "title": "Go vet",
      "files": ["*.go"],
      "run": ["go", "vet", "./..."],
      "pattern": "^(?:vet: )?(?<file>[^:]+\\.go):(?<line>\\d+):(?<column>\\d+): (?<message>.+)$"
    }
  ]
}
```

`api`, `name` and `run` of each command are required, and so is what is listed below without *optional*. A
field that is not known is an error. When something is wrong, the app says what, and installs nothing.

Files are named by their whole name, such as `go.mod`, or by their ending, such as `*.go`. An `id` has small
letters, digits and `-`.

### commands

`run` is the program and its arguments. No shell reads them, so `|`, `*` or `$HOME` mean nothing; put a script
in the plugin when you need those. These are filled in:

| | |
| --- | --- |
| `${project}` | The folder of the project, where the program also starts |
| `${file}` | The file that the menu was opened for |
| `${line}` | The first selected line, only from the menu of selected code |
| `${input}` | What a panel sends along with `open`. Empty in menus. It cannot be the program itself |
| `${breakpoints}` | The file with the breakpoints of the project, see [breakpoints](#breakpoints). Not in checks |
| `${plugin}` | The folder of the plugin, such as in `${plugin}/scripts/test.sh` |

`kind` is `run`, `debug` or `task`, and only changes the icon. All of them run in a terminal tab with the profile
of the user, so a debugger such as `dlv` or `jdb` can be used there.

### menus

`in` is where the command is offered: `project` (right click on a project, and `＋`), `file` (right click in
Files), `tab` (right click on the tab of a file) or `code` (right click on selected code). `files` is optional.

### checks

A check runs in the background for the files in `files`, from *Check file* in the menu of a tab, or when a file
is saved, if the user turned that on for the project. It reads the file from disk.

`pattern` is a [regular expression](https://docs.rs/regex/latest/regex/#syntax) for one line of what the program
prints. It needs the groups `line` and `message`; `file`, `column` and `severity` (`warning…`, `info…`, `note…`,
else it is an error) are optional. Problems of other files are left out. When the program fails and no line fits,
the user sees what it printed. It is stopped after 2 minutes.

Checks and the commands of panels get the PATH of the user's terminal, but not other variables of the profile.

### sources

```json
"sources": [{ "command": "find-source", "files": ["*.go"] }]
```

Finds code that is not in the project. When the user goes to the declaration of a name in one of these files, and the
project does not surely have it, the command runs in the background and reads one line of JSON:
`{ "name", "line", "qualifier", "path", "text", "key" }`. `path` and `text` are the file and what is on screen, or
`key` is the code that an earlier answer opened. It prints `{ "title", "key", "line", "text" }`, which is opened in a
tab that cannot be edited, or nothing when it does not know the name. With another exit code than 0 the user sees what
it wrote to its error output. The command cannot use `${file}` or `${line}`.

### service

```json
"service": {
  "title": "Go code",
  "run": ["${plugin}/bin/serve"],
  "files": ["*.go"],
  "gives": ["problems", "completions", "source"]
}
```

A program that keeps running, for answers that have to come at once. There is one for all projects, so only `${plugin}` can be
used in `run`, and it starts in the folder of the plugin. It is started by the first question about one of its `files`, and stopped when there was none for
2 minutes, when it does not answer within 2 minutes, when the plugin is turned off, or when the app quits. It has to end when its input ends.

Files are not only opened in projects that the user trusts. So a service must not run code of a project, such as its
build, before the user allowed that, for example in a panel of the plugin.

It reads one question in each line, as JSON, and writes one answer in each line. The order does not matter. Other lines that
it prints are left out, and what it prints as an error is shown when it ends by itself.

```json
{"id": 7, "do": "problems", "project": "/Users/me/shop", "path": "/Users/me/shop/src/a.go", "text": "package …"}
{"id": 7, "result": {"problems": []}}
{"id": 8, "error": "This needs Go 1.21"}
```

`text` is the file as it is on screen, which need not be saved. Each question can also be answered with the result `null`, when there is
nothing to say or a newer question about the same file has come.

| `do` | Is asked | Also gets | Result |
| --- | --- | --- | --- |
| `problems` | 0.3 seconds after the last key, and when a file is opened | | `{ "problems": [{ "line", "column", "severity", "message" }] }`. `severity` is `error`, `warning` or `info`. With `"again": 2000` it is asked again after so many milliseconds, for what is not known yet |
| `completions` | While a name is typed, and after `.` and `::` | `offset`, the place of the cursor in `text` | `{ "from", "items", "more" }`, see below |
| `source` | When the user goes to a declaration | What [sources](#sources) get, with `column` and `places` | What these print, as an object, or a place in the project, see below |

When a question has `"places": true`, `source` can also answer with `{ "place", "line", "column" }`: the whole path of a file in the project, and where in it
the name is declared. It counts more than what the app finds by searching. When that has a good guess, it is only waited for 2 seconds. `line` and `column` count from 1.
Versions up to 0.4.0 do not ask for places, and need `null` for what is in the project.

`from` is where the word starts that is completed. An item has a `label` and a `kind`: `class`, `interface`, `annotation`, `enum`, `method`, `property`,
`variable`, `namespace`, `keyword` or `snippet`. These are optional: `detail`, `boost` from -99 to 99, `template`, which is put in instead of the label and has
places to fill in such as `${name}`, and `edits`, a list of `{ "from", "insert" }` for what is put in before the cursor, such as an import. With
`"more": true` it is asked again after each letter. Places count as in JavaScript, and a line end is one letter.

### breakpoints

```json
"breakpoints": ["*.go"]
```

Lets the user set breakpoints in these files. The app writes them to the file that `${breakpoints}` stands for in commands: in each
line the number of the line, a tab, and the whole path. It is not there without breakpoints, and can have files of
other languages. It is replaced with each change, so a debugger that already runs can look at it again.

### new

```json
"new": {
  "projects": ["go.mod"],
  "items": [
    { "title": "Go File", "icon": "icons/go.svg", "file": "${name}.go", "text": "package main\n" },
    { "title": "Folder" }
  ]
}
```

What the menu of a folder in Files offers in place of *New File…* and *New Folder…*, and also a right click next to the files. It
counts for a folder when one of the files in `projects` is in it, or in a folder above it in the project. Needs Work-AiO 0.5.2;
earlier versions refuse a plugin with this field.

- `title` is what the menu shows, `icon` an SVG file as in [icons](#icons). The icon is *optional*, and so is all that follows.
- `file` is the name of the new file, where `${name}` is what the user enters. Without `${name}` nothing is asked. Without `file`
  a folder is created.
- `text` is what is in the file, 10,000 characters at most. `${package}` is the package of the folder, such as `com.example`. Folders are
  packages below `src/…/java`, `kotlin`, `scala` or `groovy`. Elsewhere, and right in these folders, the line with `${package}` is left out,
  with an empty one after it. A file without `${name}` that names its package cannot be chosen there.
- With `"packages": true`, dots in the name stand for folders, where folders are packages: `order.Shop` creates `Shop` in the
  folder `order`. The name of a file then has to be one that a class can have.

Nothing is replaced: when there is such a file already, the user sees that.

### themes

```json
"themes": [{ "name": "Forest", "ui": { "bg": "#101a14" }, "editor": { "keyword": "#7fd1a0" }, "terminal": { "red": "#ff6b81" } }]
```

Colors are `#rgb`, `#rrggbb` or `#rrggbbaa`. What is left out stays as it is.

- `ui`: `bg`, `panel`, `raised`, `border`, `text`, `muted`, `accent`, `danger`, `file` (names of files), `folder`
  (icons of folders), `hover` (rows and tabs under the mouse), `field` (the search field and the tabs on the left)
- `editor`: `keyword`, `name`, `function`, `constant`, `text`, `type`, `operator`, `comment`, `string`, `invalid`
- `terminal`: `background`, `foreground`, `cursor`, `cursorAccent`, `selectionBackground`, the eight colors `black`
  to `white`, and `brightBlack` to `brightWhite`

Themes are for Carson CLI and have to be dark: some parts of the window keep their color.

### icons

```json
"icons": { "*.go": "icons/go.svg", "go.mod": "icons/mod.svg" }
```

SVG files of 64 KB at most, shown at 16 × 16.

### panels

```json
"panels": [{ "id": "main", "title": "Go", "page": "panel/index.html" }]
```

A panel gets a button at the top right, behind those of the app, or before *Files* with `"first": true`. Its page is in a frame of its own: it can load scripts, styles, pictures
and fonts of the plugin, but it can load nothing from the network, and has no storage and no access to the app. File names in the plugin that
a page loads can have letters, digits, `.`, `_` and `-`. It asks for things with messages:

```js
let last = 0;
const waiting = new Map();
addEventListener("message", ({ data }) => {
  if (data.event === "project") return; // The user chose another project: data.project.name, or null.
  const { resolve, reject } = waiting.get(data.id);
  waiting.delete(data.id);
  if ("error" in data) reject(new Error(data.error));
  else resolve(data.result);
});
const ask = (method, params) =>
  new Promise((resolve, reject) => {
    waiting.set((last += 1), { resolve, reject });
    parent.postMessage({ id: last, method, params }, "*");
  });

const { code, output, error } = await ask("run", { command: "list", input: "text for the program" });
```

| Method | |
| --- | --- |
| `project` | `{ name }` of the project on screen, or null |
| `run` with `command`, `input` | Runs one of the `commands` in the project, in the background, and gives it `input` to read. It cannot use `${file}` or `${line}`. Stopped after 2 minutes |
| `get` with `key` | What was saved under this key, or null |
| `open` with `command`, `input` | Runs one of the `commands` in a tab of the project, as a menu does. `input` is a text for `${input}`. It cannot use `${file}` or `${line}`. Answers when the tab is open, not when the command has ended |
| `set` with `key`, `value` | Saves a text of 1 MB at most; null removes it. Not encrypted, and gone when the plugin is removed |

A panel that needs the network, such as one that sends requests, does that with a command.

The page has to stay where it is: when it loads another one, or itself again, the app closes it. `Cmd+W` and
`Cmd+Shift+F` belong to the window and do not reach the page.
