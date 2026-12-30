import { useEffect } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type {} from "@deepseek-ai/dsh-client-input-trigger/client";
import { attachMarkdown } from "./editor.ts";

type DockProps = PropsRuntime<"conversation.input.dock"> & {
  attach(
    actions: PropsRuntime<"conversation.input.dock">["inputActions"],
  ): (() => void) | undefined;
};

function Dock({ attach, inputActions }: DockProps) {
  useEffect(() => attach(inputActions), [attach, inputActions]);
  return null;
}

export const inject = ["slots", "sessions", "conversation"];
export function apply(ctx: Context) {
  ctx.slots.inject("conversation.input.dock", () =>
    ctx.slots.register(
      {
        name: "conversation.input.dock",
        id: "composer-markdown",
        order: 30,
        inject(sessionId) {
          const scope = ctx.sessions.scope(sessionId)!;
          const input = ctx.conversation.input.for(scope);
          return {
            attach: (actions: DockProps["inputActions"]) =>
              attachMarkdown(
                input,
                actions,
                () => ctx.get("inputTriggers")?.sessionOf(scope).menu.getSnapshot().open ?? false,
              ),
          };
        },
      },
      Dock,
    ),
  );
}
