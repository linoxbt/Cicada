import "@cicada/library/devtools-off";
import "@openuidev/react-ui/components.css";
import "@cicada/look/look.css";
import "./styles.css";
import { openuiDark } from "@cicada/look";
import { ThemeProvider } from "@openuidev/react-ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Phone, optionsFromUrl } from "./phone";

const phone = new Phone(optionsFromUrl(location.search, __CICADA_AUDIO__));
// Two tabs start at once; sound waits for the "Start listening" tap.
if (!phone.needsGesture) void phone.start();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider mode="dark" darkTheme={openuiDark}>
      <App phone={phone} />
    </ThemeProvider>
  </StrictMode>,
);
