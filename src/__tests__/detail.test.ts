// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../App";
import { byId, click, fakeApi, flush, ticket } from "./helpers";

let root: HTMLDivElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  document.documentElement.style.removeProperty("--detail-width");
  localStorage.clear();
  root = document.querySelector<HTMLDivElement>("#app")!;
});

async function openDetail(description: string, commentBody = "ok") {
  const api = fakeApi({
    getIssueDetail: async (key) => ({
      ticket: ticket(key, "Fix login"),
      description,
      comments: [{ author: "Alex", body: commentBody, created_utc: "2026-11-30T03:00:00Z" }],
    }),
  });
  const app = createApp(root, api);
  await app.ready;
  await flush();
  click(root.querySelector<HTMLElement>('[data-testid="ticket-row"]')!);
  await flush();
  return api;
}

describe("ticket description", () => {
  it("renders HTML as formatted content, not as markup text", async () => {
    await openDetail("<p>Steps:</p><ul><li>open <b>login</b></li></ul>");

    const description = byId(root, "detail-description");
    expect(description.querySelector("ul li b")?.textContent).toBe("login");
    expect(description.textContent).not.toContain("<");
  });

  it("drops script, handlers, styles and images but keeps the readable text", async () => {
    await openDetail(
      '<p onclick="x()" style="color:red">Hi<script>alert(1)</script><img src="http://evil/p.png" alt="logo"><iframe src="http://evil"></iframe></p>',
    );

    const description = byId(root, "detail-description");
    expect(description.querySelector("script, img, iframe")).toBeNull();
    expect(description.querySelector("p")?.getAttribute("onclick")).toBeNull();
    expect(description.querySelector("p")?.getAttribute("style")).toBeNull();
    expect(description.textContent).toContain("Hi");
    expect(description.textContent).toContain("[logo]");
    expect(description.textContent).not.toContain("alert");
  });

  it("opens http links through the app and neutralises other schemes", async () => {
    const api = await openDetail(
      '<a href="https://example.com/x">docs</a> <a href="javascript:alert(1)">bad</a>',
    );

    const links = byId(root, "detail-description").querySelectorAll("a");
    expect(links).toHaveLength(1);
    click(links[0] as HTMLElement);
    expect(api.openExternalUrl).toHaveBeenCalledWith("https://example.com/x");
    expect(byId(root, "detail-description").textContent).toContain("bad");
  });

  it("renders plain text without interpreting it", async () => {
    await openDetail("1 < 2 and line\nbreak");

    expect(byId(root, "detail-description").textContent).toBe("1 < 2 and line\nbreak");
  });

  it("renders comment HTML too", async () => {
    await openDetail("plain", "<p>see <em>this</em></p>");

    const comments = byId(root, "detail-panel").querySelector(".comments")!;
    expect(comments.querySelector("em")?.textContent).toBe("this");
    expect(comments.textContent).not.toContain("<p>");
  });
});

describe("details panel width", () => {
  function width(): number {
    return parseInt(document.documentElement.style.getPropertyValue("--detail-width"), 10);
  }

  it("starts at the default width and grows or shrinks with the arrow keys", async () => {
    await openDetail("text");
    const handle = byId(root, "detail-resizer");
    expect(width()).toBe(340);

    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(width()).toBe(364);
    expect(handle.getAttribute("aria-valuenow")).toBe("364");

    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(width()).toBe(316);
  });

  it("never goes below the minimum", async () => {
    await openDetail("text");
    const handle = byId(root, "detail-resizer");

    for (let i = 0; i < 10; i += 1) {
      handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    }
    expect(width()).toBe(280);
  });

  it("follows a drag and remembers the width for the next launch", async () => {
    vi.stubGlobal("innerWidth", 1400);
    await openDetail("text");
    const handle = byId(root, "detail-resizer");

    handle.dispatchEvent(new MouseEvent("pointerdown", { clientX: 900, bubbles: true }));
    handle.dispatchEvent(new MouseEvent("pointermove", { clientX: 800, bubbles: true }));
    expect(width()).toBe(440);
    handle.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));

    expect(localStorage.getItem("worknoti.detailWidth")).toBe("440");

    document.documentElement.style.removeProperty("--detail-width");
    document.body.innerHTML = '<div id="app"></div>';
    root = document.querySelector<HTMLDivElement>("#app")!;
    await createApp(root, fakeApi()).ready;
    expect(width()).toBe(440);
    vi.unstubAllGlobals();
  });
});
