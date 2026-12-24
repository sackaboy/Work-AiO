import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import "../cli/cli.css";
import "./notes.css";

import { tauriNotesApi } from "./api";
import { createNotesApp } from "./app";

createNotesApp(document.querySelector<HTMLDivElement>("#notes")!, tauriNotesApi);
