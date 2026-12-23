import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/latin-ext-700.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import "@fontsource/jetbrains-mono/vietnamese-700.css";
import "@xterm/xterm/css/xterm.css";
import "./cli.css";

import { tauriCliApi } from "./api";
import { createCliApp } from "./app";

createCliApp(document.querySelector<HTMLDivElement>("#cli")!, tauriCliApi);
