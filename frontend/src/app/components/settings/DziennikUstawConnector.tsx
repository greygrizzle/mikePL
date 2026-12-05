"use client";

import { useCallback, useEffect, useState } from "react";
import { Landmark } from "lucide-react";
import { Modal } from "@/app/components/modals/Modal";
import {
  type DziennikUstawConnectorStatus,
  getDziennikUstawConnector,
  removeDziennikUstawConnector,
  setDziennikUstawConnectorEnabled,
} from "@/app/lib/mikeApi";

export const DZIENNIK_USTAW_NAME = "Dziennik Ustaw";

export function DziennikUstawIcon() {
  return <Landmark className="h-5 w-5 text-foreground" aria-hidden="true" />;
}

/**
 * Dziennik Ustaw (the Polish Journal of Laws) as a connector in one
 * workspace ("personal" or an organization id; undefined is read as
 * Personal). The Sejm ELI API it reads needs no key, so adding it only
 * switches it on: it is offered in Discover until added, then listed under
 * Installed with its switch until removed.
 *
 * Every action throws on failure, so the caller can route errors as it does
 * for the other connectors.
 */
export function useDziennikUstawConnector(workspace?: string) {
  const [status, setStatus] = useState<DziennikUstawConnectorStatus | null>(
    null,
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [optimisticEnabled, setOptimisticEnabled] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    let mounted = true;
    getDziennikUstawConnector(workspace)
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
  }, [workspace]);

  const setEnabled = useCallback(
    async (next: boolean) => {
      setOptimisticEnabled(next);
      setBusy(true);
      try {
        setStatus(await setDziennikUstawConnectorEnabled(next, workspace));
      } finally {
        // On failure, dropping the optimistic value puts the switch back.
        setBusy(false);
        setOptimisticEnabled(null);
      }
    },
    [workspace],
  );

  const remove = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await removeDziennikUstawConnector(workspace));
    } finally {
      setBusy(false);
    }
  }, [workspace]);

  return {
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

export type DziennikUstawConnector = ReturnType<
  typeof useDziennikUstawConnector
>;

/**
 * Manage dialog: what the connector does, where its text comes from, and
 * Remove, which puts it back in Discover for this workspace.
 */
export function DziennikUstawManageModal({
  open,
  onClose,
  connector,
  onRemove,
}: {
  open: boolean;
  onClose: () => void;
  connector: DziennikUstawConnector;
  /** Removes the connector; the caller reports a failure and closes on success. */
  onRemove: () => void;
}) {
  if (!open) return null;
  return (
    <Modal
      open
      onClose={onClose}
      breadcrumbs={["Connectors", DZIENNIK_USTAW_NAME]}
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
        <p>
          The assistant can search the Polish Journal of Laws (Dziennik Ustaw)
          and Official Gazette (Monitor Polski), check an act&apos;s status,
          consolidated texts and amendments, and quote its official text.
        </p>
        <p>
          Acts are read from the Sejm&apos;s public ELI API (api.sejm.gov.pl).
          No account or API key is needed.
        </p>
        <p>
          {connector.enabled
            ? "On in this workspace."
            : "Off in this workspace. Turn it on from the Installed list."}
        </p>
      </div>
    </Modal>
  );
}
