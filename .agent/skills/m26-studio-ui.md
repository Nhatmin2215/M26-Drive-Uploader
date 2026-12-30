# Skill: M26 Studio UI & UX Guidelines

## 1. Aesthetic Direction
- **Theme:** Deep dark studio theme (`#0d0f12` canvas, `#15181e` surface panels, `#232730` subtle 1px borders, crisp zinc/slate text, electric cyan/blue primary accent, amber warning, red danger, emerald success).
- **Density:** Compact, utility-first desktop layout — zero marketing fluff, zero oversized hero cards, zero fake charts. Everything fits cleanly in a `960x680` window without awkward scrolling.
- **Typography:** Clean sans-serif for UI + `font-mono tabular-nums` for ALL numbers (MB/s, GB, %, ETA, file counts) so numbers never jitter while updating every 500ms.

## 2. UX Rules for Media Users
- **Non-Technical Friendly:** Never show raw CLI flags as primary labels. Show clear Vietnamese/bilingual labels like `Ảnh RAW/JPG (8 luồng · 16MB)` or `Video 4K/FHD (3 luồng · 64MB)`.
- **Live Feedback:** Always display currently uploading files (up to 6–8 rows with mini progress bars) so users *see* multi-threading in action and trust that the app is blazing fast.
- **Safety Visibility:** Keep the 24h Google Quota meter (`XX.X / 750 GB`) visible in the header bar at all times.
- **1-Click Recovery:** When `auth_expired` triggers, show a prominent banner with a single "Đăng nhập lại" button instead of telling the user to open a terminal.