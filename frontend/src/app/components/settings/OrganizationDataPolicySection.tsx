"use client";

import { useState } from "react";
import { GlassCardUI, ToggleSwitchUI } from "@mike/ui";
import { SettingsHeading } from "@/app/components/settings/SettingsHeading";
import { SettingsRow } from "@/app/components/settings/SettingsRow";
import {
  SettingsDescription,
  SettingsLabel,
} from "@/app/components/settings/SettingsText";
import type {
  OrgDataPolicy,
  OrgPreferences,
  OrgPreferencesUpdate,
} from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";

/**
 * Settings > Features > Data protection, in an organization's workspace:
 * whether identifiers are pseudonymized before they reach a cloud model, and
 * whether its work stays on local models altogether. Any owner or admin can
 * add a protection; only an owner can take one away, because that lets more
 * of the organization's material reach cloud models. The server decides
 * either way.
 */
export function OrganizationDataPolicySection({
  dataPolicy,
  isOwner,
  save,
}: {
  /** `undefined` until the organization's preferences have loaded. */
  dataPolicy: OrgDataPolicy | undefined;
  isOwner: boolean;
  save: (update: OrgPreferencesUpdate) => Promise<OrgPreferences>;
}) {
  const [saving, setSaving] = useState(false);
  const localOnly = dataPolicy === "local_only";
  const pseudonymize = dataPolicy === "pseudonymize";
  const localLockedForCaller = localOnly && !isOwner;
  const pseudonymizeLockedForCaller = pseudonymize && !isOwner;

  const choose = async (next: OrgDataPolicy, action: string) => {
    setSaving(true);
    try {
      await save({ data_policy: next });
    } catch (error) {
      // The switches read the saved preferences, so they stay where they were.
      notifyError(error, { action, onRetry: () => void choose(next, action) });
    } finally {
      setSaving(false);
    }
  };
  const setLocalOnly = (checked: boolean) =>
    choose(
      checked ? "local_only" : "standard",
      checked ? "keep work on local models" : "allow cloud models",
    );
  const setPseudonymize = (checked: boolean) =>
    choose(
      checked ? "pseudonymize" : "standard",
      checked ? "pseudonymize identifiers" : "stop pseudonymizing identifiers",
    );
  const placeholder = (
    <div
      className="h-5 w-9 shrink-0 animate-pulse rounded-full bg-app-surface"
      aria-hidden="true"
    />
  );

  return (
    <section className="space-y-3">
      <SettingsHeading id="data-protection">Data protection</SettingsHeading>
      <GlassCardUI>
        <SettingsRow>
          <div className="min-w-0 space-y-1">
            <SettingsLabel>Pseudonymize identifiers</SettingsLabel>
            <SettingsDescription>
              Before anything reaches a cloud model, PESEL, NIP, REGON and KRS
              numbers, bank accounts, identity card, passport and land register
              numbers, e-mail addresses and phone numbers are replaced with
              tokens such as [PESEL_1]. Answers show the real values again.
              Names, addresses and the facts of a matter are still sent.
            </SettingsDescription>
            {localOnly ? (
              <SettingsDescription>
                Not needed while work stays on local models.
              </SettingsDescription>
            ) : pseudonymizeLockedForCaller ? (
              <SettingsDescription>
                Only an organization owner can turn this off.
              </SettingsDescription>
            ) : null}
          </div>
          {dataPolicy === undefined ? (
            placeholder
          ) : (
            <ToggleSwitchUI
              checked={pseudonymize}
              disabled={saving || localOnly || pseudonymizeLockedForCaller}
              aria-busy={saving}
              aria-label="Pseudonymize identifiers"
              onCheckedChange={(checked) => void setPseudonymize(checked)}
            />
          )}
        </SettingsRow>
        <SettingsRow>
          <div className="min-w-0 space-y-1">
            <SettingsLabel>Keep work on local models</SettingsLabel>
            <SettingsDescription>
              Every model request in this workspace runs on a model hosted by
              this deployment, never a cloud provider. Web search, case-law
              research and connectors are off here. Use it for matters whose
              material must not leave the firm.
            </SettingsDescription>
            {localLockedForCaller ? (
              <SettingsDescription>
                Only an organization owner can turn this off.
              </SettingsDescription>
            ) : null}
          </div>
          {dataPolicy === undefined ? (
            placeholder
          ) : (
            <ToggleSwitchUI
              checked={localOnly}
              disabled={saving || localLockedForCaller}
              aria-busy={saving}
              aria-label="Keep work on local models"
              onCheckedChange={(checked) => void setLocalOnly(checked)}
            />
          )}
        </SettingsRow>
      </GlassCardUI>
    </section>
  );
}
