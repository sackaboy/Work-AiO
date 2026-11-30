import { tauriApi } from "./api";
import { createApp } from "./App";
import "./styles.css";

createApp(document.querySelector<HTMLDivElement>("#app")!, tauriApi);
