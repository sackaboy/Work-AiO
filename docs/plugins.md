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
