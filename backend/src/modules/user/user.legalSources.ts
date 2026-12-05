// Public legal sources as connectors, per workspace: Dziennik Ustaw (the
// Polish Journal of Laws) and SAOS (Polish court judgments). Neither needs a
// key, so a connection is only a switch, kept in
// user_legal_source_connections (see lib/integrations/legalSourceConnections.ts).

import type { LegalSourceConnectorStatus } from "@mike/contracts";
import type { ConnectorOwner } from "../../lib/connectorOwner";
import {
    legalSourceStatus as loadStatus,
    removeLegalSource as removeConnection,
    setLegalSourceEnabled as saveEnabled,
    type LegalSource,
} from "../../lib/integrations/legalSourceConnections";
import type { Db } from "./user.shared";

export type { LegalSource };

/** URL slugs of the sources under /user/integrations/. */
export const LEGAL_SOURCE_ROUTES: readonly { path: string; source: LegalSource }[] =
    [
        { path: "dziennik-ustaw", source: "dziennik_ustaw" },
        { path: "saos", source: "saos" },
    ];

export function legalSourceConnectorStatus(
    db: Db,
    owner: ConnectorOwner,
    source: LegalSource,
): Promise<LegalSourceConnectorStatus> {
    return loadStatus(owner, source, db);
}

/** Adds the source to the workspace on first use, as Add in Discover does. */
export function setLegalSourceEnabled(
    db: Db,
    owner: ConnectorOwner,
    source: LegalSource,
    enabled: boolean,
): Promise<LegalSourceConnectorStatus> {
    return saveEnabled(owner, source, enabled, db);
}

export function removeLegalSource(
    db: Db,
    owner: ConnectorOwner,
    source: LegalSource,
): Promise<LegalSourceConnectorStatus> {
    return removeConnection(owner, source, db);
}
