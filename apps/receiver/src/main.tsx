import "@cicada/library/devtools-off";
import "@openuidev/react-ui/components.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Phone, optionsFromUrl } from "./phone";

const phone = new Phone(optionsFromUrl(location.search, __CICADA_AUDIO__));
// Two tabs start at once; sound waits for the "Start listening" tap.
if (!phone.needsGesture) void phone.start();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App phone={phone} />
  </StrictMode>,
);
