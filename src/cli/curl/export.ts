import type { CurlField, CurlRequest, ImportFolder } from "./api";
import { countRequests, type Dict, encoded, FORM, Notes } from "./import";
import { variablesOf } from "./pane";

export const FORMATS = {
  hoppscotch: "Hoppscotch JSON",
  "openapi-json": "OpenAPI 3.1 (JSON)",
  "openapi-yaml": "OpenAPI 3.1 (YAML)",
  postman: "Postman Collection v2.1",
};
export type Format = keyof typeof FORMATS;

export interface Exported {
  text: string;
  extension: "json" | "yaml";
  /** What the file does not have. */
  notes: string[];
}

/** Writes a folder with all that is in it. Without `signIn` keys and tokens are left empty. */
export async function writeCollection(folder: ImportFolder, format: Format, signIn: boolean): Promise<Exported> {
  if (!countRequests(folder)) throw new Error("There are no requests to export.");
  const notes = new Notes();
  const from = prepared(folder, signIn, notes);
  const document =
    format === "postman"
      ? {
          info: { name: from.name, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
          item: postmanItems(from),
        }
      : format === "hoppscotch"
        ? hoppscotchFolder(from)
        : openApi(from, notes);
  if (format !== "openapi-yaml") {
    return { text: `${JSON.stringify(document, null, 2)}\n`, extension: "json", notes: notes.list() };
  }
  const { stringify } = await import("yaml");
  // Older readers take `no` and dates for something else than text.
  const text = stringify(document, { aliasDuplicateObjects: false, lineWidth: 0, compat: "yaml-1.1" });
  return { text, extension: "yaml", notes: notes.list() };
}

// ---------- what all formats need ----------

/** Rather a name too many than a key that gets out. */
const SECRET =
  /authori[sz]ation|authenticat|cookie|token|secret|pass(w|phrase|code)|pwd|credential|session|signature|jwt|key(?!word|board)|(^|[-_.])(auth|pass|otp|pin|sid)([-_.]|$)/i;

/** `userAuth` is read as `user-Auth`. */
const isSecret = (name: string): boolean => SECRET.test(name.replace(/([a-z\d])([A-Z])/g, "$1-$2"));

/** Leaves the names of cookies and the kind of sign-in, which are not secret. */
function withoutSecret(name: string, value: string): string {
  if (/^cookie$/i.test(name)) {
    const names = value.split(";").filter((pair) => pair.includes("="));
    return names.map((pair) => `${pair.slice(0, pair.indexOf("=")).trim()}=`).join("; ");
  }
  return /^(basic|bearer|digest|token) /i.exec(value)?.[0] ?? "";
}

function prepared(folder: ImportFolder, signIn: boolean, notes: Notes): ImportFolder {
  const fieldsOf = (fields: CurlField[]): CurlField[] =>
    fields
      .filter((field) => field.name.trim())
      .map((field) => {
        const name = field.name.trim();
        if (signIn || !field.value || !isSecret(name)) return { ...field, name };
        notes.add("Sign-in values are left empty.");
        return { ...field, name, value: withoutSecret(name, field.value) };
      });
  return {
    name: folder.name,
    folders: folder.folders.map((inner) => prepared(inner, signIn, notes)),
    requests: folder.requests.map(({ name, request }) => ({
      name,
      request: {
        ...request,
        // A setting that is not known, as in `${orders.url}`, is a variable like others.
        url: request.url.trim().replaceAll("${", "{"),
        params: fieldsOf(request.params),
        headers: fieldsOf(request.headers),
        variables: Object.fromEntries(
          Object.entries(request.variables).map(([key, value]) => {
            if (signIn || !value || !isSecret(key)) return [key, value];
            notes.add("Sign-in values are left empty.");
            return [key, ""];
          }),
        ),
      },
    })),
  };
}

const VARIABLE = /\{([^{}]+)\}/g;

/** `http://a.test`, `/orders/{id}` and `x=1` */
function partsOf(url: string): { server: string; path: string; query: string } {
  const [, server, path, query] = /^((?:[^/?#]*:\/\/)?[^/?#]*)([^?#]*)(?:\?([^#]*))?/.exec(url)!;
  return { server, path, query: query ?? "" };
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The parameters that are written into the address. */
const queryFields = (query: string): CurlField[] =>
  query
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf("=");
      const [name, value] = at < 0 ? [pair, ""] : [pair.slice(0, at), pair.slice(at + 1)];
      // In an address a plus stands for a space.
      const text = (part: string): string => decoded(part.replaceAll("+", " "));
      return { name: text(name), value: text(value), enabled: true };
    });

const headerOf = (request: CurlRequest, name: string): string | undefined =>
  request.headers.find((header) => header.enabled && header.name.toLowerCase() === name)?.value.trim();

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The kind of the body, without what follows it, such as the charset. */
function typeOf(request: CurlRequest): string {
  const type = headerOf(request, "content-type")?.split(";")[0].trim().toLowerCase();
  return type || (isJson(request.body) ? "application/json" : "text/plain");
}

// ---------- Postman ----------

const postmanItems = (folder: ImportFolder): Dict[] => [
  ...folder.folders.map((inner) => ({ name: inner.name, item: postmanItems(inner) })),
  ...folder.requests.map(({ name, request }) => ({ name, request: postmanRequest(request) })),
];

function postmanRequest(request: CurlRequest): Dict {
  const { server, path, query } = partsOf(request.url);
  const fill = (text: string): string =>
    text.replace(VARIABLE, (_, name: string) => request.variables[name] || `{{${name}}}`);
  const names = new Set<string>();
  const segments = path
    .split("/")
    .slice(1)
    .map((segment) => {
      // Only a whole part of a path can be filled in for each request.
      const name = /^\{([^{}]+)\}$/.exec(segment)?.[1];
      if (name) names.add(name);
      if (name) return `:${name}`;
      return segment.replace(VARIABLE, (_, key: string) => encodeURIComponent(request.variables[key] ?? "") || `{{${key}}}`);
    });
  const [, protocol, rest] = /^(?:([^/]*):\/\/)?(.*)$/.exec(fill(server))!;
  const [, host, port] = /^(.*?)(?::(\d+))?$/.exec(rest)!;
  const params = [
    ...queryFields(query).map((field) => ({ ...field, name: fill(field.name), value: fill(field.value) })),
    ...request.params,
  ].map(({ name, value, enabled }) => ({
    key: encoded(name),
    value: encoded(value),
    ...(enabled ? {} : { disabled: true }),
  }));
  const sent = params.filter((item) => !("disabled" in item)).map((item) => `${item.key}=${item.value}`);
  const url = {
    raw: [fill(server), ...segments].join("/") + (sent.length ? `?${sent.join("&")}` : ""),
    ...(protocol ? { protocol } : {}),
    host: host.split("."),
    ...(port ? { port } : {}),
    path: segments,
    query: params,
    variable: Array.from(names, (key) => ({ key, value: encoded(request.variables[key] ?? "") })),
  };
  const language = { "application/json": "json", "application/xml": "xml", "text/html": "html" }[typeOf(request)] ?? "text";
  return {
    method: request.method,
    header: request.headers.map(({ name, value, enabled }) => ({
      key: name,
      value,
      ...(enabled ? {} : { disabled: true }),
    })),
    url,
    ...(request.body ? { body: { mode: "raw", raw: request.body, options: { raw: { language } } } } : {}),
  };
}

// ---------- Hoppscotch ----------

/** The kinds of a body that it knows. */
const HOPPSCOTCH_TYPES = [
  "application/json",
  "application/ld+json",
  "application/hal+json",
  "application/vnd.api+json",
  "application/xml",
  "text/xml",
  "text/html",
  "text/plain",
];
/** The sign-in is in the headers already. */
const NO_AUTH = { authType: "none", authActive: true };

/** In versions that Hoppscotch has read for long; it brings them up to date by itself. */
const hoppscotchFolder = (folder: ImportFolder): Dict => ({
  v: 2,
  name: folder.name,
  folders: folder.folders.map(hoppscotchFolder),
  requests: folder.requests.map(({ name, request }) => hoppscotchRequest(name, request)),
  auth: NO_AUTH,
  headers: [],
});

/** One `name: value` in each line, or null for a form that cannot be written so. */
function formLines(body: string): string | null {
  const pairs = Array.from(new URLSearchParams(body));
  const fits = pairs.every(
    ([name, value]) => name && !/^#|[:\r\n]/.test(name) && !/[\r\n]/.test(value) && name.trim() === name && value.trim() === value,
  );
  return fits ? pairs.map(([name, value]) => `${name}: ${value}`).join("\n") : null;
}

function hoppscotchRequest(name: string, request: CurlRequest): Dict {
  const type = typeOf(request);
  const fields = (items: CurlField[]) => items.map((item) => ({ key: item.name, value: item.value, active: item.enabled }));
  let { headers } = request;
  let body: Dict = { contentType: null, body: null };
  if (request.body) {
    const form = type === FORM ? formLines(request.body) : null;
    const contentType = form !== null ? FORM : HOPPSCOTCH_TYPES.includes(type) ? type : "text/plain";
    body = { contentType, body: form ?? request.body };
    // It adds this header by itself. Another one takes its place.
    if (headerOf(request, "content-type")?.toLowerCase() === contentType) {
      headers = headers.filter((header) => header.name.toLowerCase() !== "content-type");
    }
  }
  return {
    v: "6",
    name,
    method: request.method,
    endpoint: request.url.replace(VARIABLE, "<<$1>>"),
    params: fields(request.params),
    headers: fields(headers),
    preRequestScript: "",
    testScript: "",
    auth: NO_AUTH,
    body,
    requestVariables: variablesOf(request.url).map((key) => ({ key, value: request.variables[key] ?? "", active: true })),
  };
}

// ---------- OpenAPI ----------

function openApi(root: ImportFolder, notes: Notes): Dict {
  const paths = new Map<string, Dict>();
  /** By their path without the names in it: two that only differ in these are the same. */
  const known = new Map<string, string>();
  const tags: string[] = [];
  const schemes: Dict = {};
  let servers: unknown = null;

  function add(name: string, original: CurlRequest, tag: string): void {
    const { path: written, ...place } = placeOf(original);
    const shape = written.replace(VARIABLE, "{}");
    const path = known.get(shape) ?? written;
    known.set(shape, path);
    const item = paths.get(path) ?? {};
    paths.set(path, item);
    const method = original.method.toLowerCase();
    if (method in item) return notes.add(`OpenAPI has one request for each method and path, so “${name}” is left out.`);
    servers ??= place.servers;
    // The names of the path that was there first.
    const names = variablesOf(path);
    const own = variablesOf(written);
    const variables = Object.fromEntries(names.map((key, index) => [key, original.variables[own[index]] ?? ""]));
    item[method] = {
      summary: name,
      ...(tag ? { tags: [tag] } : {}),
      ...(JSON.stringify(place.servers) === JSON.stringify(servers) ? {} : { servers: place.servers }),
      ...operationOf(original, place.query, variables, schemes, notes),
      responses: { default: { description: "Answer" } },
    };
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  function walk(folder: ImportFolder, tag: string): void {
    for (const { name, request } of folder.requests) add(name, request, tag);
    for (const inner of folder.folders) walk(inner, tag ? `${tag} / ${inner.name}` : inner.name);
  }
  walk(root, "");
  return {
    openapi: "3.1.0",
    info: { title: root.name, version: "1.0.0" },
    servers,
    ...(tags.length ? { tags: tags.map((name) => ({ name })) } : {}),
    paths: Object.fromEntries(paths),
    ...(Object.keys(schemes).length ? { components: { securitySchemes: schemes } } : {}),
  };
}

function placeOf(request: CurlRequest): { servers: Dict[]; path: string; query: string } {
  const serverOf = (url: string): Dict => {
    const names = variablesOf(url);
    return {
      url: /^([^/]*:\/\/|\{)/.test(url) ? url : `http://${url}`,
      ...(names.length
        ? { variables: Object.fromEntries(names.map((name) => [name, { default: request.variables[name] ?? "" }])) }
        : {}),
    };
  };
  const base = request.environments.find((item) => item.name === request.environment)?.url.replaceAll("${", "{");
  const rest = base && request.url.startsWith(base) ? request.url.slice(base.length) : null;
  if (rest !== null && /^($|[/?#])/.test(rest)) {
    const { path, query } = partsOf(rest);
    const servers = request.environments.map((item) => ({
      ...serverOf(item.url.replaceAll("${", "{")),
      description: item.name,
    }));
    return { servers, path: path || "/", query };
  }
  const { server, path, query } = partsOf(request.url);
  return { servers: [serverOf(server)], path: path || "/", query };
}

function operationOf(request: CurlRequest, query: string, variables: Record<string, string>, schemes: Dict, notes: Notes): Dict {
  const parameters: Dict[] = Object.entries(variables).map(([name, value]) => ({
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
    ...(value ? { example: value } : {}),
  }));
  /** A name can be there only once. Several values that are sent become a list, except for cookies. */
  const add = (place: string, fields: CurlField[]): void => {
    const keyOf = ({ name }: CurlField): string => (place === "header" ? name.toLowerCase() : name);
    for (const key of new Set(fields.map(keyOf))) {
      const rows = fields.filter((field) => keyOf(field) === key);
      const required = rows.some((field) => field.enabled);
      const same = rows.filter((field) => field.enabled === required);
      if (place === "cookie" || (place === "header" && !required)) same.length = 1;
      if (same.length < rows.length) notes.add(`OpenAPI has each name once, so other values of “${same[0].name}” are left out.`);
      const values = same.map((field) => field.value);
      parameters.push({
        name: same[0].name,
        in: place,
        required,
        ...(same.length > 1
          ? { schema: { type: "array", items: { type: "string" } }, example: values }
          : { schema: { type: "string" }, ...(values[0] ? { example: values[0] } : {}) }),
      });
    }
  };
  add("query", [...queryFields(query), ...request.params]);

  const headers: CurlField[] = [];
  const cookies: CurlField[] = [];
  const security: Dict[] = [];
  for (const header of request.headers) {
    const name = header.name.toLowerCase();
    if (name === "cookie") {
      cookies.push(...header.value.split(";").filter((pair) => pair.trim()).map((pair) => {
        const [key, ...value] = pair.split("=");
        return { name: key.trim(), value: value.join("=").trim(), enabled: header.enabled };
      }));
    } else if (name === "authorization") {
      const [kind] = header.value.toLowerCase().split(" ");
      const scheme = kind === "bearer" || kind === "basic" ? kind : "authorization";
      schemes[scheme] =
        scheme === "authorization" ? { type: "apiKey", in: "header", name: "Authorization" } : { type: "http", scheme };
      security.push(...(header.enabled ? [] : [{}]), { [scheme]: [] });
      if (header.value.trim().includes(" ") || (scheme === "authorization" && header.value)) {
        notes.add("OpenAPI has no place for the value of Authorization.");
      }
    } else if (name === "accept") notes.add("OpenAPI has no place for the header Accept.");
    else if (name !== "content-type") headers.push(header);
  }
  add("header", headers);
  add("cookie", cookies);
  return {
    ...(parameters.length ? { parameters } : {}),
    ...(security.length ? { security } : {}),
    ...(request.body ? { requestBody: { required: true, content: { [typeOf(request)]: { example: exampleOf(request) } } } } : {}),
  };
}

function exampleOf(request: CurlRequest): unknown {
  const { body } = request;
  const type = typeOf(request);
  // Long numbers would lose their last digits.
  if (/[/+]json$/.test(type) && isJson(body) && !/\d{16}/.test(body)) return JSON.parse(body);
  if (type === FORM) {
    const pairs = Array.from(new URLSearchParams(body));
    if (new Set(pairs.map(([name]) => name)).size === pairs.length) return Object.fromEntries(pairs);
  }
  return body;
}
