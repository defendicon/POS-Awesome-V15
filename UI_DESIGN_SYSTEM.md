# Unified workspace design system

Reuse frontend/src/posapp/config/brandPalette.ts, plugins/vuetify.ts, styles/theme.css and
existing density/theme/layout preferences. POS Awesome identity and existing billing layouts remain.

Use a dark navy expandable sidebar with persistent icon rail, blue primary actions, green success,
red critical/overdue and neutral workspace surfaces. Resolve colors through shared tokens for
light/dark/automatic themes and retain RTL. Compact readable typography, desktop table rows
34–40px, radii 6–8px, outline icons, sticky list headers and inline actions.
Use right detail drawers and quick previews to avoid navigation/dialog overhead. Offer comfortable
density where useful. Respect reduced motion and keyboard focus. Mobile navigation must not
obscure billing actions; tablet behavior must preserve counter workflows.

Shared header: company/profile context, search, quick create, notifications, connectivity/sync,
user menu. Scope preferences by authenticated user/company/profile as appropriate. Changes in
presentation must not alter financial payloads, permissions, printing or offline transformations.
