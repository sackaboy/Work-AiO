import { errorMessage } from "../../api";
import type { CliApi, Target } from "../api";
import { openMenu } from "../menu";
import type { BuiltInPlugin } from "../plugins/registry";
import { sameTarget } from "../spaces";
import type { TerminalPane } from "../terminal";
import type { CodeSource, CurlRequest, SavedCurl, SentRequest } from "./api";
import { codeName, createCurlPane, type CurlPane, emptyRequest, withPaths } from "./pane";
import { createCurlPanel } from "./panel";
import { type RunChoice, runButtons } from "./runButtons";
import { createSamplesPane } from "./samples";

/** The `place` of the tab with the sample variables. */
export const SAMPLES = "curl:samples";

/** A tab as far as CarsonCurl has to know it. */
interface CurlTab {
  id: number;
  /** Tells requests apart. */
  place?: string;
  pane: Partial<Pick<CurlPane, "offer" | "rename">> & Pick<CurlPane, "focus">;
}

/** What CarsonCurl needs of the window. */
export interface CurlHost {
  /** For menus and dialogs. */
  element: HTMLElement;
  selected(): Target | null;
  select(target: Target): void;
  isListed(target: Target): boolean;
  /** The file on screen. */
  currentPath(): string | null;
  /** The text of a file as its tab shows it, or null when it is not open. */
  openText(target: Target, path: string): string | null;
  openFile(path: string, line?: number): void;
  /** The tabs that a project shows, or those of all projects. */
  tabs(target?: Target): CurlTab[];
  addTab(target: Target, create: (setTitle: (title: string | null) => void) => TerminalPane & CurlTab["pane"]): CurlTab;
  selectTab(id: number): void;
  /** Shows the list of requests, unless the right side is closed. */
  showPanel(): void;
  /** Shows what went wrong. With null, the last message is gone the next time the window is drawn. */
  report(message: string | null): void;
}

interface Start {
  id: number | null;
  name: string;
  request: CurlRequest;
  notes: string[];
  /** It comes from the history. */
  sent?: boolean;
}

