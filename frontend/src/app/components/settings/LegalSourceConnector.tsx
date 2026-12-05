"use client";

import { useCallback, useEffect, useState } from "react";
import { Gavel, Landmark } from "lucide-react";
import { Modal } from "@/app/components/modals/Modal";
import {
  type LegalSourceConnectorStatus,
  type LegalSourceId,
  getLegalSourceConnector,
  removeLegalSourceConnector,
  setLegalSourceConnectorEnabled,
} from "@/app/lib/mikeApi";

/**
 * The public Polish legal sources offered as connectors. Neither needs an
 * account or a key, so a connection is only a switch per workspace.
 */
export const LEGAL_SOURCE_DETAILS: Record<
  LegalSourceId,
  {
    name: string;
    icon: typeof Landmark;
    /** What the assistant can do with it. */
    description: string;
    /** Where its text comes from. */
    origin: string;
  }
> = {
  "dziennik-ustaw": {
    name: "Dziennik Ustaw",
    icon: Landmark,
    description:
      "The assistant can search the Polish Journal of Laws (Dziennik Ustaw) and Official Gazette (Monitor Polski), check an act's status, consolidated texts and amendments, and quote its official text.",
    origin:
      "Acts are read from the Sejm's public ELI API (api.sejm.gov.pl). No account or API key is needed.",
  },
  saos: {
    name: "SAOS",
    icon: Gavel,
    description:
      "The assistant can search Polish court judgments (common courts, the Supreme Court, the Constitutional Tribunal and the National Appeal Chamber) and quote a judgment's text.",
    origin:
      "Judgments are read from the public SAOS API (saos.org.pl). Its Supreme Court, Constitutional Tribunal and National Appeal Chamber records end several years ago, and it has no administrative court judgments. No account or API key is needed.",
  },
};

export function LegalSourceIcon({ source }: { source: LegalSourceId }) {
  const Icon = LEGAL_SOURCE_DETAILS[source].icon;
  return <Icon className="h-5 w-5 text-foreground" aria-hidden="true" />;
}

/**
 * One public legal source as a connector in one workspace ("personal" or an
 * organization id; undefined is read as Personal). Adding it only switches it
 * on: it is offered in Discover until added, then listed under Installed with
 * its switch until removed.
 *
 * Every action throws on failure, so the caller can route errors as it does
 * for the other connectors.
 */
export function useLegalSourceConnector(source: LegalSourceId, workspace?: string) {
  const [status, setStatus] = useState<LegalSourceConnectorStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [optimisticEnabled, setOptimisticEnabled] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    let mounted = true;
    getLegalSourceConnector(source, workspace)
      .then((next) => {
        if (!mounted) return;
        setStatus(next);
        setLoadFailed(false);
      })
      .catch(() => {
        if (mounted) setLoadFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, [source, workspace]);

  const setEnabled = useCallback(
    async (next: boolean) => {
      setOptimisticEnabled(next);
      setBusy(true);
      try {
        setStatus(await setLegalSourceConnectorEnabled(source, next, workspace));
      } finally {
        // On failure, dropping the optimistic value puts the switch back.
        setBusy(false);
        setOptimisticEnabled(null);
      }
    },
    [source, workspace],
  );

  const remove = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await removeLegalSourceConnector(source, workspace));
    } finally {
      setBusy(false);
    }
  }, [source, workspace]);

  return {
    source,
    name: LEGAL_SOURCE_DETAILS[source].name,
    status,
    // A failed load is not "still loading": the page shows it as not
    // installed and explains the failure when Add is pressed.
    loading: !status && !loadFailed,
    loadFailed,
    installed: status?.installed === true,
    enabled: optimisticEnabled ?? status?.enabled ?? false,
    busy,
    setEnabled,
    remove,
  };
}

export type LegalSourceConnector = ReturnType<typeof useLegalSourceConnector>;

/**
 * Manage dialog: what the connector does, where its text comes from, and
 * Remove, which puts it back in Discover for this workspace.
 */
export function LegalSourceManageModal({
  connector,
  onClose,
  onRemove,
}: {
  /** The connector to manage; null closes the dialog. */
  connector: LegalSourceConnector | null;
  onClose: () => void;
  /** Removes the connector; the caller reports a failure and closes on success. */
  onRemove: () => void;
}) {
  if (!connector) return null;
  const details = LEGAL_SOURCE_DETAILS[connector.source];
  return (
    <Modal
      open
      onClose={onClose}
      breadcrumbs={["Connectors", details.name]}
      size="sm"
      className="h-auto max-h-[calc(100vh-2rem)]"
      secondaryAction={{
        label: "Remove",
        variant: "danger",
        type: "button",
        disabled: connector.busy,
        onClick: onRemove,
      }}
    >
      <div
        data-modal-scroll="vertical"
        className="min-h-0 min-w-0 space-y-3 overflow-y-auto pb-4 text-sm break-words text-gray-500"
      >
        <p>{details.description}</p>
        <p>{details.origin}</p>
        <p>
          {connector.enabled
            ? "On in this workspace."
            : "Off in this workspace. Turn it on from the Installed list."}
        </p>
      </div>
    </Modal>
  );
}
