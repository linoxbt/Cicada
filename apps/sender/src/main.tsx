import "@cicada/library/devtools-off";
import "@openuidev/react-ui/components.css";
import "@cicada/look/look.css";
import "./styles.css";
import { openuiDark } from "@cicada/look";
import { ThemeProvider } from "@openuidev/react-ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SenderConsole } from "./console";

const console_ = new SenderConsole();
void console_.init();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider mode="dark" darkTheme={openuiDark}>
      <App model={console_} />
    </ThemeProvider>
  </StrictMode>,
);
