// Public legal sources as connectors, per workspace: Dziennik Ustaw (the
// Polish Journal of Laws) and SAOS (Polish court judgments).
//
// These sources need no key, so a connection is only a switch, kept in
// user_legal_source_connections: a row means the person added the source to
// that workspace (org_id null for Personal) and `enabled` is its switch. No
// row: the source is offered in Discover and its tools are not given to the
// assistant.

import type { LegalSourceConnectorStatus } from "@mike/contracts";
import { workspaceFilter, type ConnectorOwner } from "../connectorOwner";
import { createServerSupabase, type Db } from "../supabase";

export const LEGAL_SOURCES = ["dziennik_ustaw", "saos"] as const;
export type LegalSource = (typeof LEGAL_SOURCES)[number];

const TABLE = "user_legal_source_connections";

export function isLegalSource(value: unknown): value is LegalSource {
  return (LEGAL_SOURCES as readonly unknown[]).includes(value);
}

/** The sources switched on in `owner`'s workspace. Throws on a query failure. */
export async function enabledLegalSources(
  owner: ConnectorOwner,
  db: Db = createServerSupabase(),
): Promise<Set<LegalSource>> {
  const { data, error } = await db
    .from(TABLE)
    .select("source, enabled")
    .eq("user_id", owner.userId)
    .filter(...workspaceFilter(owner));
  if (error) throw error;
  return new Set(
    ((data ?? []) as { source: unknown; enabled: boolean | null }[])
      .filter((row) => row.enabled !== false && isLegalSource(row.source))
      .map((row) => row.source as LegalSource),
  );
}

export async function legalSourceStatus(
  owner: ConnectorOwner,
  source: LegalSource,
  db: Db = createServerSupabase(),
): Promise<LegalSourceConnectorStatus> {
  const { data, error } = await db
    .from(TABLE)
    .select("enabled")
    .eq("user_id", owner.userId)
    .eq("source", source)
    .filter(...workspaceFilter(owner))
    .maybeSingle();
  if (error) throw error;
  const row = data as { enabled: boolean | null } | null;
  return { installed: !!row, enabled: !!row && row.enabled !== false };
}

/** Adds the source to the workspace (on first use) and sets its switch. */
export async function setLegalSourceEnabled(
  owner: ConnectorOwner,
  source: LegalSource,
  enabled: boolean,
  db: Db = createServerSupabase(),
): Promise<LegalSourceConnectorStatus> {
  const { error } = await db.from(TABLE).upsert(
    {
      user_id: owner.userId,
      org_id: owner.orgId,
      source,
      enabled,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,org_id,source" },
  );
  if (error) throw error;
  return legalSourceStatus(owner, source, db);
}

/** Removes the source from the workspace; it is offered in Discover again. */
export async function removeLegalSource(
  owner: ConnectorOwner,
  source: LegalSource,
  db: Db = createServerSupabase(),
): Promise<LegalSourceConnectorStatus> {
  const { error } = await db
    .from(TABLE)
    .delete()
    .eq("user_id", owner.userId)
    .eq("source", source)
    .filter(...workspaceFilter(owner));
  if (error) throw error;
  return { installed: false, enabled: false };
}
