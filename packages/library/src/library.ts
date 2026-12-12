// cicadaLibrary (SPEC §7): OpenUI's built-in library trimmed to what a phone form needs.
// Created once at module scope: parsers memoize by library identity, and a new library per
// render would make the Renderer re-parse from scratch.
// This file is also the entry for `pnpm gen` (the CLI finds `library` and `promptOptions`).

import { openuiLibrary } from "@openuidev/react-ui/genui-lib"; // [A4] subpath export

export const KEEP = [
  "Stack", "Card", "CardHeader", "TextContent", "Callout",
  "Form", "FormControl", "Input", "Select", "SelectItem",
  "Button", "Buttons", "Table", "Col", "BarChart", "Series", "Tabs", "TabItem", // [A4] + Series
] as const;

const keep: ReadonlySet<string> = new Set(KEEP);

// [A4] Build REMOVE from the registered components, not from toJSONSchema().$defs: $defs also
// lists helper types such as ActionExpression, and extend() throws on those.
const REMOVE = Object.keys(openuiLibrary.components).filter((name) => !keep.has(name));

if (!openuiLibrary.extend) throw new Error("openuiLibrary.extend is missing: @openuidev/react-ui changed its API");
export const library = openuiLibrary.extend({ components: { remove: REMOVE } });

export { promptOptions } from "./promptOptions";
