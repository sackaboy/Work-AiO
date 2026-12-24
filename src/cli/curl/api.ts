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
}

export interface CurlApi {
  /** The HTTP annotations in a file, whose text may not be saved. */
  listRunPoints(target: Target, path: string, text: string): Promise<RunPoint[]>;
  /** `index` is the place of the path in an annotation that has several. */
  prepareRequest(target: Target, path: string, text: string, line: number, index: number): Promise<PreparedRequest>;
  /** `id` is for stopping it. */
  sendRequest(id: string, request: Outgoing): Promise<Answer>;
  stopRequest(id: string): Promise<void>;
  listCurl(): Promise<SavedCurl>;
  /** Resolves to its id. */
  saveCurlRequest(input: SavedRequest): Promise<number>;
  deleteCurlRequest(id: number): Promise<void>;
  /** Resolves to its id. */
  saveCurlFolder(input: { id: number | null; parent_id: number | null; name: string }): Promise<number>;
  /** What is in the folder moves up. */
  deleteCurlFolder(id: number): Promise<void>;
}

export const tauriCurlApi: CurlApi = {
  listRunPoints: ({ spaceId, project }, path, text) => invoke("list_run_points", { spaceId, project, path, text }),
  prepareRequest: ({ spaceId, project }, path, text, line, index) =>
    invoke("prepare_request", { spaceId, project, path, text, line, index }),
  sendRequest: (id, request) => invoke("send_request", { id, request }),
  stopRequest: (id) => invoke("stop_request", { id }),
  listCurl: () => invoke("list_curl"),
  saveCurlRequest: (input) => invoke("save_curl_request", { input }),
  deleteCurlRequest: (id) => invoke("delete_curl_request", { id }),
  saveCurlFolder: (input) => invoke("save_curl_folder", { input }),
  deleteCurlFolder: (id) => invoke("delete_curl_folder", { id }),
};
