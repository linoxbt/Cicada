// Ported from OpenUI's benchmarks/thesys-c1-converter.ts (github.com/thesysdev/openui, main,
// fetched 2026-12-12). The conversion is unchanged; `toThesysC1` is added so Cicada can
// stringify the same value minified. OpenUI's sample files are pretty-printed with
// astToThesysC1Json; Cicada measures the minified form, the smaller and fairer baseline.
//
// The MIT License (MIT)
// Copyright (c) 2011-2024 Thesys Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software
// and associated documentation files (the "Software"), to deal in the Software without
// restriction, including without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
// Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
// BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isElementNode(value: unknown): value is { type: "element"; typeName: string; props?: unknown } {
  return isRecord(value) && value["type"] === "element" && typeof value["typeName"] === "string";
}

function convertValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(convertValue);
  }

  if (isElementNode(value)) {
    return {
      component: value.typeName,
      props: isRecord(value.props) ? (convertValue(value.props) as JsonRecord) : {},
    };
  }

  if (isRecord(value)) {
    const result: JsonRecord = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      if (key === "__typename") continue;
      result[key] = convertValue(nestedValue);
    }
    return result;
  }

  return value;
}

/** The C1 response object for a parse result's root: `{ component, error: null }`. */
export function toThesysC1(astRoot: unknown): { component: unknown; error: null } {
  return { component: convertValue(astRoot), error: null };
}

export function astToThesysC1Json(astRoot: unknown): string {
  return JSON.stringify(toThesysC1(astRoot), null, 2);
}
