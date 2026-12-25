import type { CurlField, CurlRequest, ImportFolder } from "./api";
import { readOpenApi } from "./openapi";
import { emptyRequest, METHODS } from "./pane";

/** What a file has for CarsonCurl. */
export interface Imported {
  folders: ImportFolder[];
  /** What could not be taken over. */
  notes: string[];
}

export type Dict = Record<string, unknown>;

export const isDict = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const dict = (value: unknown): Dict => (isDict(value) ? value : {});
export const dicts = (value: unknown): Dict[] => (Array.isArray(value) ? value.filter(isDict) : []);
/** Before a number that JavaScript would round. It is kept as a text until it is written again. */
const LONG = "\u0001";
const JSON_VALUE = /"(?:\\.|[^"\\])*"|-?\d[\d.eE+-]*/g;
const isLong = (token: string): boolean => !token.startsWith('"') && token.length > 15 && String(Number(token)) !== token;

export const jsonOf = (value: unknown, indent?: number): string =>
  JSON.stringify(value, null, indent).replace(/"\\u0001([^"\\]+)"/g, "$1");

export const string = (value: unknown): string =>
  value === undefined || value === null ? "" : typeof value === "object" ? jsonOf(value) : String(value).replace(LONG, "");

/** Counts what is left out, so that each thing is told once. */
export class Notes {
  private readonly counts = new Map<string, number>();

  add(text: string): void {
    this.counts.set(text, (this.counts.get(text) ?? 0) + 1);
  }

  list(): string[] {
    return Array.from(this.counts, ([text, count]) => (count > 1 ? `${text} (${count} times)` : text));
  }
}

export const NOTES = {
  files: "Bodies with files or form-data are left out: they cannot be sent yet.",
  graphql: "GraphQL is left out.",
  scripts: "Scripts that run before or after a request are left out.",
  method: "Requests with a method that is not known here are left out.",
  unknown: "Some variables have no value in the file. Fill them in where {{name}} or {name} is shown.",
};
export const FORM = "application/x-www-form-urlencoded";

export const hasHeader = (headers: CurlField[], name: string): boolean =>
  headers.some((header) => header.enabled && header.name.toLowerCase() === name.toLowerCase());

