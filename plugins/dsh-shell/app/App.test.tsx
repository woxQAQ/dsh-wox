import { describe, expect, open, test } from "nsh/test";
import {
  parseShellTargetUrl,
  parseWebViewBridgeMessage,
  TOGGLE_SETTINGS_SCRIPT,
  WEBVIEW_BOOTSTRAP_SCRIPT,
} from "./src/webview-bridge";

describe("webview bridge contract", () => {
  test("validates host-supplied DSH_SHELL_URL and external link messages", () => {
    expect(parseShellTargetUrl("http://127.0.0.1:33657/?token=abc123")).toBe(
      "http://127.0.0.1:33657/?token=abc123",
    );
    expect(parseShellTargetUrl("https://dsh.local/ui/")).toBe(
      "https://dsh.local/ui/",
    );
    expect(parseShellTargetUrl("file:///etc/passwd")).toBe(null);
    expect(parseShellTargetUrl("")).toBe(null);

    expect(
      parseWebViewBridgeMessage(
        JSON.stringify({
          type: "openExternal",
          url: "https://github.com/deepseek-ai/deepseek-harness",
        }),
      ),
    ).toEqual({
      type: "openExternal",
      url: "https://github.com/deepseek-ai/deepseek-harness",
    });

    expect(
      parseWebViewBridgeMessage(
        JSON.stringify({ type: "openExternal", url: "javascript:alert(1)" }),
      ),
    ).toBe(null);

    expect(WEBVIEW_BOOTSTRAP_SCRIPT).toContain("--dsh-font-family-code-default");
    expect(WEBVIEW_BOOTSTRAP_SCRIPT).toContain("text-autospace: no-autospace");
    expect(WEBVIEW_BOOTSTRAP_SCRIPT).toContain("openExternal");
    expect(WEBVIEW_BOOTSTRAP_SCRIPT).toContain("__dshShellToggleSettings");
    expect(TOGGLE_SETTINGS_SCRIPT).toContain("__dshShellToggleSettings");
  });
});

describe("native shell viewer UI", () => {
  test("renders borderless missing-target guidance when launched without DSH_SHELL_URL", async () => {
    const app = await open("./App.tsx", {
      viewport: { width: 1280, height: 840 },
    });

    await app.waitFor("id:shell-root");
    expect(app.count("id:title-bar")).toBe(0);
    await app.waitFor("id:missing-target-view");
    expect(
      app.texts().some((line) => line.includes("dsh web")),
    ).toBe(true);
  });
});
