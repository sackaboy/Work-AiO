import { invoke } from "@tauri-apps/api/core";

import type { Folder } from "../../types";
import type { Target } from "../api";

/** A query parameter or a header. Only an enabled one is sent. */
export interface CurlField {
  name: string;
  value: string;
  enabled: boolean;
}

export interface CurlEnvironment {
  name: string;
  url: string;
  /** The path of the method there, when the settings make it another one in each environment. */
  path?: string;
  /** Those that the settings say, which can be others in each environment. */
  headers?: CurlField[];
}

export interface CurlRequest {
  method: string;
  /** Can have variables, as in `/orders/{id}`. */
  url: string;
  /** What the user filled in for the variables. */
  variables: Record<string, string>;
  params: CurlField[];
  headers: CurlField[];
  body: string;
  /** Where the service runs, when the request comes from a client. */
  environments: CurlEnvironment[];
  /** The one that `url` starts with. */
  environment: string | null;
  /** The method that it was made from. Not there when the user wrote or imported it. */
  source?: CodeSource;
}

/** A method in the code of a project. */
export interface CodeSource {
  space_id: number;
  project: string | null;
  /** The folder of the project. Not there in requests that were saved before it was kept. */
  root?: string;
  path: string;
  class: string;
  function: string;
  /** With `url` it tells methods of the same name apart. */
  method: string;
  url: string;
  parameters?: string;
}

/** A folder of a file that is imported, with all that is in it. */
export interface ImportFolder {
  name: string;
  folders: ImportFolder[];
  requests: Array<{ name: string; request: CurlRequest }>;
}

/** An annotation that can be run. */
export interface RunPoint {
  line: number;
  method: string;
  urls: string[];
}

/** A request made from the code. */
export interface PreparedRequest {
  name: string;
  request: CurlRequest;
  /** What the code did not tell. */
  notes: string[];
}

export interface SavedRequest {
  /** Null for a new one. */
  id: number | null;
  folder_id: number | null;
  name: string;
  request: CurlRequest;
}

/** A value that fills in what has its name in the requests made from code. */
export interface CurlSample {
  name: string;
  value: string;
}

/** A request that was sent, as the history lists it. */
export interface SentRequest {
  id: number;
  name: string;
  method: string;
  /** With everything filled in. */
  url: string;
  /** Null when there was no answer. */
  status: number | null;
  /** In UTC. */
  sent_at: string;
}

export type SentInput = Pick<SentRequest, "name" | "sent_at"> & { request: CurlRequest };

export interface SavedCurl {
  folders: Folder[];
  requests: SavedRequest[];
}

export interface Outgoing {
  method: string;
  url: string;
  headers: Array<[name: string, value: string]>;
  body: string;
}

export interface Answer {
  status: number;
  reason: string;
  headers: Array<[name: string, value: string]>;
  body: string;
  /** The body is not text and is left out. */
  binary: boolean;
  /** Only the start of the body is here. */
  truncated: boolean;
  size: number;
  ms: number;
  /** Why the request is not in the history as it should be. */
  history_problem?: string | null;
}

export interface CurlApi {
  /** The HTTP annotations in a file, whose text may not be saved. */
  listRunPoints(target: Target, path: string, text: string): Promise<RunPoint[]>;
  /** `index` is the place of the path in an annotation that has several. */
  prepareRequest(target: Target, path: string, text: string, line: number, index: number): Promise<PreparedRequest>;
  /**
   * The line of the method that a request was made from, or null when its file does not have it
   * any more. Without `text`, which the editor shows, the file is read.
   */
  findRequestCode(source: CodeSource, text: string | null): Promise<number | null>;
  /** `id` is for stopping it. `sent` goes to the history, unless the request cannot be sent. */
  sendRequest(id: string, request: Outgoing, sent: SentInput): Promise<Answer>;
  stopRequest(id: string): Promise<void>;
  listCurlSamples(): Promise<CurlSample[]>;
  /** They take the place of all that were kept before. */
  saveCurlSamples(samples: CurlSample[]): Promise<void>;
  listCurl(): Promise<SavedCurl>;
  /** Resolves to its id. */
  saveCurlRequest(input: SavedRequest): Promise<number>;
  /** Adds all of it or nothing. */
  importCurl(folders: ImportFolder[]): Promise<void>;
  /** Asks where to save a file. Resolves to its name, or null when the user cancels. */
  saveCurlExport(name: string, text: string): Promise<string | null>;
  deleteCurlRequest(id: number): Promise<void>;
  /** Resolves to its id. */
  saveCurlFolder(input: { id: number | null; parent_id: number | null; name: string }): Promise<number>;
  /** What is in the folder moves up. */
  deleteCurlFolder(id: number): Promise<void>;
  /** The last one comes first. */
  listCurlHistory(): Promise<SentRequest[]>;
  /** The request as it was sent. */
  readCurlHistory(id: number): Promise<CurlRequest>;
  /** Null removes all of them. */
  deleteCurlHistory(id: number | null): Promise<void>;
}

export const tauriCurlApi: CurlApi = {
  listRunPoints: ({ spaceId, project }, path, text) => invoke("list_run_points", { spaceId, project, path, text }),
  prepareRequest: ({ spaceId, project }, path, text, line, index) =>
    invoke("prepare_request", { spaceId, project, path, text, line, index }),
  findRequestCode: ({ space_id, project, root, ...place }, text) =>
    invoke("find_request_code", { spaceId: space_id, project, root, place, text }),
  sendRequest: (id, request, sent) => invoke("send_request", { id, request, sent }),
  stopRequest: (id) => invoke("stop_request", { id }),
  listCurlSamples: () => invoke("list_curl_samples"),
  saveCurlSamples: (samples) => invoke("save_curl_samples", { samples }),
  listCurl: () => invoke("list_curl"),
  saveCurlRequest: (input) => invoke("save_curl_request", { input }),
  importCurl: (folders) => invoke("import_curl", { folders }),
  saveCurlExport: (name, text) => invoke("save_curl_export", { name, text }),
  deleteCurlRequest: (id) => invoke("delete_curl_request", { id }),
  saveCurlFolder: (input) => invoke("save_curl_folder", { input }),
  deleteCurlFolder: (id) => invoke("delete_curl_folder", { id }),
  listCurlHistory: () => invoke("list_curl_history"),
  readCurlHistory: (id) => invoke("read_curl_history", { id }),
  deleteCurlHistory: (id) => invoke("delete_curl_history", { id }),
};
