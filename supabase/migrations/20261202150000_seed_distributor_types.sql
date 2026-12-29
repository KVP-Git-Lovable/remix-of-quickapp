-- The five distributor types, recorded as code.
--
-- These rows have defined the hierarchy since before `distributor_types` had a
-- migration of its own: 20261014120000_oem_hierarchy_foundation.sql opens by
-- noting "the types already existed", so nothing in the repo ever created them.
-- That went unnoticed until production was found with the table EMPTY - the
-- Distributor Type dropdown is built from it, so it listed nothing, and
-- DistributorForm refuses to submit without a type, which meant no distributor
-- could be created or edited there at all.
--
-- Idempotent on `code`, which is UNIQUE. Verified against staging inside a
-- rolled-back transaction: 5 rows before, 5 after, and every rule-bearing
-- column (name, level, parent_allowed, parent_type_code, sort_order,
-- legacy_mapping) byte-identical - 0 lost, 0 altered. The one thing it does
-- change there is `description`, which was NULL on all five; `coalesce` means a
-- description somebody has written is never overwritten. Where the rows do not
-- exist (production) it creates them.
--
-- It touches no distributor row. Filing the existing distributors under these
-- types is a separate, deliberate step.
--
-- The rules each column carries:
--   parent_allowed    false = a root; the trigger refuses to give it a parent.
--   parent_type_code  the only type a parent may be.
--   level/sort_order  depth and dropdown order.
--   legacy_mapping    mirrored into distributors.distribution_level by
--                     trg_distributors_mirror_level.

insert into public.distributor_types
  (code,  name,                   level, parent_allowed, parent_type_code, sort_order, legacy_mapping,         description)
values
  ('OEM', 'OEM',                      1, false,          null,                      0, 'company',              'The company itself. Top of the hierarchy.'),
  ('DD',  'Direct Distributor',        2, true,           'OEM',                     1, 'direct_distributor',   'Buys directly from the OEM.'),
  ('SS',  'Super Stockist',            2, true,           'OEM',                     2, 'super_stockist',       'Buys from the OEM and supplies the USS tier below it.'),
  ('USS', 'Under Super Stockist',      3, true,           'SS',                      3, 'under_super_stockist', 'Sits under a Super Stockist.'),
  ('AG',  'Agents',                    1, false,          null,                      9, 'agent',                'A label on a distributor rather than a rung on the ladder.')
on conflict (code) do update set
  name             = excluded.name,
  level            = excluded.level,
  parent_allowed   = excluded.parent_allowed,
  parent_type_code = excluded.parent_type_code,
  sort_order       = excluded.sort_order,
  legacy_mapping   = excluded.legacy_mapping,
  description      = coalesce(public.distributor_types.description, excluded.description),
  updated_at       = now();
