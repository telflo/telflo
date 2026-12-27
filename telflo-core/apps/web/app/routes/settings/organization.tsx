import { Fragment } from "react";
import { EditOrganization } from "~/components/settings/EditOrganization.js";
import { ConfigRollbackCard } from "~/components/settings/ConfigRollbackCard.js";
import { PublicInstallLinksCard } from "~/components/settings/PublicInstallLinksCard.js";
import { useCurrentUser } from "~/lib/use-current-user.js";

/**
 * Settings → Organization. Everyone sees the list and can create one, Edit
 * needs admin, and nobody is without an organization. Below the list, the
 * current organization's "Public install links" switch
 * and its "Configuration rollback" select, each keyed by it: another
 * organization's card starts afresh.
 */
export default function SettingsOrganizationRoute() {
  const organizationId = useCurrentUser()?.organization.id ?? null;
  return (
    <>
      <EditOrganization />
      {organizationId !== null && (
        <Fragment key={organizationId}>
          <PublicInstallLinksCard />
          <ConfigRollbackCard />
        </Fragment>
      )}
    </>
  );
}
