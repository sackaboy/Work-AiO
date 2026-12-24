import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from "d3-force";

import { h } from "../dom";
import type { Overview } from "./api";
import { isNote, titleOf } from "./links";

export interface GraphNode extends SimulationNodeDatum {
  path: string;
  /** How many notes it is linked with. */
  degree: number;
}

export interface GraphData {
  nodes: GraphNode[];
  links: Array<{ source: string; target: string }>;
}

/** Notes, and one line between two that link to each other in any direction. */
export function graphOf(notes: Overview["notes"]): GraphData {
  const nodes = new Map(notes.map(({ path }) => [path, { path, degree: 0 } as GraphNode]));
  const links = new Map<string, { source: string; target: string }>();
  for (const { path, links: targets } of notes) {
    for (const target of targets.filter((file) => isNote(file) && nodes.has(file))) {
      const [source, other] = path < target ? [path, target] : [target, path];
      links.set(`${source}\n${other}`, { source, target: other });
    }
  }
  for (const { source, target } of links.values()) {
    nodes.get(source)!.degree += 1;
    nodes.get(target)!.degree += 1;
  }
  return { nodes: [...nodes.values()], links: [...links.values()] };
}

export interface GraphView {
  element: HTMLElement;
  show(notes: Overview["notes"], active: string | null): void;
  dispose(): void;
}

/** So many names can be read without coming closer. */
const FEW = 40;
const radius = (node: GraphNode): number => 4 + Math.min(12, Math.sqrt(node.degree) * 2);

