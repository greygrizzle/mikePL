// Dziennik Ustaw (the Polish Journal of Laws) as a connector, per workspace.
// The Sejm's ELI API needs no key, so the connection is only a switch, kept
// in user_dziennik_ustaw_connections (see lib/integrations/dziennikUstaw.ts).

import type { DziennikUstawConnectorStatus } from "@mike/contracts";
import type { ConnectorOwner } from "../../lib/connectorOwner";
import {
    dziennikUstawConnectorStatus as loadStatus,
    removeDziennikUstaw as removeConnection,
    setDziennikUstawEnabled as saveEnabled,
} from "../../lib/integrations/dziennikUstaw";
import type { Db } from "./user.shared";

export function dziennikUstawConnectorStatus(
    db: Db,
    owner: ConnectorOwner,
): Promise<DziennikUstawConnectorStatus> {
    return loadStatus(owner, db);
}

/** Adds the connector to the workspace on first use, as Add in Discover does. */
export function setDziennikUstawEnabled(
    db: Db,
    owner: ConnectorOwner,
    enabled: boolean,
): Promise<DziennikUstawConnectorStatus> {
    return saveEnabled(owner, enabled, db);
}

export function removeDziennikUstaw(
    db: Db,
    owner: ConnectorOwner,
): Promise<DziennikUstawConnectorStatus> {
    return removeConnection(owner, db);
}
