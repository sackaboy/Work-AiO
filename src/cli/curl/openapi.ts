import type { CurlEnvironment, CurlField, CurlRequest, ImportFolder } from "./api";
import { type Dict, dict, dicts, FORM, isDict, NOTES, type Notes, string } from "./import";
import { emptyRequest, isProduction, METHODS } from "./pane";

const LOCAL = "http://localhost:8080";
/** Types that refer to each other can make a body without an end. */
const MAX_VALUES = 3000;

/** Reads OpenAPI 3.0 and 3.1. The first tag of an operation is its folder. */
export function readOpenApi(document: Dict, notes: Notes): ImportFolder {
  const root: ImportFolder = { name: string(dict(document.info).title).trim() || "OpenAPI", folders: [], requests: [] };
  const byTag = new Map<string, ImportFolder>();
  const folderOf = (tag: string): ImportFolder => {
    let folder = byTag.get(tag);
    if (!folder) {
      folder = { name: tag, folders: [], requests: [] };
      byTag.set(tag, folder);
    }
    return folder;
  };
  for (const tag of dicts(document.tags)) if (string(tag.name).trim()) folderOf(string(tag.name).trim());

  const reader = new Reader(document, notes);
  for (const [path, value] of Object.entries(dict(document.paths))) {
    if (!path.startsWith("/")) continue;
    const item = reader.resolved(value);
    for (const method of METHODS) {
      const operation = item[method.toLowerCase()];
      if (!isDict(operation)) continue;
      const name = string(operation.summary).trim() || string(operation.operationId).trim() || `${method} ${path}`;
      const [tag] = Array.isArray(operation.tags) ? operation.tags.map((text) => string(text).trim()) : [];
      const folder = tag ? folderOf(tag) : root;
      folder.requests.push({ name, request: reader.request(method, path, item, operation) });
    }
  }
  root.folders = Array.from(byTag.values()).filter((folder) => folder.requests.length);
  return root;
}

class Reader {
  private values = 0;

  constructor(
    private readonly document: Dict,
    private readonly notes: Notes,
  ) {}

  /** Follows `$ref`. What stands next to it adds to it. */
  resolved(value: unknown): Dict {
    let item = dict(value);
    for (let step = 0; typeof item.$ref === "string" && step < 20; step += 1) {
      const { $ref, ...rest } = item;
      item = { ...this.target($ref as string), ...rest };
    }
    return item;
  }

  private target(reference: string): Dict {
    if (!reference.startsWith("#/")) {
      this.notes.add("Parts that are in other files are left out.");
      return {};
    }
    let at: unknown = this.document;
    for (const part of reference.slice(2).split("/")) {
      let key = part;
      try {
        key = decodeURIComponent(part);
      } catch {
        // Written as it is.
      }
      key = key.replaceAll("~1", "/").replaceAll("~0", "~");
      at = Array.isArray(at) ? at[Number(key)] : isDict(at) && Object.hasOwn(at, key) ? at[key] : undefined;
    }
    return dict(at);
  }

