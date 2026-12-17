# SPEC 016 — Asset management

## Boundary (FR-001)

Acquisition cost must be positive. Accumulated depreciation cannot be negative or exceed cost. Net book value equals cost less accumulated depreciation. A handover identifies the asset, employee, date and location. This version does not calculate depreciation schedules.

## Records (FR-002)

| Module | Document | Required input |
| --- | --- | --- |
| assets | FixedAsset | code, asset_name, acquired_on, cost, depreciated, status_asset |
| assets | AssetTransfer | asset, employee, handover_date, location |

## Access and lifecycle (FR-003)

Enforce tenant, company, module and document permissions in the application service. For records with an approval workflow, the creator cannot approve and writes must use the current version. Keep the original history after cancellation.

## ERP 005 (FR-004)
Check transfers against the current asset and employee record when saving and during approval. A disposed asset is ineligible. A transfer cannot precede acquisition or the employee's stated start date. Recheck even if a draft was opened earlier.
