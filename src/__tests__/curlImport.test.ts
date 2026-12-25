// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";

import type { CurlField, ImportFolder } from "../cli/curl/api";
import { readCollection } from "../cli/curl/import";
import { finalUrl } from "../cli/curl/pane";

const read = (data: unknown) => readCollection(JSON.stringify(data));
const shown = (fields: CurlField[]): string[] =>
  fields.map(({ name, value, enabled }) => `${enabled ? "+" : "-"}${name}=${value}`);
/** `Shop > Orders > Create` */
const names = (folder: ImportFolder, above = ""): string[] => {
  const path = `${above}${folder.name}`;
  return [
    ...folder.requests.map((item) => `${path} > ${item.name}`),
    ...folder.folders.flatMap((inner) => names(inner, `${path} > `)),
  ];
};

describe("Postman", () => {
  const collection = {
    info: { name: "Shop", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}" }] },
    variable: [
      { key: "base", value: "https://{{host}}/v1" },
      { key: "host", value: "a.test" },
      { key: "token", value: "abc" },
    ],
    item: [
      {
        name: "Orders",
        event: [{ listen: "test", script: { exec: ["pm.test()"] } }],
        item: [
          {
            name: "Create",
            request: {
              method: "POST",
              header: [
                { key: "X-On", value: "1" },
                { key: "X-Off", value: "2", disabled: true },
                { key: "X-Who", value: "{{who}}" },
              ],
              url: {
                raw: "{{base}}/orders/:id/:kind?q=a%20b&off=1#top",
                query: [
                  { key: "q", value: "a%20b" },
                  { key: "off", value: "1", disabled: true },
                ],
                variable: [{ key: "id", value: "7" }, { key: "kind", value: "" }],
              },
              body: { mode: "raw", raw: '{"host":"{{host}}"}', options: { raw: { language: "json" } } },
            },
          },
        ],
      },
      { name: "Short", request: "{{other}}/ping" },
      {
        name: "Form",
        request: {
          method: "POST",
          auth: { type: "basic", basic: { username: "ế", password: "p" } },
          url: "http://a.test:8080/form?x=1",
          body: { mode: "urlencoded", urlencoded: [{ key: "a", value: "b c" }, { key: "n", value: "", disabled: true }] },
        },
      },
      { name: "Open", request: { method: "GET", auth: { type: "noauth" }, url: { host: ["a", "test"], path: ["x"] } } },
      { name: "Odd", request: { method: "VIEW", url: "http://a.test" } },
    ],
  };

  it("is read with its folders, variables and sign-in", async () => {
    const { folders, notes } = await read(collection);
    expect(folders).toHaveLength(1);
    expect(names(folders[0])).toEqual(["Shop > Short", "Shop > Form", "Shop > Open", "Shop > Orders > Create"]);

    const create = folders[0].folders[0].requests[0].request;
    expect(create.url).toBe("https://a.test/v1/orders/{id}/{kind}");
    expect(create.variables).toEqual({ id: "7" });
    expect(shown(create.params)).toEqual(["+q=a b", "-off=1"]);
    expect(shown(create.headers)).toEqual([
      "+Content-Type=application/json",
      "+X-On=1",
      "-X-Off=2",
      "-X-Who={{who}}",
      "+Authorization=Bearer abc",
    ]);
    expect(create.body).toBe('{"host":"a.test"}');

    const [short, form, open] = folders[0].requests.map((item) => item.request);
    expect([short.method, short.url]).toEqual(["GET", "{other}/ping"]);
    expect(finalUrl(short).missing).toEqual(["other"]);
    expect([form.url, form.body]).toEqual(["http://a.test:8080/form?x=1", "a=b%20c"]);
    expect(shown(form.headers)).toEqual([
      "+Content-Type=application/x-www-form-urlencoded",
      "+Authorization=Basic 4bq/OnA=",
    ]);
    expect([open.url, open.headers]).toEqual(["a.test/x", []]);
    expect(notes).toEqual([
      expect.stringContaining("Scripts"),
      expect.stringContaining("no value"),
      expect.stringContaining("method"),
    ]);
  });
});