export function createCurlPlugin(api: CliApi, host: CurlHost): BuiltInPlugin {
  let lastNew = 0;

  const panel = createCurlPanel(api, host.element, {
    open: ({ id, name, request }) => openCurl(host.selected(), `curl:${id}`, { id, name, request, notes: [] }),
    create: () => newRequest(host.selected()),
    openSamples,
    openCode: (source) => void openCode(source),
    openSent: (sent) => void openSent(sent),
    renamed(id, name) {
      for (const tab of host.tabs()) if (tab.place === `curl:${id}`) tab.pane.rename?.(name);
    },
  });

  /** Opens a request in a tab, unless it is open already. `place` tells requests apart. */
  function openCurl(target: Target | null, place: string, start: Start): void {
    if (!target) {
      host.report("Choose a project first: its tabs are where requests open.");
      return;
    }
    host.report(null);
    const found = host.tabs(target).find((tab) => tab.place === place);
    if (found) {
      host.selectTab(found.id);
      if (start.id === null && !start.sent) found.pane.offer?.(start);
      return;
    }
    const tab = host.addTab(target, (setTitle) =>
      createCurlPane(api, host.element, start, setTitle, (id) => {
        tab.place = `curl:${id}`;
        void panel.refresh();
      }, (problem) => {
        if (problem !== null) host.report(`This request is not in the history: ${problem}`);
        void panel.refresh();
      }, (source) => void openCode(source)),
    );
    tab.place = place;
    tab.pane.focus();
  }

  async function openSent({ id, name }: SentRequest): Promise<void> {
    try {
      const request = await api.readCurlHistory(id);
      openCurl(host.selected(), `curl:history:${id}`, { id: null, name, request, notes: [], sent: true });
    } catch (thrown) {
      host.report(errorMessage(thrown));
    }
  }

  /** There is one tab for them, or two could save over each other. */
  function openSamples(): void {
    const target = host.selected();
    const found = host.tabs().find((tab) => tab.place === SAMPLES);
    if (!found && !target) return host.report("Choose a project first: its tabs are where the variables open.");
    host.report(null);
    if (found) return host.selectTab(found.id);
    host.addTab(target!, (setTitle) => createSamplesPane(api, setTitle)).place = SAMPLES;
  }

  /** Shows the method that a request was made from, in the tab of its file if there is one. */
  async function openCode(source: CodeSource): Promise<void> {
    const { space_id: spaceId, project, path } = source;
    const target: Target = { spaceId, project };
    try {
      if (!host.isListed(target)) throw new Error(`The project of ${codeName(source)} is not in the list any more.`);
      const line = await api.findRequestCode(source, host.openText(target, path));
      if (!sameTarget(host.selected(), target)) host.select(target);
      host.openFile(path, line ?? undefined);
      if (line === null) host.report(`${codeName(source)} is not in ${path} any more.`);
    } catch (thrown) {
      host.report(errorMessage(thrown));
    }
  }

  function newRequest(target: Target | null): void {
    openCurl(target, `curl:new:${(lastNew += 1)}`, { id: null, name: "New request", request: emptyRequest(), notes: [] });
  }

  /** The requests that are kept for the method of `source`. `text` is its file, as it is on screen. */
  async function savedFor(source: CodeSource | undefined, text: string, urls: string[]): Promise<SavedCurl> {
    if (!source) return { folders: [], requests: [] };
    const { folders, requests } = await api.listCurl();
    const near = requests.filter(({ request: { source: other } }) => {
      if (!other) return false;
      const isSame = (["space_id", "project", "path", "class", "function"] as const).every((key) => other[key] === source[key]);
      if (other.root && other.root !== source.root) return false;
      // The annotation can have several paths, and the user chose one of them.
      return isSame && (other.url === source.url || !urls.includes(other.url));
    });
    if (!near.length) return { folders, requests: [] };
    // Methods can have the same name, and their paths may have been changed since.
    const [line, ...lines] = await Promise.all(
      [source, ...near.map((item) => item.request.source!)].map((item) => api.findRequestCode(item, text)),
    );
    return { folders, requests: near.filter((_, index) => lines[index] === line) };
  }

  /**
   * The button next to an HTTP annotation: makes its request, which the user can then send.
   * When some are kept for this method, the user chooses between them and a new one.
   */
  function runCode(target: Target, path: string, { text, line, urls, anchor }: RunChoice): void {
    const open = async (index: number): Promise<void> => {
      try {
        const prepared = await api.prepareRequest(target, path, text, line, index);
        const saved = await savedFor(prepared.request.source, text, urls);
        // The user went on to something else.
        if (!sameTarget(host.selected(), target) || host.currentPath() !== path) return;
        const show = (place: string, start: Start): void => {
          host.showPanel();
          openCurl(target, place, start);
        };
        const create = (): void =>
          show(`curl:${JSON.stringify([path, prepared.name, prepared.request.method, urls[index]])}`, { id: null, ...prepared });
        if (!saved.requests.length) return create();
        // Pressed twice, or something else was opened meanwhile.
        if (host.element.hasChildNodes()) return;
        const folders = withPaths(saved.folders);
        openMenu(host.element, anchor, [
          ...saved.requests.map(({ id, folder_id, name, request }) => {
            const folder = folders.find((item) => item.id === folder_id);
            return {
              label: `Open “${name}”${folder ? ` · ${folder.name}` : ""}`,
              testid: "run-saved",
              run: () => show(`curl:${id}`, { id, name, request, notes: [] }),
            };
          }),
          { label: "New request", testid: "run-new", run: create },
        ]);
      } catch (thrown) {
        host.report(errorMessage(thrown));
      }
    };
    if (urls.length < 2) void open(0);
    else {
      openMenu(
        host.element,
        anchor,
        urls.map((label, index) => ({ label, testid: "run-url", run: () => void open(index) })),
      );
    }
  }

  return {
    id: "curl",
    label: "Curl",
    panel,
    editor: (target, path) =>
      /\.(java|kt)$/.test(path())
        ? runButtons(
            (code) => api.listRunPoints(target, path(), code),
            (choice) => runCode(target, path(), choice),
          )
        : [],
  };
}
