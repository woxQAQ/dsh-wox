import { useEffect, useState } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type { SessionReference } from "@deepseek-ai/dsh-api-session-controller/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type {
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type { WorkbenchResource } from "../../../_shared/workbench.ts";

declare module "@deepseek-ai/dsh-api-session-controller/client" {
  interface SessionReferenceSourceMap {
    workbenchPane: unknown;
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface SlotMap {
    "workbench.session": { kind: "single"; scope: "session"; owner: { expectedId: SessionId } };
  }
}

const SLOT = "workbench.session";
export const overlayChildren = { [SLOT]: { kind: "single", scope: "session" } } as const;
type Runtime = PropsRenderSlots<typeof SLOT>;

function unavailable(ctx: Context) {
  return (
    <div role="alert" className="wb-home">
      {ctx.locale.bind("workbench")("missing")}
    </div>
  );
}

export function setupSessionPane(ctx: Context) {
  return ctx.slots.inject(SLOT, () =>
    ctx.slots.register(
      { name: SLOT },
      ({
        expectedId,
        sessionId,
        renderFactorySlot,
      }: PropsRuntime<typeof SLOT> & PropsRenderFactories & { expectedId: SessionId }) => {
        // Never show a composer if the renderer has inherited the shell's primary session.
        if (sessionId !== expectedId) return unavailable(ctx);
        return renderFactorySlot(
          "conversation.content",
          {
            variant: "embedded",
            phase: "active",
            hero: false,
            onWorkspaceSelected: async () => {},
          },
          { fallback: unavailable(ctx) },
        );
      },
    ),
  );
}

export function retainPane(
  ctx: Context,
  id: SessionId,
  publish: (reference: SessionReference | null) => void,
) {
  const reference = ctx.sessions.retain(id, {
    source: "workbenchPane",
    facets: { conversation: true },
  });
  let active = true;
  void reference.ready.then(
    () => {
      if (active) publish(reference.sessionId === id ? reference : null);
    },
    () => {
      if (active) publish(null);
    },
  );
  return () => {
    active = false;
    reference.release();
  };
}

function SessionPane({
  ctx,
  id,
  runtime: { SessionProvider, renderSlot },
}: {
  ctx: Context;
  id: SessionId;
  runtime: Runtime;
}) {
  const [reference, setReference] = useState<SessionReference | null>();
  useEffect(() => retainPane(ctx, id, setReference), [ctx, id]);
  if (reference === undefined)
    return (
      <div className="wb-home" role="status">
        …
      </div>
    );
  if (!reference) return unavailable(ctx);
  return (
    <SessionProvider session={reference} empty={() => unavailable(ctx)}>
      {renderSlot(SLOT, { expectedId: id })}
    </SessionProvider>
  );
}

export function renderSessionPane(ctx: Context, resource: WorkbenchResource, runtime: unknown) {
  const id = resource.key as SessionId;
  if (
    resource.kind !== "session" ||
    !id ||
    (resource.params.sessionId !== undefined && resource.params.sessionId !== id)
  )
    return unavailable(ctx);
  return <SessionPane key={id} ctx={ctx} id={id} runtime={runtime as Runtime} />;
}
