// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { CurlField, CurlRequest, ImportFolder } from "../cli/curl/api";
import { type Format, FORMATS, writeCollection } from "../cli/curl/export";
import { readCollection } from "../cli/curl/import";
import { emptyRequest, finalUrl } from "../cli/curl/pane";

const on = (name: string, value: string): CurlField => ({ name, value, enabled: true });
const off = (name: string, value: string): CurlField => ({ name, value, enabled: false });
const request = (more: Partial<CurlRequest>): CurlRequest => ({ ...emptyRequest(), ...more });
const folder = (name: string, requests: Array<[string, Partial<CurlRequest>]>, folders: ImportFolder[] = []): ImportFolder => ({
  name,
  folders,
  requests: requests.map(([own, more]) => ({ name: own, request: request(more) })),
});
const json = on("Content-Type", "application/json");
const all = Object.keys(FORMATS) as Format[];

/** What a server gets. */
function sent(made: CurlRequest): unknown {
  const { url } = finalUrl(made);
  const headers = made.headers
    .filter((header) => header.enabled)
    .map((header) => `${header.name.toLowerCase()}: ${header.value}`)
    .sort();
  let { body } = made;
  try {
    body = JSON.stringify(JSON.parse(body));
  } catch {
    // Not JSON.
  }
  return { method: made.method, url: url.replaceAll("%20", "+"), headers, body };
}

const shop = folder(
  "Shop",
  [
    ["Ping", { url: "http://a.test/ping?x=1&y=a%20b", headers: [on("X-App", "shop"), off("X-Off", "1")] }],
    ["Form", { method: "POST", url: "http://a.test/form", headers: [on("Content-Type", "application/x-www-form-urlencoded")], body: "a=b%3Ac&d=%E1%BA%BF" }],
  ],
  [
    folder("Orders", [], [
      folder("Deep", [
        [
          "Change",
          {
            method: "PUT",
            url: "https://{host}/v1/orders/{id}/items",
            variables: { host: "b.test:81", id: "a/b" },
            params: [on("q", "đ & 100%"), on("ids", "1"), on("ids", "2"), off("off", "x")],
            headers: [json, on("x-lang", "vi")],
            body: '{\n  "a": [1, null, "x"]\n}',
          },
        ],
      ]),
    ]),
  ],
);
const names = (from: ImportFolder): string[] => [
  ...from.requests.map((item) => item.name),
  ...from.folders.flatMap((inner) => names(inner).map((name) => `${inner.name} > ${name}`)),
];
const requests = (from: ImportFolder): CurlRequest[] => [
  ...from.requests.map((item) => item.request),
  ...from.folders.flatMap(requests),
];

describe("Every format", () => {
  it.each(all)("sends the same after it is imported again: %s", async (format) => {
    const { text, notes } = await writeCollection(shop, format, true);
    expect(notes).toEqual([]);
    const { folders } = await readCollection(text);
    expect(folders.map((item) => item.name)).toEqual(["Shop"]);
    const nested = format.startsWith("openapi") ? "Orders / Deep > Change" : "Orders > Deep > Change";
    expect(names(folders[0])).toEqual(["Ping", "Form", nested]);
    expect(requests(folders[0]).map(sent)).toEqual(requests(shop).map(sent));
    // The variable can still be filled in anew.
    expect(requests(folders[0])[2].url).toContain("{id}");
  });

  it.each(all)("leaves out sign-in values unless they are wanted: %s", async (format) => {
    const secret = folder("S", [
      [
        "One",
        {
          url: "http://a.test/{token}",
          variables: { token: "hidden1" },
          params: [on("api_key", "hidden2"), on("page", "seen")],
          headers: [on("Authorization", "Bearer hidden3"), on("Cookie", "sid=hidden4; b=hidden5"), on("X-Key", "hidden6")],
          environments: [{ name: "dev", url: "http://a.test", headers: [on("X-Key", "hidden7")] }],
          environment: "dev",
          source: { space_id: 1, project: null, path: "hidden8", class: "A", function: "a", method: "GET", url: "/" },
        },
      ],
    ]);
    const { text, notes } = await writeCollection(secret, format, false);
    expect(text).not.toContain("hidden");
    for (const name of ["api_key", "X-Key", "sid", "seen"]) expect(text).toContain(name);
    expect(notes).toContain("Sign-in values are left empty. (5 times)");
    const open = (await writeCollection(secret, format, true)).text;
    for (const value of ["hidden1", "hidden2", "hidden4", "hidden6"]) expect(open).toContain(value);
    // Never part of a file: other environments and where the code is.
    expect(open).not.toMatch(/hidden[78]/);
  });

  it.each(all)("keeps long numbers and settings that are not known: %s", async (format) => {
    const body = '{"id":12345678901234567890}';
    const made = folder("N", [["One", { method: "POST", url: "${orders.url}/a", headers: [json], body }]]);
    const { folders } = await readCollection((await writeCollection(made, format, true)).text);
    expect(requests(folders[0])[0]).toMatchObject({ url: "{orders.url}/a", body });
  });
});

