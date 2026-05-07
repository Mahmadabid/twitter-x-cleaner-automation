# 🚨 Project Moved — New Version Available

This project has been completely rebuilt as a modern **Electron + TypeScript application with a full UI**.

---

## 👉 New Project Location

🚀 **New Repository (Recommended):**  
https://github.com/Mahmadabid/vibed-puppet

---

## ✨ What’s New

The new version includes:

- 🖥️ Full desktop UI (Electron app)
- ⚡ Improved performance and architecture
- 🔧 TypeScript-based codebase (more stable & maintainable)
- 📦 Better project structure and scalability
- 🧠 Improved user experience compared to the script-based version

---

## ⚠️ Important Notice

- This repository is now considered **legacy**
- No new features will be added here
- Only critical fixes (if any) will be applied
- Please migrate to the new Electron application for continued updates

---

## 🔄 Migration

If you were using this repository:

👉 Simply switch to the new app:  
https://github.com/Mahmadabid/vibed-puppet

No manual migration is required in most cases.

---

## 📌 Recommendation

For the best experience and future updates, please use the new Electron application.

---

Thank you for using this project 🙌

# twitter-x-cleaner-automation

Browser automation toolkit for X (Twitter) — bulk delete posts, replies, media, highlights, undo retweets, and unlike posts. No API keys required.

## What it does

The script opens Chrome using your existing profile and lets you pick which actions to run:

- **Delete posts** — removes your own tweets and reposts
- **Delete replies** — removes replies you have made, with a link to the original tweet
- **Unlike posts** — removes likes from your liked posts
- **Delete media** — removes posts from your media tab
- **Delete highlights** — removes posts from your highlights tab

Each action saves a log to the `output/` folder so you always have a record of what was removed.

## Requirements

- Windows
- Node.js 18 or newer
- Google Chrome installed locally
- An X (Twitter) account

The script uses `puppeteer-core`, so it relies on your installed Chrome instead of downloading a separate browser.

## Install

```bash
npm install
```

## Run

```bash
node script.js
```

You will be prompted to choose what to delete:

```
What would you like to do? (enter numbers separated by commas)
  1) Delete posts (includes reposts)
  2) Delete replies
  3) Unlike posts
  4) Delete media
  5) Delete highlights
  6) All of the above

Your choice (e.g. 1,3,4):
```

Enter any combination and press Enter. The script will open Chrome, detect your profile automatically, and start processing.

The first run may open Chrome and prompt you to sign in to X. If that happens, ```sign in and press Enter in the terminal``` and the session will be saved for all future runs. If you have multiple X accounts, make sure to sign in to the one you want to clean up.

## Arguments

```bash
node script.js [username] [limit] [overwrite]
```

| Argument | Description | Default |
|---|---|---|
| `username` | Your X handle e.g. `@handle` | Auto-detected |
| `limit` | Max number of items to delete per action | All |
| `overwrite` | Pass `overwrite` to replace log files instead of appending | Append |

Examples:

```bash
# Auto-detect username, delete everything
node script.js

# Pass username explicitly, delete up to 100 items
node script.js @yourhandle 100

# Start fresh logs instead of appending
node script.js @yourhandle 100 overwrite
```

## Output

Each action writes to its own log file inside `output/`:

| Action | Log file |
|---|---|
| Delete posts | `output/deleted-posts.json` |
| Delete replies | `output/deleted-replies.json` |
| Unlike posts | `output/unliked-posts.json` |
| Delete media | `output/deleted-media.json` |
| Delete highlights | `output/deleted-highlights.json` |

Reply entries include a `repliedTo` field with a direct link to the original tweet. By default new runs append to existing logs. Pass `overwrite` as the third argument to start fresh.

## Rate limiting

X enforces a rate limit on delete actions. If the limit is hit, the script automatically pauses for 60 seconds, reloads the page, and resumes without any manual intervention.

## Reset Chrome automation profile

If Chrome gets stuck on an old session or you want to sign in with a different account, delete the automation profile folder:

```bash
rmdir /s /q .chrome-automation
```

The next run will open a fresh Chrome window and ask you to sign in again.

## Notes

- The script targets your own posts only. It skips anything it cannot delete.
- Reposts appear on the posts tab and are handled automatically alongside original tweets.
- If Chrome is installed in a non-standard location, update the Chrome path candidates at the top of `script.js`.
- Deletion speed depends on X's feed loading time. The script waits for each post to fully disappear from the DOM before moving to the next one.
