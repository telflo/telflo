import { useId, type Ref } from "react";
import { ArrowUpDown, Pencil, Pin, Trash2 } from "lucide-react";
import { collectorGroupRole, type Collector, type CollectorGroup, type FleetType, type PublishedVersion } from "@telflo/contracts";
import { Badge } from "~/components/ui/badge.js";
import { Button } from "~/components/ui/button.js";
import { Checkbox } from "~/components/ui/checkbox.js";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "~/components/ui/tooltip.js";
import type { CollectorsListQuery, CollectorsSortColumn } from "~/lib/collectors.js";
import { groupColumnText, KUBERNETES_ROLE_LABELS } from "~/lib/kubernetes-groups.js";
import { CollectorConfigurationCell, DRIFT_TEXT_CLASSES } from "./CollectorConfigurationCell.js";
import { CollectorStatusCell } from "./CollectorStatusCell.js";
import { LastSeenCell } from "./LastSeenCell.js";
import { PublishedVersionLink } from "./PublishedVersionLink.js";
import { VariableGroupLink } from "./VariableGroupLink.js";

/*
 * A server fleet's collectors grid: plain table markup with the fleet list's
 * classes (`FleetsTable`; no @tanstack/react-table):
 * - a selection column first: a checkbox per row and one in the header for
 *   the page, the selection the tab's;
 * - "Group", "Target Version" and "Effective Version";
 * - "Variable group": the collector's pinned variable group, else its
 *   group's, else "Organization values" (a dash while the groups are unread
 *   and it has no pin), a button opening each variable's value and where it
 *   comes from (`VariableGroupLink`: the pin's override, then the group's,
 *   then the organization's);
 * - Name and Last seen sort, server-side: `aria-sort` on the sorted header
 *   only, none for the API's default (newest first);
 * - Status from the server's `liveness` (Online, Warning, Unknown, Offline:
 *   `CollectorStatusCell`), then a Configuration column from its `drift`
 *   (In sync, Pending pickup, Apply failed, Drifted, Nothing assigned:
 *   `CollectorConfigurationCell`), each a dot and words with its meaning as
 *   tooltip and screen-reader text; Last seen how long ago as plain text,
 *   its full time the tooltip (`LastSeenCell`). Status is the liveness, so
 *   a collector gone unseen never shows a green "In sync". Configuration
 *   sits after Status, before Version: Status keeps its place, and the sync
 *   sits beside the version it is about;
 * - Target Version and Effective Version, centered, with a narrow column
 *   between them holding "=" when the collector runs its target and "≠"
 *   when it doesn't (nothing when neither is known), in the Configuration
 *   dot's color, its words for screen readers only; each version
 *   "{configurationName} @v{n}" linked to the editor (`PublishedVersionLink`,
 *   as the Groups tab's), "Deleted configuration" for a version the platform
 *   no longer holds, or a dash. Target Version is what resolves for the
 *   collector, its pin else its group's version (`TARGET_MEANINGS`);
 *   Effective Version is what it actually runs (`effective`: after a
 *   rollback, the version it went back to; `EFFECTIVE_MEANINGS`, as the
 *   details say it). Each form's meaning is tooltip text on a focusable
 *   trigger and screen-reader text, as Status, Configuration and Last seen;
 *   a version's one tooltip holds its full text, then its meaning;
 * - no collector, group or fleet name, IP address or version label in an
 *   attribute (no `title`, no `aria-label`): each row's buttons and checkbox
 *   are named by `aria-labelledby` pointing at hidden text ("Edit {name}",
 *   the `FleetRowActions` pattern), whose ids hold the table's `useId` and
 *   the collector's id; the names are text in the masked shell.
 * A Kubernetes-supervisor fleet's grid: its Group column, where a server
 * fleet's is, shows the role's badge ("Agent", "Cluster" or "Gateway", from
 * the collector's group by `collectorGroupRole`), then a gateway's name (the
 * Agent and the Cluster their badge alone), as the Groups tab; a dash while
 * the groups are unread. A pinned collector's name has a small pin before it
 * (`PinnedMark`), its words as tooltip and screen-reader text. The Name
 * button opens the details (`onOpen`), the
 * row actions the edit and delete dialogs (`onEdit`, `onDelete`); the
 * checkboxes the tab's selection, whose bar (`CollectorsSelectionBar`) opens
 * the bulk actions.
 */

