import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { htmlToText, sanitize } from "../src/sanitize.js";
import { pbxDate, phoneKey } from "../src/util.js";

describe("loadConfig", () => {
  it("requires a URL and credentials", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ MIKOPBX_URL: "https://pbx" })).toThrow(/MIKOPBX_API_KEY/);
    expect(() => loadConfig({ MIKOPBX_URL: "ftp://pbx", MIKOPBX_API_KEY: "k" })).toThrow(/https/);
  });

  it("is read-only unless MIKOPBX_ENABLE_WRITE is set", () => {
    const base = { MIKOPBX_URL: "https://pbx.example.com/", MIKOPBX_API_KEY: "k" };
    expect(loadConfig(base)).toMatchObject({ baseUrl: "https://pbx.example.com", allowRecordings: false });
    expect([...loadConfig(base).writeAreas]).toEqual([]);
    expect([...loadConfig({ ...base, MIKOPBX_ENABLE_WRITE: "true" }).writeAreas]).toEqual(["employees", "queues", "routes"]);
    expect([...loadConfig({ ...base, MIKOPBX_ENABLE_WRITE: "no" }).writeAreas]).toEqual([]);
    expect([...loadConfig({ ...base, MIKOPBX_ENABLE_WRITE: "queues, routes" }).writeAreas]).toEqual(["queues", "routes"]);
    expect(() => loadConfig({ ...base, MIKOPBX_ENABLE_WRITE: "queues,phones" })).toThrow(/unknown area "phones"/);
  });

  it("accepts login and password", () => {
    const cfg = loadConfig({ MIKOPBX_URL: "https://pbx", MIKOPBX_LOGIN: "admin", MIKOPBX_PASSWORD: "x" });
    expect(cfg).toMatchObject({ login: "admin", password: "x", apiKey: undefined });
  });
});

describe("sanitize", () => {
  it("hides secrets at any depth", () => {
    const out = sanitize({
      sip_secret: "s1",
      nested: [{ password: "p", apiKey: "k", key: "raw", has_key: true, key_display: "miko_...abcd" }],
      calSecret: "",
    });
    expect(out).toEqual({
      sip_secret: "[hidden]",
      nested: [{ password: "[hidden]", apiKey: "[hidden]", key: "[hidden]", has_key: true, key_display: "miko_...abcd" }],
      calSecret: "",
    });
  });

  it("turns UI HTML into text but keeps <number>", () => {
    expect(htmlToText('<i class="sitemap icon"></i> IVR menu: Main <2003>')).toBe("IVR menu: Main <2003>");
    expect(htmlToText("via&nbsp&nbsp<b>SIP</b> &amp; more")).toBe("via SIP & more");
    expect(sanitize({ note: "plain <2003> text" })).toEqual({ note: "plain <2003> text" });
  });
});

describe("pbxDate", () => {
  it("normalises to the formats MikoPBX accepts", () => {
    expect(pbxDate("2026-12-15", "d")).toBe("2026-12-15");
    expect(pbxDate("2026-12-15T09:05", "d")).toBe("2026-12-15 09:05:00");
    expect(pbxDate("2026-12-15 09:05:07", "d")).toBe("2026-12-15 09:05:07");
    expect(pbxDate(undefined, "d")).toBeUndefined();
    expect(() => pbxDate("15.12.2026", "d")).toThrow(/YYYY-MM-DD/);
  });
});

describe("phoneKey", () => {
  it("matches the same number written differently", () => {
    expect(phoneKey("+7 (916) 123-45-67")).toBe(phoneKey("89161234567"));
    expect(phoneKey("201")).toBe("201");
  });
});