/** All notes and their links. Drag to move, scroll to zoom, click a note to open it. */
export function createGraph(onOpen: (path: string) => void): GraphView {
  const canvas = h("canvas", { class: "graph", role: "img", "aria-label": "Graph of all notes" });
  const count = h("p", { class: "graph-count", role: "status", testid: "graph-count" });
  const element = h("section", { class: "graph-pane", testid: "graph-pane" }, canvas, count);
  let data: GraphData = { nodes: [], links: [] };
  let lines: Array<{ source: GraphNode; target: GraphNode }> = [];
  let active: string | null = null;
  let hovered: GraphNode | null = null;
  let press: { x: number; y: number; node: GraphNode | null; moved: boolean } | null = null;
  let scale = 1;
  let shift = { x: 0, y: 0 };
  let frame = 0;

  const simulation = forceSimulation<GraphNode>().stop();
  simulation.on("tick", draw);

  /** From the window to the plane the notes are on. */
  function place(event: MouseEvent): { x: number; y: number } {
    const box = canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left - box.width / 2 - shift.x) / scale, y: (event.clientY - box.top - box.height / 2 - shift.y) / scale };
  }

  function nodeAt(event: MouseEvent): GraphNode | null {
    const { x, y } = place(event);
    const near = simulation.find(x, y, 24 / scale);
    return near && Math.hypot(near.x! - x, near.y! - y) <= radius(near) + 6 / scale ? near : null;
  }

  function draw(): void {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function paint(): void {
    frame = 0;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ratio = window.devicePixelRatio || 1;
    const { clientWidth: width, clientHeight: height } = canvas;
    if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
      canvas.width = width * ratio;
      canvas.height = height * ratio;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.translate(width / 2 + shift.x, height / 2 + shift.y);
    context.scale(scale, scale);

    const near = new Set<GraphNode>();
    if (hovered) {
      near.add(hovered);
      for (const { source, target } of lines) {
        if (source === hovered) near.add(target);
        if (target === hovered) near.add(source);
      }
    }
    context.lineWidth = 1 / scale;
    for (const { source, target } of lines) {
      const own = hovered === source || hovered === target;
      context.strokeStyle = own ? "#6ea8ff" : hovered ? "rgba(110,116,135,0.15)" : "rgba(110,116,135,0.5)";
      context.beginPath();
      context.moveTo(source.x!, source.y!);
      context.lineTo(target.x!, target.y!);
      context.stroke();
    }
    context.textAlign = "center";
    context.textBaseline = "top";
    context.font = `${12 / scale}px -apple-system, sans-serif`;
    for (const node of data.nodes) {
      const faded = hovered && !near.has(node);
      context.globalAlpha = faded ? 0.2 : 1;
      context.fillStyle = node.path === active ? "#e08a63" : node === hovered ? "#6ea8ff" : "#b9bcc8";
      context.beginPath();
      context.arc(node.x!, node.y!, radius(node), 0, 2 * Math.PI);
      context.fill();
      // From far away only the names that are looked at can be read.
      if (scale > 1.2 || data.nodes.length <= FEW || near.has(node)) {
        context.fillStyle = "#e6e7ec";
        context.fillText(titleOf(node.path), node.x!, node.y! + radius(node) + 3 / scale);
      }
    }
    context.globalAlpha = 1;
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    canvas.setPointerCapture?.(event.pointerId);
    press = { x: event.clientX, y: event.clientY, node: nodeAt(event), moved: false };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!press) {
      const next = nodeAt(event);
      if (next !== hovered) {
        hovered = next;
        canvas.style.cursor = next ? "pointer" : "grab";
        draw();
      }
      return;
    }
    const [x, y] = [event.clientX - press.x, event.clientY - press.y];
    if (!press.moved && Math.hypot(x, y) < 4) return;
    press.moved = true;
    if (press.node) {
      ({ x: press.node.fx, y: press.node.fy } = place(event));
      simulation.alphaTarget(0.2).restart();
    } else {
      shift = { x: shift.x + x, y: shift.y + y };
      [press.x, press.y] = [event.clientX, event.clientY];
      draw();
    }
  });
  const release = (event: PointerEvent): void => {
    const last = press;
    press = null;
    if (!last) return;
    if (last.node) last.node.fx = last.node.fy = null;
    simulation.alphaTarget(0);
    if (event.type === "pointerup" && !last.moved && last.node) onOpen(last.node.path);
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const next = Math.min(4, Math.max(0.1, scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002))));
      const box = canvas.getBoundingClientRect();
      const [x, y] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
      // What is under the mouse stays there.
      shift = { x: x - ((x - shift.x) * next) / scale, y: y - ((y - shift.y) * next) / scale };
      scale = next;
      draw();
    },
    { passive: false },
  );
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(draw);
  sizes?.observe(canvas);

  return {
    element,
    show(notes, path) {
      active = path;
      const next = graphOf(notes);
      const known = new Map(data.nodes.map((node) => [node.path, node]));
      // Notes stay where they are; only new ones look for a place.
      next.nodes = next.nodes.map((node) => Object.assign(known.get(node.path) ?? node, { degree: node.degree }));
      const shape = ({ nodes, links }: GraphData): string => JSON.stringify([nodes.map((node) => node.path), links.map((link) => [link.source, link.target])]);
      const same = shape(next) === shape(data);
      data = next;
      count.textContent = `${data.nodes.length} notes, ${data.links.length} links`;
      if (!same) {
        const nodes = new Map(data.nodes.map((node) => [node.path, node]));
        lines = data.links.map(({ source, target }) => ({ source: nodes.get(source)!, target: nodes.get(target)! }));
        hovered = null;
        simulation
          .nodes(data.nodes)
          .force("link", forceLink<GraphNode, { source: GraphNode; target: GraphNode }>(lines).distance(90))
          .force("charge", forceManyBody().strength(-140).distanceMax(300))
          .force("collide", forceCollide<GraphNode>((node) => radius(node) + 4))
          .force("center", forceCenter())
          .force("x", forceX(0).strength(0.07))
          .force("y", forceY(0).strength(0.07))
          .alpha(1)
          .restart();
      }
      draw();
    },
    dispose() {
      simulation.stop();
      sizes?.disconnect();
      cancelAnimationFrame(frame);
      element.remove();
    },
  };
}
