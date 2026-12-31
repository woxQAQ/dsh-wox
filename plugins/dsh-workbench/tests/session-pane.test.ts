import { expect, test } from "bun:test";
import {
  overlayChildren,
  renderSessionPane,
  retainPane,
  setupSessionPane,
} from "../src/client/session-pane.tsx";

const locale = { bind: () => () => "Unavailable" };

test("the embedded composer requires an exact session binding and disposes its registration", () => {
  const name = "workbench.session";
  let registered!: (props: object) => unknown;
  let removed = false;
  const slots = {
    inject(slot: string, setup: () => () => void) {
      expect(slot).toBe(name);
      return setup();
    },
    register(options: object, component: typeof registered) {
      expect(options).toEqual({ name });
      registered = component;
      return () => {
        removed = true;
      };
    },
  };
  expect(overlayChildren[name]).toEqual({ kind: "single", scope: "session" });
  const dispose = setupSessionPane({ slots, locale } as never);
  const calls: unknown[] = [];
  const props = {
    expectedId: "secondary",
    renderFactorySlot: (factory: string, options: object) => calls.push([factory, options]),
  };
  registered({ ...props, sessionId: "main" });
  registered(props);
  expect(calls).toEqual([]);
  registered({ ...props, sessionId: "secondary" });
  expect(calls).toEqual([
    [
      "conversation.content",
      expect.objectContaining({ variant: "embedded", hero: false, phase: "active" }),
    ],
  ]);
  dispose();
  expect(removed).toBe(true);
});

test("switching resources remounts the session and rejects conflicting ids before retention", () => {
  const ctx = { locale } as never;
  const tab = {
    kind: "session",
    key: "secondary",
    params: { sessionId: "secondary" },
    title: "Agent",
  };
  expect(renderSessionPane(ctx, tab, {}).key).toBe("secondary");
  expect(renderSessionPane(ctx, { ...tab, key: "next", params: {} }, {}).key).toBe("next");
  expect(renderSessionPane(ctx, { ...tab, key: "other" }, {}).props.role).toBe("alert");
});

test("retains conversation history independently, releases on close and discards stale results", async () => {
  const published: unknown[] = [];
  let releases = 0;
  const references = [Promise.resolve(), Promise.resolve(), Promise.reject(new Error("gone"))].map(
    (ready) => ({
      sessionId: "secondary",
      ready,
      release() {
        releases++;
      },
    }),
  );
  let index = 0;
  const sessions = {
    retain(id: string, options: object) {
      expect(id).toBe("secondary");
      expect(options).toEqual({ source: "workbenchPane", facets: { conversation: true } });
      return references[index++];
    },
  };
  const open = () =>
    retainPane({ sessions } as never, "secondary" as never, (ref) => published.push(ref));
  open()();
  const close = open();
  const closeFailed = open();
  await Promise.resolve();
  expect(published).toEqual([references[1], null]);
  close();
  closeFailed();
  expect(releases).toBe(3);
});
