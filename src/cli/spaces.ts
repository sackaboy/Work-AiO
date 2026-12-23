import { h } from "../dom";
import type { Project, Space, Target } from "./api";

const COLORS = ["#8fc7d4", "#e0c58a", "#c9a0e8", "#93d18b", "#f09a9a", "#8fb0f0"];

export interface SpacesProps {
  spaces: Space[];
  selected: Target | null;
  collapsed: Set<number>;
  add(anchor: HTMLElement): void;
  select(target: Target): void;
  toggle(space: Space): void;
  edit(space: Space, anchor: HTMLElement): void;
}

export const sameTarget = (a: Target | null, b: Target | null): boolean =>
  a?.spaceId === b?.spaceId && a?.project === b?.project;

function projectRow(props: SpacesProps, space: Space, project: Project, target: Target, color: string): HTMLElement {
  const active = sameTarget(props.selected, target);
  return h(
    "button",
    {
      type: "button",
      class: `space-link${active ? " active" : ""}`,
      testid: "project",
      data: { id: `${target.spaceId}/${target.project ?? ""}` },
      "aria-current": active ? "true" : null,
      title: project.path,
      disabled: space.missing,
      on: { click: () => props.select(target) },
    },
    h("span", { class: "space-color", style: `background: ${color}` }),
    h("span", { class: "space-name", text: project.name }),
    h("span", { class: "space-branch", text: space.missing ? "Not found" : (project.branch ?? "") }),
  );
}

function editButton(props: SpacesProps, space: Space): HTMLElement {
  return h("button", {
    type: "button",
    class: "icon-button space-edit",
    testid: "space-edit",
    data: { id: space.id },
    "aria-label": `Options for ${space.name}`,
    text: "⋯",
    on: { click: (event) => props.edit(space, event.currentTarget as HTMLElement) },
  });
}

function folderRow(props: SpacesProps, space: Space): HTMLElement {
  const open = !props.collapsed.has(space.id);
  return h(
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
  );
}

export function renderSpaces(props: SpacesProps): HTMLElement {
  const rows = props.spaces.map((space, index) => {
    const color = (offset: number): string => COLORS[(index + offset) % COLORS.length];
    if (space.kind === "project") {
      const row = projectRow(props, space, space, { spaceId: space.id, project: null }, color(0));
      return h("li", {}, h("div", { class: "space-row" }, row, editButton(props, space)));
    }
    return h(
      "li",
      {},
      h("div", { class: "space-row" }, folderRow(props, space), editButton(props, space)),
      props.collapsed.has(space.id)
        ? null
        : h(
            "ul",
            { class: "space-children" },
            ...space.projects.map((project, offset) =>
              h("li", {}, projectRow(props, space, project, { spaceId: space.id, project: project.name }, color(offset))),
            ),
            space.projects.length || space.missing
              ? null
              : h("li", { class: "space-note", text: "No git projects in this folder" }),
          ),
    );
  });
  return h(
    "nav",
    { class: "spaces", "aria-label": "Spaces" },
    h(
      "div",
      { class: "spaces-heading" },
      h("span", { text: "Spaces" }),
      h("button", {
        type: "button",
        class: "icon-button",
        testid: "add-space",
        "aria-label": "Add space",
        text: "＋",
        on: { click: (event) => props.add(event.currentTarget as HTMLElement) },
      }),
    ),
    h("ul", { class: "space-list" }, ...rows),
  );
}
