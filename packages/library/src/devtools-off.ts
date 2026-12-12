// OpenUI's react-lang mounts its Inspect widget on every development page. On stage it would
// sit over the mirror (and, on the phone, over the form), so it is off unless the URL asks for
// it with ?devtools=1. This module must be imported before @openuidev/react-lang: react-lang
// checks the same global flag at load time and skips the mount when it is already set.
if (typeof location !== "undefined" && !new URLSearchParams(location.search).has("devtools")) {
  (globalThis as Record<symbol, unknown>)[Symbol.for("openui.devtools.autoMount")] = true;
}
export {};
