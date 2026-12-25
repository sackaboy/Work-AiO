import { invoke } from "@tauri-apps/api/core";

export interface Plugin {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
}

export interface PluginsApi {
  listPlugins(): Promise<Plugin[]>;
  setPluginEnabled(id: string, enabled: boolean): Promise<void>;
}

export const tauriPluginsApi: PluginsApi = {
  listPlugins: () => invoke("list_plugins"),
  setPluginEnabled: (id, enabled) => invoke("set_plugin_enabled", { id, enabled }),
};
