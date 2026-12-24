import { h } from "../dom";
import type { Project, Space, Target } from "./api";

const COLORS = ["#8fc7d4", "#e0c58a", "#c9a0e8", "#93d18b", "#f09a9a", "#8fb0f0"];

export interface SpacesProps {
  spaces: Space[];
  selected: Target | null;
  collapsed: Set<number>;
  /** Projects with an open tab, by `keyOf`. */
  open: Set<string>;
  /** Only projects whose name contains this are listed. */
  query: string;
  select(target: Target): void;
  toggle(space: Space): void;
  pin(target: Target, pinned: boolean): void;
  /** Right click on a project. */
  menu(target: Target, anchor: HTMLElement, point: { x: number; y: number }): void;
  edit(space: Space, anchor: HTMLElement): void;
  /** The pinned projects can be dragged. */
  arranging: boolean;
  /** Starts or ends arranging. */
  arrange(): void;
  /** The mouse button went down on a pinned project that can be dragged. */
  drag(press: PointerEvent, item: HTMLElement): void;
}

/** A project in the list, with what its row needs. */
interface Entry {
  space: Space;
  project: Project;
  target: Target;
  color: string;
}

export const sameTarget = (a: Target | null, b: Target | null): boolean =>
  a?.spaceId === b?.spaceId && a?.project === b?.project;

export const keyOf = (target: Target): string => `${target.spaceId}/${target.project ?? ""}`;

/** Without accents and case, so that "du an" finds "Dự án". */
export const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase().trim();

function entriesOf(space: Space, index: number): Entry[] {
  const color = (offset: number): string => COLORS[(index + offset) % COLORS.length];
  if (space.kind === "project") {
    return [{ space, project: space, target: { spaceId: space.id, project: null }, color: color(0) }];
  }
  return space.projects.map((project, offset) => ({
    space,
    project,
    target: { spaceId: space.id, project: project.name },
    color: color(offset),
  }));
}

const pinnedOf = (entries: Entry[]): Entry[] =>
  entries
    .filter(({ project }) => project.pinned)
    .sort((a, b) => (a.project.pin_order ?? 0) - (b.project.pin_order ?? 0));

/** The project at the top of the list. */
export function firstTarget(spaces: Space[]): Target | null {
  const entries = spaces.filter((space) => !space.missing).flatMap(entriesOf);
  return (pinnedOf(entries)[0] ?? entries[0])?.target ?? null;
}

function editButton(props: SpacesProps, space: Space): HTMLElement {
  return h("button", {
    type: "button",
    class: "icon-button",
    testid: "space-edit",
    data: { id: space.id },
    "aria-label": `Options for ${space.name}`,
    text: "⋯",
    on: { click: (event) => props.edit(space, event.currentTarget as HTMLElement) },
  });
}

function projectRow(props: SpacesProps, { space, project, target, color }: Entry, movable = false): HTMLElement {
  const active = sameTarget(props.selected, target);
  const id = keyOf(target);
  return h(
    "li",
    {
      class: "space-row",
      data: { id },
      on: {
        pointerdown: (event) => movable && props.drag(event, event.currentTarget as HTMLElement),
        contextmenu: (event) => {
          event.preventDefault();
          if (!space.missing) props.menu(target, event.currentTarget as HTMLElement, { x: event.clientX, y: event.clientY });
        },
      },
    },
    h(
      "button",
      {
        type: "button",
        class: `space-link${active ? " active" : ""}`,
        testid: "project",
        data: { id },
        "aria-current": active ? "true" : null,
        title: project.path,
        disabled: space.missing,
        on: { click: () => props.select(target) },
      },
      movable ? h("span", { class: "grip", "aria-hidden": "true", text: "⠿" }) : null,
      h("span", { class: "space-color", style: `background: ${color}` }),
      h("span", { class: "space-name", text: project.name }),
      h("span", { class: "space-branch", text: space.missing ? "Not found" : (project.branch ?? "") }),
      props.open.has(id)
        ? h("span", { class: "open-dot", testid: "open-tabs", role: "img", "aria-label": "Has open tabs", title: "Has open tabs" })
        : null,
    ),
    h(
      "div",
      { class: "space-actions" },
      h("button", {
        type: "button",
        class: `icon-button pin${project.pinned ? " pinned" : ""}`,
        testid: "pin",
        data: { id },
        "aria-pressed": String(project.pinned),
        "aria-label": `${project.pinned ? "Unpin" : "Pin"} ${project.name}`,
        title: project.pinned ? "Unpin" : "Pin to top",
        text: "📌",
        on: { click: () => props.pin(target, !project.pinned) },
      }),
      space.kind === "project" ? editButton(props, space) : null,
    ),
  );
}

function folderRow(props: SpacesProps, space: Space, open: boolean): HTMLElement {
  return h(
    "div",
    { class: "space-row" },
    h(
      "button",
      {
        type: "button",
        class: "space-link",
        testid: "folder",
        data: { id: space.id },
        "aria-expanded": String(open),
        title: space.path,
        on: { click: () => props.toggle(space) },
      },
      h("span", { class: "space-arrow", text: open ? "▾" : "▸" }),
      h("span", { class: "space-name", text: space.name }),
      h("span", { class: "space-branch", text: space.missing ? "Not found" : String(space.projects.length) }),
    ),
    h("div", { class: "space-actions" }, editButton(props, space)),
  );
}

export function renderSpaces(props: SpacesProps): HTMLElement[] {
  const wanted = plain(props.query);
  const matches = (name: string): boolean => plain(name).includes(wanted);
  // A folder whose own name matches brings all of its projects.
  const listed = (entry: Entry): boolean => matches(entry.project.name) || matches(entry.space.name);

  const pinned = pinnedOf(props.spaces.flatMap(entriesOf)).filter(listed);
  // A search may leave some out, and their place would be unclear.
  const arranging = props.arranging && !wanted;
  const rows = props.spaces.map((space, index) => {
    const entries = entriesOf(space, index).filter((entry) => !entry.project.pinned && listed(entry));
    if (space.kind === "project") return entries.length ? projectRow(props, entries[0]) : null;
    if (!entries.length && !matches(space.name)) return null;
    const open = wanted !== "" || !props.collapsed.has(space.id);
    return h(
      "li",
      {},
      folderRow(props, space, open),
      open
        ? h(
            "ul",
            { class: "space-children" },
            ...entries.map((entry) => projectRow(props, entry)),
            space.projects.length || space.missing
              ? null
              : h("li", { class: "space-note", text: "No git projects in this folder" }),
          )
        : null,
    );
  });
  const result: HTMLElement[] = [];
  if (pinned.length) {
    result.push(
      h(
        "div",
        { class: "pinned-heading" },
        h("h2", { class: "list-heading", text: "Pinned" }),
        wanted
          ? null
          : h("button", {
              type: "button",
              class: `icon-button${arranging ? " active" : ""}`,
              testid: "arrange-pins",
              "aria-pressed": String(arranging),
              "aria-label": "Arrange pinned projects",
              title: arranging ? "Done" : "Drag to arrange",
              text: "⚙",
              on: { click: () => props.arrange() },
            }),
      ),
      h("ul", { testid: "pinned" }, ...pinned.map((entry) => projectRow(props, entry, arranging))),
    );
    if (rows.some(Boolean)) result.push(h("h2", { class: "list-heading", text: "All projects" }));
  }
  result.push(h("ul", {}, ...rows));
  if (wanted && !pinned.length && !rows.some(Boolean)) {
    result.push(h("p", { class: "space-note", testid: "no-match", text: `No project matches “${props.query}”.` }));
  }
  return result;
}
