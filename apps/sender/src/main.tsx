import "@cicada/library/devtools-off";
import "@openuidev/react-ui/components.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SenderConsole } from "./console";

const console_ = new SenderConsole();
void console_.init();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App model={console_} />
  </StrictMode>,
);
