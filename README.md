# Personal storage on Telegram

Free cloud storage. Files are encrypted in the browser, cut into 19 MiB chunks and kept in a Telegram
channel. A Cloudflare Worker passes the chunks along and a D1 (SQLite) database remembers where they are.

- `frontend/`: React app. Encryption, chunking, zipping and reassembly happen here.
- `worker/`: Cloudflare Worker, database schema, backup job and tests. It also serves the built frontend.
- `backend/`: the old Python/Redis version. No longer used.

## Everyday commands (run in `worker/`)

| Command | What it does |
|---|---|
| `pnpm invite https://<your-app>.workers.dev` | Prints a one-time signup link, valid for 7 days |
| `pnpm run deploy` | Builds the frontend, updates the database schema and deploys |
| `pnpm dev` | Runs locally on port 8787. Uses the **real** Telegram channel but a local database. Build the frontend first. |
| `pnpm test` | Backend and browser tests against a fake Telegram |

Browser tests need `pnpm exec playwright-core install --with-deps chromium-headless-shell firefox webkit` once.
WebKit stands in for Safari, and `--phone` runs emulate a touch phone.

## Setup from scratch

1. Make a Telegram bot, and add it to a private channel as an admin that can post and delete messages.
2. Create `worker/.dev.vars` (never commit it):

   ```
   TELEGRAM_BOT_TOKEN=...
   TELEGRAM_CHAT_ID=...
   SERVER_SECRET=<openssl rand -hex 32>
   BACKUP_KEY=<openssl rand -hex 32>
   ```
3. Run `pnpm install` in `frontend/` and `worker/`, then in `worker/`:

   ```
   pnpm exec wrangler login
   pnpm exec wrangler d1 create personal-storage   # put the ID in wrangler.jsonc
   pnpm build
   pnpm exec wrangler d1 migrations apply DB --remote
   pnpm exec wrangler deploy --secrets-file .dev.vars
   ```

## Don't lose these

- **Your password and recovery key.** With both gone, your files can't be decrypted by anyone.
- **The bot.** Telegram file IDs only work for the bot that uploaded them. A new token for the same bot is fine.
- **`BACKUP_KEY`.** Without it the database backups can't be opened.
- **The messages in the channel.** Each one is a piece of a file.

## Sharing

Share a file from its row, or type a text under "Shared links". Anyone with the link can open it, without an
account, for 1, 7 or 30 days or until you remove it. The decryption secret is in the part of the link after `#`,
which browsers don't send to the server. Removing a link doesn't take back what someone already downloaded.

## Phones

Works in current mobile browsers (iOS 17.4 or newer). Keep the page open and in front during a transfer: phones pause
hidden pages. The screen is kept on while transfers run. If one is interrupted, retry it or choose the same file again.

## Backups

Every day at 19:43 UTC the Worker posts an encrypted copy of the database to the channel as
`storage-backup-<date>.bin` and keeps the latest 7. To restore, download one and follow the steps at the top of
`worker/scripts/restore.mjs`. Uploads left unfinished for 7 days are removed. Share
links aren't in the backup, so they stop working after a restore.

## Adding another platform

Write a module with `put`, `get` and `remove` like `worker/src/storage/telegram.js` and register it in
`worker/src/storage/index.js`. Every chunk records its platform, so existing files keep working. A platform with
a smaller file limit also needs a smaller `CHUNK_SIZE` in `frontend/src/lib/crypto.js`.