const HEAD_BASE_CLASS =
  "h-9 whitespace-nowrap px-3 align-middle font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground";
const HEAD_CLASS = `${HEAD_BASE_CLASS} text-left`;
const CELL_CLASS = "px-3 py-2.5 align-middle";
const ROW_CLASS = "border-b transition-colors hover:bg-muted/40";
const ACTION_CLASS = "h-7 w-7";

/** What a collector's IP Address column shows: its host's address, else its own, else nothing. */
export function collectorAddress(collector: Collector): string | null {
  return collector.reported.hostIp ?? collector.reported.ip ?? null;
}

const DASH = <span className="text-muted-foreground">—</span>;

/** The Target Version cell's three forms: a published version assigned, one of a configuration since deleted, nothing assigned. */
export type TargetForm = "version" | "deleted" | "nothing";

/** Which form what resolves for a collector takes (its pin, else its group's version). */
export function targetForm(resolution: Collector["resolution"]): TargetForm {
  if (resolution === null) return "nothing";
  return resolution.version === null ? "deleted" : "version";
}

/**
 * What each form means: the version assigned to the collector, as the grid's
 * Target Version tooltip says it. Fixed words: never a name, label or id.
 */
export const TARGET_MEANINGS: Record<TargetForm, string> = {
  version: "Its target: its pin, else its group's published version.",
  nothing: "Nothing assigned: no pin, and no published version on its group.",
  deleted: "Its target is a version of a configuration since deleted.",
};

/**
 * What a collector runs (`effective`), against what resolves for it: nothing
 * reported yet; bytes no known published version holds; a version of a
 * configuration since deleted (or a published version deleted since it was
 * sent); one it reports failing to apply, or still applying; its target; an
 * earlier version after a rollback; another version (a new target not yet
 * applied); or a version while it has no target.
 */
export type EffectiveForm =
  | "nothing"
  | "unknown"
  | "deleted"
  | "failing"
  | "applying"
  | "target"
  | "rolledBack"
  | "other"
  | "untargeted";

/**
 * Which form what a collector runs takes. Its reported hash is the one it
 * tried, so a failure or an apply in progress names that version too: the
 * status comes before any comparison with the target.
 */
export function effectiveForm(collector: Pick<Collector, "effective" | "resolution" | "served" | "drift">): EffectiveForm {
  const { effective, resolution, served, drift } = collector;
  if (effective === null) return "nothing";
  if (effective.publishedVersionId === null) {
    // The bytes it was sent, their published version deleted since (the opamp-server then names none).
    const sentAndDeleted = served !== null && served.publishedVersionId === null && served.sha256 === effective.sha256;
    return sentAndDeleted ? "deleted" : "unknown";
  }
  if (effective.status === "failed") return "failing";
  if (effective.status === "applying") return "applying";
  if (effective.version === null) return "deleted";
  if (resolution === null) return "untargeted";
  if (effective.publishedVersionId === resolution.publishedVersionId) return "target";
  return drift === "rolledBack" ? "rolledBack" : "other";
}

/** What each form means, as the grid's Effective Version tooltip and the details' row say it. Fixed words: never a name, label or id. */
export const EFFECTIVE_MEANINGS: Record<EffectiveForm, string> = {
  nothing: "Nothing reported yet.",
  unknown: "Unknown: not a published version Telflo sent.",
  deleted: "Running a version of a configuration since deleted.",
  failing: "Reports failing to apply this version.",
  applying: "Applying this version.",
  target: "Running its target version.",
  rolledBack: "Rolled back: running an earlier version than its target.",
  other: "Running another version than its target.",
  untargeted: "Running a published version; it has no target now.",
};

const TRIGGER_FOCUS_CLASS = "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40";

