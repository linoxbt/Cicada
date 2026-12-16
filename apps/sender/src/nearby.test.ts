import { hubUrl } from "@cicada/transport";
import { describe, expect, it } from "vitest";
import { joinUrls } from "./console";

const page = (u: string) => {
  const x = new URL(u);
  return { protocol: x.protocol, hostname: x.hostname, host: x.host, port: x.port };
};

describe("joining the nearby link (A18)", () => {
  it("offers each LAN address when the console is open on localhost", () => {
    expect(joinUrls(page("https://localhost:5173/"), ["192.168.1.20", "10.0.0.5"])).toEqual([
      "https://192.168.1.20:5173/phone/?transport=wifi",
      "https://10.0.0.5:5173/phone/?transport=wifi",
    ]);
    expect(joinUrls(page("http://127.0.0.1:5173/"), [])).toEqual([]);
  });

  it("offers the console's own host when it is already a LAN address", () => {
    expect(joinUrls(page("https://192.168.43.1:5173/"), ["192.168.43.1", "10.0.0.5"])).toEqual(["https://192.168.43.1:5173/phone/?transport=wifi"]);
  });

  it("puts the hub on the page's host, secure for a secure page", () => {
    expect(hubUrl("https://192.168.1.20:5173/phone/?transport=wifi", "phone")).toBe("wss://192.168.1.20:5173/api/link?role=phone");
    expect(hubUrl("http://localhost:5193/", "laptop", "ward4")).toBe("ws://localhost:5193/api/link?role=laptop&room=ward4");
  });

  it("carries the join key from the console's link to the phone's hub address", () => {
    const [url] = joinUrls(page("https://192.168.43.1:5173/"), ["192.168.43.1"], "ab12cd34");
    expect(url).toBe("https://192.168.43.1:5173/phone/?transport=wifi&key=ab12cd34");
    expect(hubUrl(url!, "phone")).toBe("wss://192.168.43.1:5173/api/link?role=phone&key=ab12cd34");
  });
});
