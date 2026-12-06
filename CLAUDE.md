Do not use em-dashes in the user interface and in any markdown file like README, CHANGELOG.
Also the versioning is just one jump per day, considering CET time zone, so CHANGELOG file and versioning keeps one version per day (this include also minor versions and patch levels).
Also tool tips must be rendered in CSS for fast pre loading.
Links do not have underline, but they change color on hover.
Also make sure both README.md and CHANGELOG.md becomes not large files, you do not need to be verbose: CHANGELOG.md must have for each version sections like Added, Changed, Fixed with bullet points that resembles an executive summary brief and not a verbose text.
Same for README.md, it must be easy to understand, and with sections like Setup, Usage, etc.

Project conventions:
- Start the app with `./runWebApp.sh` (`--prod` for production). The port comes from `PORT_NUMBER` in `config.env` (default 3000), read by both the script and `scripts/next.mjs`.
- `config.env` holds API keys: never commit, push or print it. Add new settings to `config.env.example`.
- Colors only through the semantic tokens in `app/globals.css` (light and dark). No hex values in components; the PDF mirrors the light tokens.
- Signed amounts: green with `+`, red with a minus sign, zero in neutral text. External flows (deposits and withdrawals) are labeled in blue.
- Every interactive element keeps the visible focus ring; text contrast at least 4.5:1 in both themes.
- Tooltips use the `.has-tip` and `.tooltip` CSS classes, never the native `title` attribute.
- The docs page content lives in `lib/docs.ts`: keep it in sync with README.md.
- Dates use the CSS calendar in `components/DatePicker.tsx`, never native date inputs.
