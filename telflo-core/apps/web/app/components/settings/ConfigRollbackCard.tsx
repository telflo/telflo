import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { CONFIG_ROLLBACK_DESCRIPTIONS, CONFIG_ROLLBACK_LABELS, FLEET_CONFIG_ROLLBACKS, type FleetConfigRollback } from "@telflo/contracts";
import { Button } from "~/components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "~/components/ui/select.js";
import { ONLY_AN_ADMIN_WORDS, SETTINGS_LOAD_FAILED_MESSAGE } from "~/components/settings/PublicInstallLinksCard.js";
import { abortAfter } from "~/lib/abort-after.js";
import { ApiError, getOrganizationSettings, isSessionEnded, updateOrganizationSettings } from "~/lib/api-client.js";
import { isOrganizationGone, isTermsAcceptanceRequired, useStillCurrent } from "~/lib/configurations.js";
import { FLEET_READ_TIMEOUT_MS, FLEET_WRITE_TIMEOUT_MS } from "~/lib/fleets.js";
import { refusalMessage } from "~/lib/organizations.js";
import { useCurrentUser } from "~/lib/use-current-user.js";

/*
 * Settings → Organization's "Configuration rollback": the rollback mode the
 * current organization's new fleets take. It follows `PublicInstallLinksCard`
 * line for line: read at mount under the 10 s hang guard ("Loading…"; a
 * failed read with "Try again"), a `Select` named by the card's title,
 * disabled for a member who isn't an admin ("Only an admin can change
 * this."), and not optimistic: the select disabled while the `PATCH`
 * (`{ configRollback }` only) runs, then the server's value and a toast; a
 * failure keeps the old value and toasts the API's words or the failed
 * message. A fleet's mode can't be changed after it's created, so the note
 * says the setting applies to fleets created from now on.
 * Privacy: fixed words only; the organization's name is never in it.
 */

export const CONFIG_ROLLBACK_TITLE = "Configuration rollback";
export const CONFIG_ROLLBACK_NOTE = "Applies to fleets created from now on. A fleet's rollback mode can't be changed after it's created.";
export const CONFIG_ROLLBACK_CHANGE_FAILED_MESSAGE = "Failed to change configuration rollback";
export const configRollbackChangedMessage = (mode: FleetConfigRollback) => `Configuration rollback set to ${CONFIG_ROLLBACK_LABELS[mode]}.`;

type Read = { kind: "loading" } | { kind: "failed" } | { kind: "read"; mode: FleetConfigRollback };

function isMode(value: string): value is FleetConfigRollback {
  return (FLEET_CONFIG_ROLLBACKS as readonly string[]).includes(value);
}

export function ConfigRollbackCard() {
  const current = useCurrentUser();
  const organizationId = current?.organization.id ?? "";
  const isAdmin = current?.organization.role === "admin";
  const isStillCurrent = useStillCurrent(organizationId);
  const { revalidate } = useRevalidator();
  const id = useId();
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const reads = useRef(0);

  const load = useCallback(async () => {
    if (organizationId === "") return;
    const number = ++reads.current;
    const sentIn = organizationId;
    setRead({ kind: "loading" });
    const guard = abortAfter(FLEET_READ_TIMEOUT_MS);
    try {
      const settings = await getOrganizationSettings(sentIn, { signal: guard.signal });
      if (number === reads.current && isStillCurrent(sentIn)) setRead({ kind: "read", mode: settings.configRollback });
    } catch (failure) {
      if (number !== reads.current || !isStillCurrent(sentIn) || isSessionEnded(failure)) return;
      setRead({ kind: "failed" });
    } finally {
      guard.clear();
    }
  }, [organizationId, isStillCurrent]);

  useEffect(() => {
    void load();
    return () => {
      // Unmounted (another organization's card takes its place): a late answer is dropped.
      reads.current += 1;
    };
  }, [load]);

  const change = async (next: FleetConfigRollback) => {
    if (!isAdmin || savingRef.current || read.kind !== "read") return;
    const sentIn = organizationId;
    savingRef.current = true;
    setSaving(true);
    const guard = abortAfter(FLEET_WRITE_TIMEOUT_MS);
    try {
      const settings = await updateOrganizationSettings(sentIn, { configRollback: next }, { signal: guard.signal });
      if (!isStillCurrent(sentIn)) return;
      setRead({ kind: "read", mode: settings.configRollback });
      toast.success(configRollbackChangedMessage(settings.configRollback));
    } catch (failure) {
      if (!isStillCurrent(sentIn) || isSessionEnded(failure)) return;
      toast.error(refusalMessage(failure, CONFIG_ROLLBACK_CHANGE_FAILED_MESSAGE));
      // The role or the organization changed meanwhile: the layout reads the user again.
      if (
        isOrganizationGone(failure) ||
        isTermsAcceptanceRequired(failure) ||
        (failure instanceof ApiError && failure.code === "organization_admin_required")
      ) {
        void revalidate();
      }
    } finally {
      guard.clear();
      savingRef.current = false;
      setSaving(false);
    }
  };

  const titleId = `${id}-title`;
  const noteId = `${id}-note`;
  const modeId = `${id}-mode`;
  const adminId = `${id}-admin`;
  return (
    <Card className="mt-6">
      <CardHeader className="pb-2">
        <CardTitle id={titleId}>{CONFIG_ROLLBACK_TITLE}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p id={noteId} className="text-[13px] text-muted-foreground">
          {CONFIG_ROLLBACK_NOTE}
        </p>
        {read.kind === "read" && (
          <>
            <Select value={read.mode} onValueChange={(value) => isMode(value) && void change(value)} disabled={!isAdmin || saving}>
              <SelectTrigger
                aria-labelledby={titleId}
                aria-describedby={isAdmin ? `${noteId} ${modeId}` : `${noteId} ${modeId} ${adminId}`}
                className="max-w-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FLEET_CONFIG_ROLLBACKS.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {CONFIG_ROLLBACK_LABELS[mode]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p id={modeId} className="text-xs text-muted-foreground">
              {CONFIG_ROLLBACK_DESCRIPTIONS[read.mode]}
            </p>
          </>
        )}
        {read.kind === "loading" && (
          <p role="status" className="text-[13px] text-muted-foreground">
            Loading…
          </p>
        )}
        {read.kind === "failed" && (
          <div className="flex items-center gap-3">
            <p className="text-[13px] text-muted-foreground">{SETTINGS_LOAD_FAILED_MESSAGE}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        )}
        {!isAdmin && (
          <p id={adminId} className="text-xs text-muted-foreground">
            {ONLY_AN_ADMIN_WORDS}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
