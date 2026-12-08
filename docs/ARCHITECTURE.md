# Architecture Notes

This project is based on ERPNext / Frappe / POS Awesome.

The POS system contains linked frontend and backend flows. Frontend UI changes often affect invoice payloads, pricing, discounts, stock, offline cache, sync, and printing.

## Main Principles

1. Business logic should be centralized.
2. UI components should not contain duplicated business calculations.
3. Backend payloads must match ERPNext expectations.
4. Offline data must stay compatible with online API data.
5. Printing must reflect the final submitted invoice.
6. Performance matters because POS may handle many items and large carts.
7. Responsive layout must work on desktop, tablet, and POS screens.
8. Existing ERPNext/POS Awesome behavior should be preserved unless explicitly changed.

## Important Linked Areas

- POS item search
- Cart
- Pricing
- Discounts
- UOM
- Stock
- Customer
- Payments
- Offline cache
- Sync
- Printing
- Reports

## POS Profile as Central Configuration

POS Profile is one of the most important configuration sources in this project.

Many POS flows depend on POS Profile, including:

- Default company
- Default warehouse
- Default customer
- Selling price list
- Currency
- Payment methods
- Taxes and charges
- Stock behavior
- Print format
- Sales Invoice defaults
- Opening and closing shift behavior
- Offline data loading

When making changes, avoid hardcoding values that should come from POS Profile.

Frontend and backend logic must respect POS Profile settings consistently.

If a feature behaves differently based on POS Profile, Codex must trace that configuration before changing code.

## Preferred Architecture

Prefer:

- Shared services
- Shared composables
- Central stores
- Utility helpers
- Typed data contracts where available
- Clear separation between UI and business logic

Avoid:

- Duplicating pricing logic in multiple components
- Duplicating discount logic in item row, cart summary, and payment screen
- Directly changing invoice totals in UI without syncing payload logic
- Creating fixes that only work online but break offline mode
- Creating fixes that only work in browser print but break QZ Tray print

## Offline Pricing Data Layers

Offline pricing data follows this ownership path:

1. Backend offline-sync endpoints expose paginated, versioned master records.
2. The sync coordinator owns scheduling, watermarks, retries, and scope changes.
3. Sync adapters write normalized records through repository APIs.
4. Legacy caches remain compatibility outputs for existing UI flows.
5. Cart and invoice pricing continue using the existing flow until the
   deterministic pricing-engine phase is verified.

Normalized repositories currently cover:

- Item Prices, including UOM, currency, customer, and validity
- Pricing Rules and their item, item-group, and brand targets
- Dated Currency Exchange records for required multi-currency pairs

The IndexedDB schema and persistence worker must always declare the same latest
Dexie version.

## Workspace navigation

`frontend/src/posapp/config/workspaceModules.ts` supplies route paths and grouped
navigation for the existing workspaces. The shared navbar reads the active terminal
cashier for supervisor entries and the loaded POS Profile for Gift Cards and Cash
Movement. Frappe Page access and each API's authorization remain the security
boundary. Dashboard requests still validate the profile, company and server-resolved
cashier through the existing backend.

The drawer uses the Vuetify layout to reserve desktop space on workspace routes.
The POS route, including Counter Grid, uses the temporary drawer, as do smaller
screens. The customer display keeps its separate layout. The expansion preference
is browser-local and keyed to the authenticated session user and current POS Profile.
Route changes do not remount the shared layout or change the cart recovery scope.

Workspace Home is available in the POS sidebar and as the Workspace Home shortcut
in the POS Awesome Desk workspace. The shortcut opens `/app/posa-workspace`, whose
Page roles include purchase and stock users and managers. That Page mounts the same
Vue home using a separately built entry and skips billing bootstrap. The existing
`posapp` Page roles and default billing route are preserved.

The home API checks access to either Page, then uses Frappe's permission-filtered
Company list and offers ERPNext lists for readable document types. The company
selection becomes a list filter. ERPNext authorizes every document read and write.
The build manifest publishes the independent workspace entry alongside the existing
POS assets. Desk mounts it on page show and unmounts it on page hide.