  private environments(...places: Dict[]): CurlEnvironment[] {
    const servers = places.map((place) => dicts(place.servers)).find((list) => list.length) ?? [];
    const names = new Set<string>();
    return servers.map((server) => {
      const variables = dict(server.variables);
      let url = string(server.url).replace(/\{([^{}]+)\}/g, (all: string, name: string) => string(dict(variables[name]).default) || all);
      // Next to the document, whose own place is not known.
      if (!/^([a-z][a-z\d+.-]*:\/\/|\{)/i.test(url)) url = `${LOCAL}/${url.replace(/^\.?\/+/, "")}`;
      url = url.replace(/\/+$/, "");
      const base = string(server.description).trim() || url;
      let name = base;
      for (let count = 2; names.has(name); count += 1) name = `${base} (${count})`;
      names.add(name);
      return { name, url };
    });
  }

  request(method: string, path: string, item: Dict, operation: Dict): CurlRequest {
    const request: CurlRequest = { ...emptyRequest(), method };
    request.environments = this.environments(operation, item, this.document);
    const first = request.environments.find((one) => !isProduction(one.name)) ?? request.environments.at(0);
    request.environment = first?.name ?? null;
    request.url = (first?.url ?? LOCAL) + path;

    const parameters = new Map<string, Dict>();
    for (const value of [item.parameters, operation.parameters].flatMap(dicts)) {
      const parameter = this.resolved(value);
      parameters.set(`${string(parameter.in)} ${string(parameter.name)}`, parameter);
    }
    for (const parameter of parameters.values()) this.addParameter(request, parameter);
    this.addSecurity(request, operation.security ?? this.document.security);
    this.addBody(request, this.resolved(operation.requestBody));
    return request;
  }

  private addParameter(request: CurlRequest, parameter: Dict): void {
    const name = string(parameter.name);
    const media = isDict(parameter.content) ? dict(Object.values(parameter.content)[0]) : parameter;
    const schema = this.resolved(media.schema);
    const given = this.exampleOf(media) ?? this.exampleOf(schema) ?? schema.default;
    const enabled = parameter.required === true;
    const text = Array.isArray(given) ? given.map(string).join(",") : string(given);
    if (parameter.in === "path") {
      if (text) request.variables[name] = text;
    } else if (parameter.in === "query") {
      const several = Array.isArray(given) && given.length && parameter.explode !== false ? given.map(string) : [text];
      request.params.push(...several.map((value) => ({ name, value, enabled })));
    } else if (parameter.in === "cookie") {
      request.headers.push({ name: "Cookie", value: `${name}=${text}`, enabled });
    } else if (parameter.in === "header" && !/^(accept|content-type|authorization)$/i.test(name)) {
      request.headers.push({ name, value: text, enabled });
    }
  }

  /** Only the places for the keys: a document has no keys in it. */
  private addSecurity(request: CurlRequest, security: unknown): void {
    const [first] = dicts(security).filter((item) => Object.keys(item).length);
    for (const key of Object.keys(first ?? {})) {
      const scheme = this.resolved(dict(dict(this.document.components).securitySchemes)[key]);
      const add = (list: CurlField[], name: string, value: string): void => {
        if (name && !list.some((field) => field.name === name)) list.push({ name, value, enabled: false });
      };
      if (scheme.type === "apiKey") {
        const name = string(scheme.name);
        if (scheme.in === "query") add(request.params, name, "");
        else if (scheme.in === "cookie") request.headers.push({ name: "Cookie", value: `${name}=`, enabled: false });
        else add(request.headers, name, "");
      } else if (scheme.type === "http" && string(scheme.scheme).toLowerCase() === "basic") {
        add(request.headers, "Authorization", "Basic ");
      } else if (["http", "oauth2", "openIdConnect"].includes(string(scheme.type))) {
        add(request.headers, "Authorization", "Bearer ");
      }
    }
  }

  private addBody(request: CurlRequest, body: Dict): void {
    const content = dict(body.content);
    const types = Object.keys(content);
    if (!types.length) return;
    const isJson = (type: string): boolean => /[/+]json\b/i.test(type);
    const type = types.find(isJson) ?? types.find((name) => name.includes("*")) ?? types.find((name) => name.startsWith(FORM)) ?? types[0];
    if (/^(multipart\/|application\/octet-stream|image\/)/i.test(type)) return this.notes.add(NOTES.files);
    const media = this.resolved(content[type]);
    this.values = 0;
    const value = this.exampleOf(media) ?? this.sample(media.schema, []);
    if (type.startsWith(FORM)) {
      const pairs = Object.entries(dict(value)).map(([name, inner]) => [name, string(inner)]);
      request.body = typeof value === "string" ? value : new URLSearchParams(pairs).toString();
    } else if (isJson(type) || type.includes("*")) {
      // An example can be written as the text of a body.
      request.body = typeof value === "string" && /^\s*[[{]/.test(value) ? value : JSON.stringify(value, null, 2);
    } else request.body = isDict(value) || Array.isArray(value) ? "" : string(value);
    const sent = type.includes("*") ? "application/json" : type;
    request.headers.unshift({ name: "Content-Type", value: sent, enabled: true });
  }

  /** What the document gives as an example of a value, a parameter or a type. */
  private exampleOf(item: Dict): unknown {
    if (item.example !== undefined) return item.example;
    // A list belongs to a type, an object with names to all others.
    if (Array.isArray(item.examples)) return item.examples[0];
    if (isDict(item.examples)) return this.resolved(Object.values(item.examples)[0]).value;
    return undefined;
  }

  /** `trail` has the references that led here, so that a type inside itself ends. */
  private sample(value: unknown, trail: string[]): unknown {
    this.values += 1;
    if (this.values > MAX_VALUES) {
      if (this.values === MAX_VALUES + 1) this.notes.add("Bodies with too many values are cut short.");
      return null;
    }
    let schema = dict(value);
    while (typeof schema.$ref === "string") {
      const { $ref, ...rest } = schema;
      if (trail.includes($ref as string)) return null;
      trail = [...trail, $ref as string];
      schema = { ...this.target($ref as string), ...rest };
    }
    const example = this.exampleOf(schema) ?? schema.default ?? schema.const;
    if (example !== undefined) return example;
    if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];

    const parts = dicts(schema.allOf);
    const choices = [...dicts(schema.oneOf), ...dicts(schema.anyOf)].filter((choice) => choice.type !== "null");
    if (choices.length) parts.push(choices[0]);
    if (parts.length) {
      const { allOf: _all, oneOf: _one, anyOf: _any, ...own } = schema;
      const samples = parts.map((part) => this.sample(part, trail));
      if (isDict(own.properties)) samples.push(this.sample({ ...own, type: "object" }, trail));
      const objects = samples.filter(isDict);
      return objects.length ? Object.assign({}, ...objects) : (samples[0] ?? null);
    }

    const types = [schema.type].flat().map(string);
    const type = types.find((name) => name && name !== "null");
    if (type === "array" || (!type && isDict(schema.items))) {
      const items = dicts(schema.prefixItems);
      const inner = (items.length ? items : [schema.items]).map((item) => this.sample(item, trail));
      return inner.length === 1 && inner[0] === null ? [] : inner;
    }
    if (type === "object" || (!type && isDict(schema.properties))) {
      const fields = Object.entries(dict(schema.properties)).filter(([, field]) => this.resolved(field).readOnly !== true);
      if (fields.length) return Object.fromEntries(fields.map(([name, field]) => [name, this.sample(field, trail)]));
      const others = schema.additionalProperties;
      return isDict(others) && Object.keys(others).length ? { key: this.sample(others, trail) } : {};
    }
    if (type === "integer" || type === "number") return typeof schema.minimum === "number" ? schema.minimum : 0;
    if (type === "boolean") return false;
    return type === "string" ? textOf(string(schema.format)) : null;
  }
}

/** The same values as `example.rs` gives. */
function textOf(format: string): string {
  const values: Record<string, string> = {
    date: "2026-01-01",
    time: "00:00:00",
    "date-time": "2026-01-01T00:00:00Z",
    uuid: "00000000-0000-0000-0000-000000000000",
  };
  return values[format] ?? "string";
}
