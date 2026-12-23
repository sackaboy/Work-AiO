import { h } from "../dom";
import type { Tool } from "./api";
import { toolIcon } from "./tabs";

export interface AgentView {
  /** Id of its tab. */
  id: number;
  tool: Tool;
  title: string;
  project: string;
  working: boolean;
  /** Its tab is the one on screen. */
  active: boolean;
}

export interface AgentsProps {
  agents: AgentView[];
  select(id: number): void;
  close(id: number): void;
}

function agentRow(props: AgentsProps, agent: AgentView): HTMLElement {
  return h(
    "li",
    { class: "space-row" },
    h(
      "button",
      {
        type: "button",
        class: `space-link agent${agent.active ? " active" : ""}`,
        testid: "agent",
        data: { id: agent.id },
        "aria-current": agent.active ? "true" : null,
        title: `${agent.title} · ${agent.project}`,
        on: { click: () => props.select(agent.id) },
      },
      toolIcon(agent.tool),
      h(
        "span",
        { class: "agent-text" },
        h("span", { class: "agent-title", text: agent.title }),
        h("span", { class: "agent-project", text: agent.project }),
      ),
      agent.working ? h("span", { class: "spinner", "aria-hidden": "true" }) : null,
    ),
    h(
      "div",
      { class: "space-actions" },
      h("button", {
        type: "button",
        class: "icon-button",
        testid: "agent-close",
        data: { id: agent.id },
        "aria-label": `Close ${agent.title}`,
        text: "×",
        on: { click: () => props.close(agent.id) },
      }),
    ),
  );
}

/** Every agent that is still running, in all projects. */
export function renderAgents(props: AgentsProps): HTMLElement[] {
  if (!props.agents.length) {
    return [h("p", { class: "space-note", testid: "agents-empty", text: "No agents are running. Open one with ＋ next to the tabs." })];
  }
  const section = (name: string, agents: AgentView[]): HTMLElement[] =>
    agents.length
      ? [
          h("h2", { class: `list-heading ${name.toLowerCase()}`, testid: "agents-heading", text: `${name} ${agents.length}` }),
          h("ul", {}, ...agents.map((agent) => agentRow(props, agent))),
        ]
      : [];
  return [
    ...section("Working", props.agents.filter((agent) => agent.working)),
    ...section("Idle", props.agents.filter((agent) => !agent.working)),
  ];
}