describe("What was lost before", () => {
  const again = async (more: Partial<CurlRequest>, format: Format): Promise<CurlRequest> => {
    const { text } = await writeCollection(folder("F", [["One", more]]), format, true);
    return requests((await readCollection(text)).folders[0])[0];
  };

  it.each(all)("knows keys however they are written: %s", async (format) => {
    const secret = ["accessKey", "appKey", "authKey", "privateKey", "X-AccessKey", "accesskey", "pwd", "userAuth", "passphrase", "sid", "Authentication", "X-Authentication"];
    const open = ["keyword", "page", "author", "X-Pinned", "passenger"];
    const fields = [...secret.map((name) => on(name, `hidden-${name}`)), ...open.map((name) => on(name, `open-${name}`))];
    const made = folder("F", [["One", { params: fields, headers: [on("Cookie", "hidden; a=hidden; b=hidden=")] }]]);
    const { text } = await writeCollection(made, format, false);
    expect(text).not.toContain("hidden");
    for (const name of open) expect(text).toContain(`open-${name}`);
  });

  it.each(all)("reads a plus in an address as a space: %s", async (format) => {
    const made = await again({ url: "http://a.test/s?q=a+b&r=a%2Bb" }, format);
    expect(new URL(finalUrl(made).url).searchParams.get("q")).toBe("a b");
    expect(new URL(finalUrl(made).url).searchParams.get("r")).toBe("a+b");
  });

  it.each(all)("keeps percent signs in parameters: %s", async (format) => {
    const params = [on("a", "50%25"), on("b", "a%20b"), on("c", "100%")];
    expect((await again({ params }, format)).params).toEqual(params);
  });

  it.each(all)("never sends a row that is off: %s", async (format) => {
    const made = await again(
      { params: [on("p", "1"), off("p", "2")], headers: [on("X-Tenant", "a"), off("X-Tenant", "b"), on("Cookie", "s=1; s=2")] },
      format,
    );
    expect(finalUrl(made).url).toMatch(/\?p=1$/);
    expect(made.headers.filter((item) => item.enabled && item.name === "X-Tenant")).toEqual([on("X-Tenant", "a")]);
    expect(JSON.stringify(made)).not.toMatch(/a,b|1,2/);
  });

  it("encodes a variable in a part of a path for Postman", async () => {
    const made = await again({ url: "http://a.test/f-{name}.json", variables: { name: "a?b/c" } }, "postman");
    expect(finalUrl(made).url).toBe("http://a.test/f-a%3Fb%2Fc.json");
  });
});

describe("OpenAPI", () => {
  const write = async (...items: Array<[string, Partial<CurlRequest>]>) => {
    const { text, notes } = await writeCollection(folder("Api", items), "openapi-json", true);
    return { document: JSON.parse(text), notes };
  };

  it("has the environments as servers", async () => {
    const environments = [
      { name: "dev", url: "http://dev.test/pay" },
      { name: "live", url: "https://live.test/pay" },
    ];
    const { document } = await write(
      ["One", { url: "http://dev.test/pay/a", environments, environment: "dev" }],
      ["Two", { url: "http://other.test/b" }],
    );
    expect(document.servers).toEqual([
      { url: "http://dev.test/pay", description: "dev" },
      { url: "https://live.test/pay", description: "live" },
    ]);
    expect(Object.keys(document.paths)).toEqual(["/a", "/b"]);
    expect(document.paths["/a"].get.servers).toBeUndefined();
    expect(document.paths["/b"].get.servers).toEqual([{ url: "http://other.test" }]);
  });

  it("has one request for a method and a path, whatever its variables are called", async () => {
    const { document, notes } = await write(
      ["Get", { url: "http://a.test/o/{id}", variables: { id: "1" } }],
      ["Again", { url: "http://a.test/o/{number}" }],
      ["Remove", { method: "DELETE", url: "http://a.test/o/{number}", variables: { number: "2" } }],
    );
    expect(Object.keys(document.paths)).toEqual(["/o/{id}"]);
    expect(document.paths["/o/{id}"].delete.parameters).toMatchObject([{ name: "id", in: "path", example: "2" }]);
    expect(notes).toEqual([expect.stringContaining("“Again” is left out")]);
  });

  it("describes the sign-in, but not its value", async () => {
    const { document, notes } = await write(["One", { headers: [off("Authorization", "Basic abc"), on("Accept", "text/csv")] }]);
    expect(document.components.securitySchemes).toEqual({ basic: { type: "http", scheme: "basic" } });
    expect(document.paths["/"].get.security).toEqual([{}, { basic: [] }]);
    expect(notes).toEqual([expect.stringContaining("Authorization"), expect.stringContaining("Accept")]);
  });
});

it("refuses an empty folder", async () => {
  await expect(writeCollection(folder("Empty", [], [folder("Inner", [])]), "postman", true)).rejects.toThrow("no requests");
});
