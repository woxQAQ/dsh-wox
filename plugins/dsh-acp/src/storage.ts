/**
 * Persistent sidecar store for `dsh-acp` over DSH's `ctx.storageDomain`
 * (with automatic in-memory fallback for headless/test hosts).
 *
 * Stores:
 * - `sessions`: maps DSH `sessionId` -> `{ agentId, acpSessionId?, selectedOptions, updatedAt }`
 * - `capabilities`: caches probed `AcpCapabilitySnapshot` per `agentId`
 */

import { z } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import type { AcpCapabilitySnapshot } from "./shared.ts";

const optionChoiceSchema = z.object({
  value: z.string(),
  name: z.string(),
  description: z.string().optional(),
});

const optionDescriptorSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(["model", "reasoning", "mode", "other"]),
  category: z.string().optional(),
  currentValue: z.string().optional(),
  options: z.array(optionChoiceSchema),
});

const capabilitySnapshotSchema = z.object({
  protocolVersion: z.number(),
  agentInfo: z
    .object({
      name: z.string().optional(),
      version: z.string().optional(),
    })
    .optional(),
  loadSession: z.boolean(),
  resumeSession: z.boolean(),
  imageInput: z.boolean(),
  mcpHttp: z.boolean(),
  options: z.array(optionDescriptorSchema),
  probedAt: z.number(),
});

const sessionBindingSchema = z.object({
  agentId: z.string(),
  acpSessionId: z.string().optional(),
  selectedOptions: z.record(z.string(), z.string()),
  updatedAt: z.number(),
});

export type AcpSessionBindingRecord = z.infer<typeof sessionBindingSchema>;

export const acpDomainSpec = defineDomain({
  name: "dsh_acp",
  version: 1,
  tables: {
    sessions: domainTable(sessionBindingSchema),
    capabilities: domainTable(capabilitySnapshotSchema),
  },
});

export interface AcpStore {
  getSession(sessionId: string): AcpSessionBindingRecord | undefined;
  putSession(sessionId: string, record: AcpSessionBindingRecord): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  getCapabilities(agentId: string): AcpCapabilitySnapshot | undefined;
  putCapabilities(agentId: string, snapshot: AcpCapabilitySnapshot): Promise<void>;
  close(): Promise<void>;
}

export function createMemoryAcpStore(): AcpStore {
  const sessions = new Map<string, AcpSessionBindingRecord>();
  const capabilities = new Map<string, AcpCapabilitySnapshot>();
  return {
    getSession: (id) => sessions.get(id),
    putSession: async (id, record) => {
      sessions.set(id, record);
    },
    deleteSession: async (id) => {
      sessions.delete(id);
    },
    getCapabilities: (id) => capabilities.get(id),
    putCapabilities: async (id, snapshot) => {
      capabilities.set(id, snapshot);
    },
    close: async () => undefined,
  };
}

interface StorageDomainLike {
  open(spec: unknown): Promise<{
    table(name: "sessions"): {
      get(id: string): AcpSessionBindingRecord | undefined;
      put(id: string, record: AcpSessionBindingRecord): Promise<void>;
      delete(id: string): Promise<void>;
    };
    table(name: "capabilities"): {
      get(id: string): AcpCapabilitySnapshot | undefined;
      put(id: string, record: AcpCapabilitySnapshot): Promise<void>;
    };
    close(): Promise<void>;
  }>;
}

export async function openAcpStore(
  storageDomain: StorageDomainLike | undefined,
  warn?: (message: string) => void,
): Promise<AcpStore> {
  if (storageDomain === undefined) return createMemoryAcpStore();
  try {
    const domain = await storageDomain.open(acpDomainSpec);
    const sessionsTable = domain.table("sessions");
    const capabilitiesTable = domain.table("capabilities");
    return {
      getSession: (id) => sessionsTable.get(id),
      putSession: (id, record) => sessionsTable.put(id, record),
      deleteSession: (id) => sessionsTable.delete(id),
      getCapabilities: (id) => capabilitiesTable.get(id),
      putCapabilities: (id, snapshot) => capabilitiesTable.put(id, snapshot),
      close: () => domain.close(),
    };
  } catch (error) {
    warn?.(
      `dsh-acp: failed to open storage domain, falling back to memory store: ${error instanceof Error ? error.message : String(error)}`,
    );
    return createMemoryAcpStore();
  }
}