/**
 * A version cell: "{configurationName} @v{n}" linked to the editor, the link
 * itself the tooltip's trigger (`PublishedVersionLink`: its tooltip the full
 * text, then the meaning), its screen-reader copy beside it so the link's
 * name stays the version; else "Deleted configuration" or a dash, a
 * focusable span as Status's and Configuration's, its copy inside. Meanings
 * are tooltip and screen-reader text, never a `title` or an `aria-label` (a
 * tooltip never shows on touch).
 */
function VersionCell({ version, empty, meaning }: { version: PublishedVersion | null; empty: "dash" | "deleted"; meaning: string }) {
  if (version !== null) {
    return (
      <>
        <PublishedVersionLink version={version} meaning={meaning} />
        <span className="sr-only"> ({meaning})</span>
      </>
    );
  }
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className={`${empty === "dash" ? "" : "text-[13px] "}text-muted-foreground ${TRIGGER_FOCUS_CLASS}`}>
            {empty === "dash" ? "—" : "Deleted configuration"}
            <span className="sr-only"> ({meaning})</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-72">
          {meaning}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Whether what a collector runs is its target: "same" when both name one
 * published version, "different" when they don't (one of them unknown
 * included), "none" when neither is known.
 */
export function versionMatch(collector: Pick<Collector, "resolution" | "effective">): "same" | "different" | "none" {
  const target = collector.resolution?.publishedVersionId ?? null;
  const ran = collector.effective?.publishedVersionId ?? null;
  if (target === null && ran === null) return "none";
  return target === ran ? "same" : "different";
}

/** The match column's screen-reader words, the sign itself hidden from assistive technology. */
export const VERSION_MATCH_WORDS = { same: "Same version", different: "Different versions" } as const;

/**
 * The sign between Target Version and Effective Version: "=" for the same
 * version, "≠" for different ones, nothing when neither is known; in the
 * Configuration dot's color, so a rollback's "≠" is the warning's and a
 * failure's "=" the failure's.
 */
function VersionMatchCell({ collector }: { collector: Collector }) {
  const match = versionMatch(collector);
  if (match === "none") return null;
  return (
    <span className={`font-mono text-[13px] font-semibold ${DRIFT_TEXT_CLASSES[collector.drift]}`}>
      <span aria-hidden="true">{match === "same" ? "=" : "≠"}</span>
      <span className="sr-only">{VERSION_MATCH_WORDS[match]}</span>
    </span>
  );
}

/** The pin mark's tooltip and screen-reader words. Fixed words: never a name or a version. */
export const PINNED_WORDS = "Pinned to a version: it doesn't follow its group's.";

/**
 * A small pin before a pinned collector's name: a focusable span, its words
 * as tooltip and screen-reader text, the icon hidden from assistive
 * technology; the name's button and its accessible name are unchanged.
 */