describe("Hoppscotch", () => {
  const collection = {
    v: 10,
    name: "Shop",
    auth: { authType: "api-key", authActive: true, key: "X-Key", value: "<<key>>", addTo: "HEADERS" },
    headers: [
      { key: "X-App", value: "shop", active: true },
      { key: "X-Lang", value: "en", active: true },
    ],
    variables: [
      { key: "base", initialValue: "http://a.test", currentValue: "", secret: false },
      { key: "key", initialValue: "k", currentValue: "k2", secret: false },
    ],
    requests: [
      {
        v: "15",
        name: "Find",
        method: "GET",
        endpoint: "<<base>>/orders/<<id>>",
        params: [{ key: "a", value: "1", active: false }],
        headers: [{ key: "X-Lang", value: "vi", active: true }],
        requestVariables: [{ key: "id", value: "5", active: true }],
        auth: { authType: "inherit", authActive: true },
        body: { contentType: null, body: null },
      },
    ],
    folders: [
      {
        name: "Inner",
        folders: [],
        auth: { authType: "none", authActive: true },
        headers: [],
        requests: [
          {
            name: "Send",
            method: "POST",
            endpoint: "<<base>>/form",
            params: [],
            headers: [],
            auth: { authType: "inherit", authActive: true },
            body: { contentType: "application/x-www-form-urlencoded", body: "a: b:c\n#off: 1" },
          },
          { name: "Graph", url: "http://a.test/graphql", query: "{ a }" },
        ],
      },
    ],
  };

  it("is read alone and in a list", async () => {
    const { folders, notes } = await read(collection);
    expect(names(folders[0])).toEqual(["Shop > Find", "Shop > Inner > Send"]);
    const find = folders[0].requests[0].request;
    expect([find.url, find.variables]).toEqual(["http://a.test/orders/{id}", { id: "5" }]);
    expect(shown(find.params)).toEqual(["-a=1"]);
    expect(shown(find.headers)).toEqual(["+X-App=shop", "+X-Lang=vi", "+X-Key=k2"]);
    const send = folders[0].folders[0].requests[0].request;
    expect(send.body).toBe("a=b%3Ac");
    expect(shown(send.headers)).toEqual([
      "+Content-Type=application/x-www-form-urlencoded",
      "+X-App=shop",
      "+X-Lang=en",
    ]);
    expect(notes).toEqual([expect.stringContaining("GraphQL")]);
    expect((await read([collection, { ...collection, name: "Two" }])).folders.map((item) => item.name)).toEqual(["Shop", "Two"]);
  });
});

describe("OpenAPI", () => {
  const document = {
    openapi: "3.1.0",
    info: { title: "Shop API" },
    servers: [
      { url: "https://shop.test/v1/", description: "Production" },
      { url: "http://{host}:{port}/v1", description: "Dev", variables: { port: { default: 81 } } },
    ],
    security: [{ bearer: [] }],
    tags: [{ name: "orders" }, { name: "unused" }],
    paths: {
      "/orders/{id}": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" }, example: 7 }],
        put: {
          tags: ["orders"],
          summary: "Change",
          parameters: [
            { $ref: "#/components/parameters/Dry" },
            { name: "ids", in: "query", schema: { type: "array", items: { type: "string" }, example: ["a", "b"] } },
            { name: "x-lang", in: "header", schema: { type: "string", default: "vi" } },
          ],
          requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } } },
        },
        delete: { security: [], servers: [{ url: "/other" }] },
      },
    },
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      parameters: { Dry: { name: "dry", in: "query", required: true, schema: { type: "boolean" } } },
      schemas: {
        Base: { type: "object", properties: { id: { type: "integer", readOnly: true }, at: { type: "string", format: "date" } } },
        Order: {
          allOf: [{ $ref: "#/components/schemas/Base" }],
          properties: {
            name: { type: ["null", "string"] },
            state: { enum: ["NEW", "OLD"] },
            price: { oneOf: [{ type: "null" }, { type: "number", minimum: 1 }] },
            parent: { $ref: "#/components/schemas/Order" },
            children: { type: "array", items: { $ref: "#/components/schemas/Order" } },
            tags: { type: "array", items: { type: "string", examples: ["hot"] } },
            more: { type: "object", additionalProperties: { type: "boolean" } },
          },
        },
      },
    },
  };

  it.each([
    ["JSON", JSON.stringify(document)],
    ["YAML", stringify(document)],
  ])("is read from %s", async (_, text) => {
    const { folders, notes } = await readCollection(text);
    expect(names(folders[0])).toEqual(["Shop API > DELETE /orders/{id}", "Shop API > orders > Change"]);
    const change = folders[0].folders[0].requests[0].request;
    // Production is never chosen by itself.
    expect(change.environment).toBe("Dev");
    expect(change.environments).toEqual([
      { name: "Production", url: "https://shop.test/v1" },
      { name: "Dev", url: "http://{host}:81/v1" },
    ]);
    expect(change.url).toBe("http://{host}:81/v1/orders/{id}");
    expect(change.variables).toEqual({ id: "7" });
    expect(shown(change.params)).toEqual(["+dry=", "-ids=a", "-ids=b"]);
    expect(shown(change.headers)).toEqual(["+Content-Type=application/json", "-x-lang=vi", "-Authorization=Bearer "]);
    expect(JSON.parse(change.body)).toEqual({
      at: "2026-01-01",
      name: "string",
      state: "NEW",
      price: 1,
      parent: null,
      children: [],
      tags: ["hot"],
      more: { key: false },
    });
    const remove = folders[0].requests[0].request;
    expect([remove.url, remove.headers, remove.body]).toEqual(["http://localhost:8080/other/orders/{id}", [], ""]);
    expect(notes).toEqual([]);
  });

  it("ends for types that all refer to each other", async () => {
    const all = Array.from({ length: 12 }, (_, index) => `T${index}`);
    const properties = Object.fromEntries(all.map((name) => [name, { $ref: `#/components/schemas/${name}` }]));
    const { notes } = await read({
      openapi: "3.0.3",
      paths: { "/a": { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/T0" } } } } } } },
      components: { schemas: Object.fromEntries(all.map((name) => [name, { type: "object", properties }])) },
    });
    expect(notes).toEqual([expect.stringContaining("cut short")]);
  });
});

