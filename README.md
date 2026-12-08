# Koreader + Readest Sync

Sync selected Readest books and highlights into Obsidian, and view reading statistics from Readest and Crosspoint.

## Features

- Choose exactly which books to sync from your full Readest web library (search, sort by recent reading or title, custom read dates, covers).
- Write each book's notes to its own folder and Markdown file under a configurable folder.
- WeChat Reading style note template with configurable rendering, including original highlight color markers, softer text backgrounds, timestamps, and comments.
- A reading statistics view with weekly / monthly / yearly bar charts, an annual heatmap, a reading calendar with book covers, per-book reading time, and per-book daily/hourly details.
- Three note sources: Readest, KOReader via Crosspoint, or merged results deduplicated by highlight text.
- Three reading statistics sources: Crosspoint, Readest, or the sum of both.
- Works on desktop and mobile, including iOS, using web-compatible networking and MD5 without Node.js or Electron APIs.

## Requirements

- An account is required for full access. You must have a [Readest](https://readest.com) account to connect the plugin.
- A [Crosspoint Sync](https://sync.crosspointreader.com) account is optional and only needed if you choose Crosspoint or the combined statistics source.

## Network use

The plugin connects to the following remote services, and only to these services:

- `https://web.readest.com` and `https://readest.supabase.co` — to sign in and pull your book list, highlights, and reading statistics from Readest.
- Your configured Crosspoint Sync server (default `https://sync.crosspointreader.com`) — to pull reading statistics when a Crosspoint-based source is selected.
- Book cover image URLs returned by Readest — to download covers into your vault.

The plugin does not send your notes or vault content back to any service.

## How to use

1. Install and enable the plugin.
2. Open the plugin settings and connect your Readest account with email and password.
3. Use the book selector ribbon icon to pick books, then save and sync. Notes are written to `booksFolder/Book Title/Book Title.md`.
4. Use the statistics ribbon icon to open the reading statistics view. Choose the statistics source in settings and click Refresh to reload data.

## Privacy

- There is no client-side telemetry and no analytics.
- Session tokens are stored through Obsidian's SecretStorage. Your Crosspoint password is stored as an MD5 auth key in SecretStorage, not in plain text in `data.json`.
- `data.json` contains only local settings and book metadata. Never commit it to a public repository.

## Development

The published `main.js` is a readable, unminified bundle. Builds target Obsidian `1.13.1` or later.

## License

MIT. See [LICENSE](./LICENSE).