/** Finds out by itself what kind of file it is. Throws when it is none that is known. */
export async function readCollection(text: string): Promise<Imported> {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(JSON_VALUE, (token) => (isLong(token) ? JSON.stringify(LONG + token) : token)));
  } catch (jsonError) {
    if (/^\s*[[{]/.test(text)) throw new Error(`This file is not valid JSON: ${(jsonError as Error).message}`);
    const { parse } = await import("yaml");
    try {
      // Large documents repeat a part often. A limit stays: such parts can be nested without end.
      const exact = (_key: unknown, value: unknown): unknown =>
        typeof value !== "bigint" ? value : isLong(String(value)) ? LONG + value : Number(value);
      data = parse(text, exact, { maxAliasCount: 10_000, intAsBigInt: true });
    } catch (yamlError) {
      throw new Error(`This file is not valid YAML: ${(yamlError as Error).message}`);
    }
  }
  const notes = new Notes();
  const folders = read(data, notes);
  if (!folders.some((folder) => countRequests(folder) > 0)) throw new Error("There are no requests in this file.");
  return { folders, notes: notes.list() };
}

export const countRequests = (folder: ImportFolder): number =>
  folder.folders.reduce((sum, inner) => sum + countRequests(inner), folder.requests.length);

function read(data: unknown, notes: Notes): ImportFolder[] {
  const all = dicts(Array.isArray(data) ? data : [data]);
  const [first] = all;
  if (first && all.length === 1) {
    if (/^3\./.test(string(first.openapi))) return [readOpenApi(first, notes)];
    if (first.swagger) throw new Error("This is Swagger 2.0. Convert it to OpenAPI 3 first.");
    // As the API of Postman gives it.
    const postman = isDict(first.collection) ? first.collection : first;
    if (isDict(postman.info) && Array.isArray(postman.item)) return [readPostman(postman, notes)];
    if (Array.isArray(first.order) && Array.isArray(first.requests)) {
      throw new Error("This is Postman Collection v1. Export it as v2.1.");
    }
  }
  if (all.length && all.every((item) => Array.isArray(item.requests) && Array.isArray(item.folders))) {
    const top: Scope = { values: {}, headers: [], auth: null };
    return all.map((item) => hoppscotchFolder(item, top, notes));
  }
  throw new Error("This is not a file of Hoppscotch, Postman (v2) or OpenAPI 3.");
}

// ---------- what folders give to the requests in them ----------

interface Scope {
  /** Variables that have a value. */
  values: Record<string, string>;
  headers: CurlField[];
  auth: Auth | null;
}

type Auth =
  | { kind: "bearer"; token: string }
  | { kind: "basic"; user: string; password: string }
  | { kind: "key"; name: string; value: string; query: boolean; encoded: boolean }
  | { kind: "other"; name: string };

const VARIABLE = /\{\{([^{}]+)\}\}|<<([^<>]+)>>/g;
const hasVariable = (text: string): boolean => text.search(VARIABLE) >= 0;

/** Puts in the variables that have a value. One can be made of others; a circle has to end. */
function fill(text: string, values: Scope["values"], depth = 0): string {
  return text.replace(VARIABLE, (all: string, first?: string, second?: string) => {
    const name = (first ?? second ?? "").trim();
    return Object.hasOwn(values, name) && depth < 5 ? fill(values[name], values, depth + 1) : all;
  });
}

/** The variables that are left become those of an address here, as in `{id}`. */
function fillUrl(text: string, values: Scope["values"]): string {
  return fill(text, values).replace(VARIABLE, (_, first?: string, second?: string) => `{${(first ?? second ?? "").trim()}}`);
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function fieldOf(name: unknown, value: unknown, enabled: boolean, scope: Scope, notes: Notes): CurlField {
  const made = { name: fill(string(name), scope.values), value: fill(string(value), scope.values) };
  const unknown = hasVariable(made.name + made.value);
  if (unknown && enabled) notes.add(NOTES.unknown);
  return { ...made, enabled: enabled && !unknown };
}

/** For what is encoded in the file: that is done again when it is sent. */
function queryOf(name: unknown, value: unknown, enabled: boolean, scope: Scope, notes: Notes): CurlField {
  const field = fieldOf(name, value, enabled, scope, notes);
  return { ...field, name: decoded(field.name), value: decoded(field.value) };
}

function base64(text: string): string {
  return btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
}

function addAuth(request: CurlRequest, scope: Scope, notes: Notes): void {
  const { auth, values } = scope;
  if (!auth) return;
  if (auth.kind === "other") return notes.add(`Sign-in with ${auth.name} is left out.`);
  if (auth.kind === "key") {
    if (!auth.name) return;
    const read = auth.encoded ? queryOf : fieldOf;
    if (auth.query) request.params.push(read(auth.name, auth.value, true, scope, notes));
    else if (!hasHeader(request.headers, auth.name)) {
      request.headers.push(fieldOf(auth.name, auth.value, true, scope, notes));
    }
    return;
  }
  if (hasHeader(request.headers, "Authorization")) return;
  let value: string;
  if (auth.kind === "bearer") value = `Bearer ${auth.token}`;
  else {
    const pair = fill(`${auth.user}:${auth.password}`, values);
    value = `Basic ${hasVariable(pair) ? pair : base64(pair)}`;
  }
  request.headers.push(fieldOf("Authorization", value, true, scope, notes));
}

function setBody(request: CurlRequest, body: string, type: string | null, scope: Scope, notes: Notes): void {
  request.body = fill(body, scope.values);
  if (hasVariable(request.body)) notes.add(NOTES.unknown);
  if (request.body && type && !hasHeader(request.headers, "Content-Type")) {
    request.headers.unshift({ name: "Content-Type", value: type, enabled: true });
  }
}

/** Encodes a text for an address or a form, but not the variables that are left in it. */
export const encoded = (text: string): string =>
  text
    .split(/(\{\{[^{}]+\}\}|<<[^<>]+>>)/)
    .map((part, index) => (index % 2 ? part : encodeURIComponent(part)))
    .join("");

const formBody = (fields: CurlField[]): string =>
  fields
    .filter((field) => field.enabled && field.name)
    .map((field) => `${encoded(field.name)}=${encoded(field.value)}`)
    .join("&");

function methodOf(value: unknown, notes: Notes): string | null {
  const method = (string(value) || "GET").toUpperCase();
  if (METHODS.includes(method)) return method;
  notes.add(NOTES.method);
  return null;
}

// ---------- Postman ----------

/** Those of v2.1 are a list, those of v2.0 an object. */
function postmanAuth(value: unknown, parent: Auth | null): Auth | null {
  if (!isDict(value)) return parent;
  const type = string(value.type);
  if (!type || type === "noauth") return null;
  const given = value[type];
  const details = Array.isArray(given)
    ? Object.fromEntries(dicts(given).map((item) => [string(item.key), item.value]))
    : dict(given);
  if (type === "bearer") return { kind: "bearer", token: string(details.token) };
  if (type === "basic") {
    return { kind: "basic", user: string(details.username), password: string(details.password) };
  }
  if (type === "apikey") {
    return { kind: "key", name: string(details.key), value: string(details.value), query: details.in === "query", encoded: true };
  }
  return { kind: "other", name: type };
}

function postmanScope(item: Dict, parent: Scope): Scope {
  const own = dicts(item.variable)
    .filter((variable) => !variable.disabled && string(variable.value))
    .map((variable) => [string(variable.key ?? variable.id), string(variable.value)]);
  return {
    values: { ...parent.values, ...Object.fromEntries(own) },
    headers: [],
    auth: postmanAuth(item.auth, parent.auth),
  };
}

function noteScripts(item: Dict, notes: Notes): void {
  const has = dicts(item.event).some((event) => {
    const { exec } = dict(event.script);
    return (Array.isArray(exec) ? exec.join("") : string(exec)).trim();
  });
  if (has) notes.add(NOTES.scripts);
}

function readPostman(collection: Dict, notes: Notes): ImportFolder {
  const top: Scope = { values: {}, headers: [], auth: null };
  return postmanFolder(collection, string(dict(collection.info).name), top, notes);
}

function postmanFolder(folder: Dict, name: string, parent: Scope, notes: Notes): ImportFolder {
  const scope = postmanScope(folder, parent);
  noteScripts(folder, notes);
  const made: ImportFolder = { name: name.trim() || "Postman", folders: [], requests: [] };
  for (const item of dicts(folder.item)) {
    const own = string(item.name).trim();
    if (Array.isArray(item.item)) made.folders.push(postmanFolder(item, own || "Folder", scope, notes));
    else if (item.request) {
      noteScripts(item, notes);
      const request = postmanRequest(item.request, scope, notes);
      if (request) made.requests.push({ name: own || `${request.method} ${request.url}`, request });
    }
  }
  return made;
}

/** The text of an address that is only there in parts. */
function postmanUrl(url: Dict): string {
  const joined = (value: unknown, by: string): string =>
    Array.isArray(value) ? value.map((part) => string(isDict(part) ? part.value : part)).join(by) : string(value);
  const host = joined(url.host, ".");
  const path = joined(url.path, "/").replace(/^\//, "");
  return `${url.protocol ? `${string(url.protocol)}://` : ""}${host}${url.port ? `:${string(url.port)}` : ""}${path ? `/${path}` : ""}`;
}

function postmanRequest(source: unknown, parent: Scope, notes: Notes): CurlRequest | null {
  // The short form is only an address.
  const item = isDict(source) ? source : { url: source };
  const method = methodOf(item.method, notes);
  if (!method) return null;
  const scope: Scope = { ...parent, auth: postmanAuth(item.auth, parent.auth) };
  const request: CurlRequest = { ...emptyRequest(), method };

  const url = dict(item.url);
  let raw = isDict(item.url) ? string(url.raw) || postmanUrl(url) : string(item.url);
  raw = raw.replace(/#.*$/s, "");
  let query = "";
  const mark = raw.indexOf("?");
  if (mark >= 0) [raw, query] = [raw.slice(0, mark), raw.slice(mark)];
  if (Array.isArray(url.query)) {
    request.params = dicts(url.query)
      .filter((field) => string(field.key))
      .map((field) => queryOf(field.key, field.value, !field.disabled, scope, notes));
    query = "";
  }
  // `/orders/:id`
  raw = raw.replace(/(?<!\/)\/:([^/{}]+)/g, "/{$1}");
  request.url = fillUrl(raw + query, scope.values);
  for (const variable of dicts(url.variable)) {
    const value = fill(string(variable.value), scope.values);
    if (value && !hasVariable(value)) request.variables[string(variable.key ?? variable.id)] = decoded(value);
  }

  request.headers = Array.isArray(item.header)
    ? dicts(item.header).map((field) => fieldOf(field.key, field.value, !field.disabled, scope, notes))
    : string(item.header)
        .split(/\r?\n/)
        .filter((line) => line.includes(":"))
        .map((line) => {
          const at = line.indexOf(":");
          return fieldOf(line.slice(0, at).trim(), line.slice(at + 1).trim(), true, scope, notes);
        });

  const body = dict(item.body);
  if (!body.disabled) {
    if (body.mode === "raw") {
      const language = string(dict(dict(body.options).raw).language);
      const types: Record<string, string> = {
        json: "application/json",
        xml: "application/xml",
        html: "text/html",
        javascript: "application/javascript",
      };
      setBody(request, string(body.raw), types[language] ?? "text/plain", scope, notes);
    } else if (body.mode === "urlencoded") {
      const fields = dicts(body.urlencoded).map((field) => ({
        name: fill(string(field.key), scope.values),
        value: fill(string(field.value), scope.values),
        enabled: !field.disabled,
      }));
      if (fields.some((field) => field.enabled && hasVariable(field.name + field.value))) notes.add(NOTES.unknown);
      setBody(request, formBody(fields), FORM, scope, notes);
    } else if (body.mode === "graphql") notes.add(NOTES.graphql);
    else if (body.mode) notes.add(NOTES.files);
  }
  addAuth(request, scope, notes);
  return request;
}

// ---------- Hoppscotch ----------

function hoppscotchAuth(value: unknown, parent: Auth | null): Auth | null {
  if (!isDict(value) || value.authType === "inherit") return parent;
  const type = string(value.authType);
  if (value.authActive === false || !type || type === "none") return null;
  if (type === "bearer") return { kind: "bearer", token: string(value.token) };
  if (type === "basic") return { kind: "basic", user: string(value.username), password: string(value.password) };
  if (type === "api-key") {
    // Written as `QUERY_PARAMS` or, in older files, as `Query params`.
    const query = /query/i.test(string(value.addTo));
    return { kind: "key", name: string(value.key), value: string(value.value), query, encoded: false };
  }
  return { kind: "other", name: type };
}

function hoppscotchValues(variables: unknown): Record<string, string> {
  const found = dicts(variables).map((item) => [
    string(item.key),
    string(item.currentValue) || string(item.initialValue) || string(item.value),
  ]);
  return Object.fromEntries(found.filter(([name, value]) => name && value));
}

function hoppscotchFolder(folder: Dict, parent: Scope, notes: Notes): ImportFolder {
  const own = dicts(folder.headers);
  const scope: Scope = {
    values: { ...parent.values, ...hoppscotchValues(folder.variables) },
    headers: parent.headers,
    auth: hoppscotchAuth(folder.auth, parent.auth),
  };
  const headers = own.map((item) => ({ name: string(item.key), value: string(item.value), enabled: item.active !== false }));
  scope.headers = [...parent.headers.filter((header) => !hasHeader(headers, header.name)), ...headers];
  return {
    name: string(folder.name).trim() || "Hoppscotch",
    folders: dicts(folder.folders).map((inner) => hoppscotchFolder(inner, scope, notes)),
    requests: dicts(folder.requests).flatMap((item) => {
      const request = hoppscotchRequest(item, scope, notes);
      return request ? [{ name: string(item.name).trim() || `${request.method} ${request.url}`, request }] : [];
    }),
  };
}

function hoppscotchRequest(item: Dict, parent: Scope, notes: Notes): CurlRequest | null {
  if (typeof item.endpoint !== "string") {
    notes.add(NOTES.graphql);
    return null;
  }
  const method = methodOf(item.method, notes);
  if (!method) return null;
  if (string(item.preRequestScript).trim() || string(item.testScript).trim()) notes.add(NOTES.scripts);
  const variables = hoppscotchValues(dicts(item.requestVariables).filter((variable) => variable.active !== false));
  const scope: Scope = {
    values: { ...parent.values, ...variables },
    headers: parent.headers,
    auth: hoppscotchAuth(item.auth, parent.auth),
  };
  const request: CurlRequest = { ...emptyRequest(), method };
  // Those of the request itself stay variables of the address, which can be filled in anew.
  const outer = Object.fromEntries(Object.entries(parent.values).filter(([name]) => !Object.hasOwn(variables, name)));
  request.url = fillUrl(item.endpoint, outer);
  for (const name of Object.keys(variables)) {
    const value = fill(variables[name], scope.values);
    if (request.url.includes(`{${name}}`) && !hasVariable(value)) request.variables[name] = value;
  }
  request.params = dicts(item.params)
    .filter((field) => string(field.key))
    .map((field) => fieldOf(field.key, field.value, field.active !== false, scope, notes));
  const own = dicts(item.headers)
    .filter((field) => string(field.key))
    .map((field) => fieldOf(field.key, field.value, field.active !== false, scope, notes));
  request.headers = [
    ...scope.headers
      .filter((header) => header.name && !hasHeader(own, header.name))
      .map((header) => fieldOf(header.name, header.value, header.enabled, scope, notes)),
    ...own,
  ];

  const { contentType, body } = dict(item.body);
  const type = string(contentType);
  if (type === "multipart/form-data" || (type && body !== null && typeof body !== "string")) notes.add(NOTES.files);
  else if (type === FORM) {
    // One `name: value` in each line; those that are off start with `#`.
    const fields = string(body)
      .split("\n")
      .filter((line) => line.trim() && !line.trim().startsWith("#"))
      .map((line) => {
        const [name, ...rest] = line.split(":");
        const text = (part: string): string => fill(part.trim(), scope.values);
        return { name: text(name), value: text(rest.join(":")), enabled: true };
      });
    if (fields.some((field) => hasVariable(field.name + field.value))) notes.add(NOTES.unknown);
    setBody(request, formBody(fields), FORM, scope, notes);
  } else if (type) setBody(request, string(body), type, scope, notes);
  addAuth(request, scope, notes);
  return request;
}
