/**
 * The organization's rollback mode for new fleets.
 *
 *   * organizations.config_rollback_mode: the config rollback mode a fleet
 *     takes when it is created in the organization: telflo_rollback (the
 *     default, so every existing organization keeps today's behavior),
 *     no_rollback or supervisor_rollback. Only an admin changes it (the
 *     API's check). A fleet keeps the mode it was created with: the
 *     opamp-server holds it, so changing this never touches an existing fleet.
 *
 * `organizations` has no row-level security and telflo_platform_runtime already
 * holds select, insert, update and delete on it (migration 009): no grant,
 * policy or definer changes.
 *
 * down drops the column (and its check with it).
 */

export const up = (pgm) => {
  pgm.sql(`
    alter table organizations
      add column config_rollback_mode text not null default 'telflo_rollback',
      add constraint ck_organizations_config_rollback_mode
        check (config_rollback_mode in ('telflo_rollback', 'no_rollback', 'supervisor_rollback'));

    comment on column organizations.config_rollback_mode is
      'the config rollback mode a new fleet of the organization takes:
       telflo_rollback (default), no_rollback or supervisor_rollback. Only an
       admin changes it; existing fleets keep the mode they were created with.';
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    alter table organizations drop column config_rollback_mode;
  `);
};