function PinnedMark() {
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className={`mr-1.5 inline-flex align-[-1px] text-muted-foreground ${TRIGGER_FOCUS_CLASS}`}>
            <Pin className="h-3 w-3" aria-hidden="true" />
            <span className="sr-only">{PINNED_WORDS}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-72">
          {PINNED_WORDS}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Target Version: what resolves for the collector, its pin else its group's version. */
function TargetVersionCell({ resolution }: { resolution: Collector["resolution"] }) {
  return (
    <VersionCell
      version={resolution?.version ?? null}
      empty={resolution === null ? "dash" : "deleted"}
      meaning={TARGET_MEANINGS[targetForm(resolution)]}
    />
  );
}

/** Effective Version: the published version it actually runs (after a rollback, the one it went back to). */
function EffectiveVersionCell({ collector }: { collector: Collector }) {
  const form = effectiveForm(collector);
  const version = form === "nothing" || form === "unknown" ? null : (collector.effective?.version ?? null);
  return <VersionCell version={version} empty={form === "nothing" || form === "unknown" ? "dash" : "deleted"} meaning={EFFECTIVE_MEANINGS[form]} />;
}

interface SortHeaderProps {
  column: CollectorsSortColumn;
  label: string;
  query: Pick<CollectorsListQuery, "sort" | "order">;
  onSort: (column: CollectorsSortColumn) => void;
}

/** A sortable header: a ghost button with `ArrowUpDown`; `aria-sort` only while it is the sorted column. */
function SortHeader({ column, label, query, onSort }: SortHeaderProps) {
  const sorted = query.sort === column;
  return (
    <th className={HEAD_CLASS} aria-sort={sorted ? (query.order === "asc" ? "ascending" : "descending") : undefined}>
      <Button
        variant="ghost"
        onClick={() => onSort(column)}
        className="-ml-2 h-7 px-2 font-mono text-[11px] font-medium uppercase tracking-[0.06em]"
      >
        {label}
        <ArrowUpDown className="ml-1 h-3 w-3" aria-hidden="true" />
      </Button>
    </th>
  );
}

export interface CollectorsTableProps {
  collectors: Collector[];
  /** The fleet's groups, for the Group column; null while none has been read (a dash). */
  groups: CollectorGroup[] | null;
  /** The sort shown. */
  query: Pick<CollectorsListQuery, "sort" | "order">;
  onSort: (column: CollectorsSortColumn) => void;
  /** The time Last seen is reckoned at: the tab's render. */
  now: number;
  /** The selected collectors' ids (on this page). */
  selected: ReadonlySet<string>;
  /** Selects or deselects one collector. */
  onSelect: (collectorId: string, selected: boolean) => void;
  /** Selects every collector on the page, or none. */
  onSelectAll: (selected: boolean) => void;
  /** The Name button: the details; `from` the button, where the focus goes back as they close. */
  onOpen?: (collector: Collector, from: HTMLElement) => void;
  /** The row's "Edit collector": the edit dialog. */
  onEdit?: (collector: Collector, from: HTMLElement) => void;
  /** The row's "Delete collector record": the delete dialog. */
  onDelete?: (collector: Collector, from: HTMLElement) => void;
  /** The first row's Name button: where the focus goes when a dialog's row is gone. */
  firstNameRef?: Ref<HTMLButtonElement> | undefined;
  /** The fleet's type: a Kubernetes fleet's Group column shows the role's badge, then a gateway's name. */
  fleetType?: FleetType;
}

export function CollectorsTable({
  collectors,
  groups,
  query,
  onSort,
  now,
  selected,
  onSelect,
  onSelectAll,
  onOpen,
  onEdit,
  onDelete,
  firstNameRef,
  fleetType = "server",
}: CollectorsTableProps) {
  const idPrefix = useId();
  const kubernetes = fleetType === "kubernetes-supervisor";
  const groupsById = new Map((groups ?? []).map((group) => [group.id, group]));
  const selectedCount = collectors.filter((collector) => selected.has(collector.id)).length;
  const allSelected = collectors.length > 0 && selectedCount === collectors.length;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="relative w-full overflow-auto">
        <table className="w-full caption-bottom text-[13px]">
          <thead className="[&_tr]:border-b">
            <tr className={ROW_CLASS}>
              <th className={`${HEAD_CLASS} w-10`}>
                <Checkbox
                  aria-label="Select all on this page"
                  checked={allSelected ? true : selectedCount > 0 ? "indeterminate" : false}
                  onCheckedChange={(checked) => onSelectAll(checked === true)}
                />
              </th>
              <SortHeader column="name" label="Name" query={query} onSort={onSort} />
              <th className={HEAD_CLASS}>IP Address</th>
              <th className={HEAD_CLASS}>Group</th>
              <th className={HEAD_CLASS}>Variable group</th>
              <th className={HEAD_CLASS}>Status</th>
              <th className={HEAD_CLASS}>Configuration</th>
              <th className={`${HEAD_BASE_CLASS} text-center`}>Target Version</th>
              <th className={`${HEAD_BASE_CLASS} w-8 px-0 text-center`}>
                <span className="sr-only">Versions match</span>
              </th>
              <th className={`${HEAD_BASE_CLASS} text-center`}>Effective Version</th>
              <SortHeader column="lastSeen" label="Last seen" query={query} onSort={onSort} />
              <th className={HEAD_CLASS}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="[&_tr:last-child]:border-0">
            {collectors.map((collector, index) => {
              const rowId = `${idPrefix}-collector-${collector.id}`;
              const address = collectorAddress(collector);
              const group = groupsById.get(collector.groupId);
              const groupName = group === undefined ? null : groupColumnText(group, fleetType);
              const role = group === undefined ? null : collectorGroupRole(group, fleetType);
              return (
                <tr key={collector.id} className={ROW_CLASS}>
                  <td className={CELL_CLASS}>
                    <span id={`${rowId}-select`} className="sr-only" hidden>
                      Select {collector.name}
                    </span>
                    <Checkbox
                      aria-labelledby={`${rowId}-select`}
                      checked={selected.has(collector.id)}
                      onCheckedChange={(checked) => onSelect(collector.id, checked === true)}
                    />
                  </td>
                  <td className={CELL_CLASS}>
                    {collector.pin !== null && <PinnedMark />}
                    <button
                      ref={index === 0 ? firstNameRef : undefined}
                      type="button"
                      onClick={(event) => onOpen?.(collector, event.currentTarget)}
                      className="text-[13px] font-medium text-brand hover:underline focus:underline focus:outline-none"
                      title="View collector details"
                    >
                      {collector.name}
                    </button>
                  </td>
                  <td className={CELL_CLASS}>
                    {address === null ? DASH : <span className="font-mono text-xs text-foreground">{address}</span>}
                  </td>
                  <td className={CELL_CLASS}>
                    {kubernetes && role !== null ? (
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline">{KUBERNETES_ROLE_LABELS[role]}</Badge>
                        {role === "gateway" && groupName !== null && (
                          <>
                            {" "}
                            <span className="text-[13px] text-foreground">{groupName}</span>
                          </>
                        )}
                      </div>
                    ) : groupName === null ? (
                      DASH
                    ) : (
                      <span className="text-[13px] text-foreground">{groupName}</span>
                    )}
                  </td>
                  <td className={CELL_CLASS}>
                    <VariableGroupLink
                      pinnedVariableGroupId={collector.pinnedVariableGroupId}
                      groupVariableGroupId={group === undefined ? undefined : group.variableGroupId}
                    />
                  </td>
                  <td className={CELL_CLASS}>
                    <CollectorStatusCell liveness={collector.liveness} />
                  </td>
                  <td className={CELL_CLASS}>
                    <CollectorConfigurationCell drift={collector.drift} />
                  </td>
                  <td className={CELL_CLASS}>
                    <div className="text-center">
                      <TargetVersionCell resolution={collector.resolution} />
                    </div>
                  </td>
                  <td className="w-8 px-0 py-2.5 text-center align-middle">
                    <VersionMatchCell collector={collector} />
                  </td>
                  <td className={CELL_CLASS}>
                    <div className="text-center">
                      <EffectiveVersionCell collector={collector} />
                    </div>
                  </td>
                  <td className={CELL_CLASS}>
                    <LastSeenCell lastSeenAt={collector.lastSeenAt} now={now} />
                  </td>
                  <td className={CELL_CLASS}>
                    <div className="flex items-center justify-end gap-1">
                      <span id={`${rowId}-edit`} className="sr-only" hidden>
                        Edit {collector.name}
                      </span>
                      <span id={`${rowId}-delete`} className="sr-only" hidden>
                        Delete {collector.name}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className={`${ACTION_CLASS} text-muted-foreground hover:text-foreground`}
                        title="Edit collector"
                        aria-labelledby={`${rowId}-edit`}
                        onClick={(event) => onEdit?.(collector, event.currentTarget)}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className={`${ACTION_CLASS} text-fail hover:bg-fail-soft hover:text-fail`}
                        title="Delete collector record"
                        aria-labelledby={`${rowId}-delete`}
                        onClick={(event) => onDelete?.(collector, event.currentTarget)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
