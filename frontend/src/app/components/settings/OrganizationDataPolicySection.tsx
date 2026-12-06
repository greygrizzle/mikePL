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
 * whether its work stays on local models. Any owner or admin can turn it
 * on; only an owner can turn it off again, because that lets the
 * organization's work reach cloud models. The server decides either way.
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
  const lockedForCaller = localOnly && !isOwner;

  const setLocalOnly = async (checked: boolean) => {
    const next: OrgDataPolicy = checked ? "local_only" : "standard";
    setSaving(true);
    try {
      await save({ data_policy: next });
    } catch (error) {
      // The switch reads the saved preferences, so it stays where it was.
      notifyError(error, {
        action: checked ? "keep work on local models" : "allow cloud models",
        onRetry: () => void setLocalOnly(checked),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3">
      <SettingsHeading id="data-protection">Data protection</SettingsHeading>
      <GlassCardUI>
        <SettingsRow>
          <div className="min-w-0 space-y-1">
            <SettingsLabel>Keep work on local models</SettingsLabel>
            <SettingsDescription>
              Every model request in this workspace runs on a model hosted by
              this deployment, never a cloud provider. Web search, case-law
              research and connectors are off here. Use it for matters whose
              material must not leave the firm.
            </SettingsDescription>
            {lockedForCaller ? (
              <SettingsDescription>
                Only an organization owner can turn this off.
              </SettingsDescription>
            ) : null}
          </div>
          {dataPolicy === undefined ? (
            <div
              className="h-5 w-9 shrink-0 animate-pulse rounded-full bg-app-surface"
              aria-hidden="true"
            />
          ) : (
            <ToggleSwitchUI
              checked={localOnly}
              disabled={saving || lockedForCaller}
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
