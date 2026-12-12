// Where the capture AudioWorklet lives. Vite rewrites `new URL(…, import.meta.url)` to the
// served (or built) file, so the worklet stays a separate module, as audioWorklet.addModule needs.
export const CAPTURE_WORKLET_URL: string = new URL("./capture-worklet.js", import.meta.url).href;

/** The processor name capture-worklet.js registers. */
export const CAPTURE_PROCESSOR = "cicada-capture";
