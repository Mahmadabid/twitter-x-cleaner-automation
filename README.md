# twitter-x-cleaner-automation

Browser automation toolkit for X (Twitter) — bulk delete posts, replies, retweets, and unlike posts. No API keys required.

## What it does

The script opens Chrome using your existing profile and lets you pick which actions to run:

- **Delete posts** — removes your own tweets one by one
- **Delete replies** — removes replies you have made
- **Undo retweets** — undoes reposts from your profile
- **Unlike posts** — removes likes from your liked posts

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
  1) Delete posts
  2) Delete replies
  3) Undo retweets
  4) Unlike posts
  5) All of the above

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
| Undo retweets | `output/undone-retweets.json` |
| Unlike posts | `output/unliked-posts.json` |

By default new runs append to existing logs. Pass `overwrite` as the third argument to start fresh.

## Reset Chrome automation profile

If Chrome gets stuck on an old session or you want to start fresh, run:

```bash
remove.bat
```

That removes the local `.chrome-automation` profile folder used by the script.

## Notes

- The script targets your own posts only. It skips anything it cannot delete.
- Retweets appear in your posts feed and are handled separately from original posts.
- If Chrome is installed in a non-standard location, update the Chrome path candidates at the top of `script.js`.
- Deletion speed depends on X's feed loading time. The script waits for each post to fully disappear before moving to the next one.