describe("Variables without a value", () => {
  it("can be seen in a form", async () => {
    const body = { mode: "urlencoded", urlencoded: [{ key: "a b", value: "x&{{token}}" }] };
    const postman = await read({ info: { name: "A" }, item: [{ name: "B", request: { method: "POST", url: "http://a.test", body } }] });
    expect(postman.folders[0].requests[0].request.body).toBe("a%20b=x%26{{token}}");
    const form = { contentType: "application/x-www-form-urlencoded", body: "a: <<token>>" };
    const hoppscotch = await read({ name: "A", folders: [], requests: [{ method: "POST", endpoint: "http://a.test", body: form }] });
    expect(hoppscotch.folders[0].requests[0].request.body).toBe("a=<<token>>");
  });
});

describe("YAML", () => {
  const document = (count: number, error: string): string =>
    `openapi: 3.1.0\nx-error: ${error}\npaths:\n${Array.from({ length: count }, (_, index) => `  /p${index}:\n    get: {responses: {'400': *e}}\n`).join("")}`;

  it("can repeat a part often, but not without end", async () => {
    const { folders } = await readCollection(document(500, "&e {description: no}"));
    expect(folders[0].requests).toHaveLength(500);
    const bomb = ["a: &a0 [x, x]", ...Array.from({ length: 30 }, (_, index) => `b${index}: &a${index + 1} [*a${index}, *a${index}]`)];
    await expect(readCollection(bomb.join("\n"))).rejects.toThrow("alias");
  });
});

describe("Other files", () => {
  it.each([
    ['{"a": ', "not valid JSON"],
    ["a: b: c", "not valid YAML"],
    ["just text", "not a file of"],
    ["[]", "not a file of"],
    ['{"swagger": "2.0"}', "Swagger 2.0"],
    ['{"order": [], "requests": [], "folders": []}', "v1"],
    ['{"info": {"name": "Empty"}, "item": []}', "no requests"],
  ])("are refused: %s", async (text, reason) => {
    await expect(readCollection(text)).rejects.toThrow(reason);
  });
});

describe("Long numbers", () => {
  const document = (id: string): string =>
    `{"openapi":"3.1.0","paths":{"/a":{"post":{"summary":"A","parameters":[{"name":"x","in":"query","example":${id}}],
      "requestBody":{"content":{"application/json":{"example":{"id":${id},"small":1.50,"text":"${id}"}}}}}}}}`;

  it("keep all of their digits, in JSON and in YAML", async () => {
    const id = "1234567890123456789";
    const yaml = `openapi: 3.1.0\npaths:\n  /a:\n    post:\n      summary: A\n      parameters:\n        - {name: x, in: query, example: ${id}}\n      requestBody:\n        content:\n          application/json:\n            example: {id: ${id}, small: 1.5, text: "${id}"}\n`;
    for (const text of [document(id), yaml]) {
      const { request } = (await readCollection(text)).folders[0].requests[0];
      expect(request.body.replace(/\s/g, "")).toBe(`{"id":${id},"small":1.5,"text":"${id}"}`);
      expect(request.params[0].value).toBe(id);
    }
  });
});
