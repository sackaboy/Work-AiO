/** Diagrams that were drawn, by their code: scrolling and typing show them again and again. */
const drawn = new Map<string, Promise<string>>();
let count = 0;

/** Draws Mermaid code as SVG. The library is large, so only notes with diagrams load it. */
export function drawDiagram(code: string): Promise<string> {
  let svg = drawn.get(code);
  if (!svg) {
    svg = (async () => {
      const { default: mermaid } = await import("mermaid");
      // Strict: text in a diagram stays text, and nothing in it can be clicked.
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark", suppressErrorRendering: true });
      count += 1;
      return (await mermaid.render(`diagram-${count}`, code)).svg;
    })();
    drawn.set(code, svg);
    if (drawn.size > 200) drawn.delete(drawn.keys().next().value!);
  }
  return svg;
}
