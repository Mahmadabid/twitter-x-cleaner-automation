const puppeteer = require("puppeteer-core");
const readline  = require("node:readline");
const path      = require("node:path");
const os        = require("node:os");
const fs        = require("node:fs");

// ─── CONFIG ───────────────────────────────────────────────────────────────────
const X_USERNAME         = process.argv[2] ?? null;
const DELETE_LIMIT       = Number(process.argv[3]) || Infinity;
const APPEND_MODE        = process.argv[4] !== "overwrite";
const AUTOMATION_PROFILE = path.join(__dirname, ".chrome-automation");
const OUT_DIR            = path.join(__dirname, "output");
// ──────────────────────────────────────────────────────────────────────────────

if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function ask(msg) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(msg, ans => { rl.close(); resolve(ans.trim()); });
  });
}

function loadLog(file) {
  if (APPEND_MODE && fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch {}
  }
  return [];
}

function saveLog(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf-8");
}

function findChrome() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
  ];
  return candidates.find(p => fs.existsSync(p));
}

async function waitForTweet(page) {
  for (let i = 0; i < 5; i++) {
    const el = await page.$('[data-testid="tweet"]');
    if (el) return el;
    await sleep(3000);
  }
  return null;
}

// ── Delete own posts / replies ────────────────────────────────────────────────
async function deletePosts(page, profileUrl, tab, logFile, state) {
  const tabUrl = tab === "replies" ? `${profileUrl}/with_replies` : profileUrl;
  const log = loadLog(logFile);
  let count = log.length;
  let emptyScrolls = 0;

  console.log(`\nNavigating to ${tab} tab...`);
  await page.goto(tabUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
  try {
    await page.waitForSelector('[data-testid="tweet"]', { timeout: 10000 });
  } catch {
    console.log(`No ${tab} found — skipping.`);
    return;
  }
  console.log(`Starting ${tab} deletion...\n`);

  // Extract handle from profileUrl e.g. https://x.com/handle
  const ownHandle = profileUrl.split("/").pop().toLowerCase();

  let lastDeletedId = null;
  let sameIdStreak = 0;

  while (count < DELETE_LIMIT) {
    // Find the first tweet that belongs to this user
    const tweets = await page.$$('[data-testid="tweet"]');
    let tweet = null;
    for (const t of tweets) {
      const authorHandle = await page.evaluate(el => {
        const link = el.querySelector('a[href*="/status/"]');
        if (!link) return null;
        // href is like /username/status/123
        return link.getAttribute("href")?.split("/")?.[1]?.toLowerCase() ?? null;
      }, t);
      if (authorHandle === ownHandle) { tweet = t; break; }
    }

    if (!tweet) {
      await page.evaluate(() => window.scrollBy(0, 500));
      emptyScrolls++;
      if (emptyScrolls > 9) { console.log("No more posts found."); break; }
      await sleep(3000);
      continue;
    }
    emptyScrolls = 0;

    const { postText, tweetId } = await page.evaluate((el, handle) => {
      const statusLinks = Array.from(el.querySelectorAll('a[href*="/status/"]'));
      const ownLink = statusLinks.find(l => l.getAttribute("href")?.split("/")?.[1]?.toLowerCase() === handle);
      const id = ownLink?.getAttribute("href")?.split("/status/")?.[1] ?? null;
      return {
        postText: el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() ?? "(no text)",
        tweetId: id,
      };
    }, tweet, ownHandle);

    // For replies tab: find the link of the tweet being replied to (the parent tweet above)
    const repliedToUrl = tab === "replies" ? await page.evaluate((el, handle) => {
      // Walk up to find the thread container, then find a tweet NOT by us
      let node = el.parentElement;
      for (let i = 0; i < 10; i++) {
        if (!node) break;
        // Look for sibling tweets in the same thread group
        const allTweets = node.querySelectorAll('article[data-testid="tweet"]');
        for (const t of allTweets) {
          const statusLink = t.querySelector('a[href*="/status/"]');
          if (!statusLink) continue;
          const tweetHandle = statusLink.getAttribute("href")?.split("/")?.[1]?.toLowerCase();
          if (tweetHandle && tweetHandle !== handle) {
            return "https://x.com" + statusLink.getAttribute("href");
          }
        }
        node = node.parentElement;
      }
      return null;
    }, tweet, ownHandle) : null;

    // Check for rate limit — pause and reload if hit
    if (state.rateLimited) {
      const waitSec = 60;
      console.log(`⏳ Rate limited by X (429). Waiting ${waitSec}s before continuing...`);
      await sleep(waitSec * 1000);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      await sleep(3000);
      state.rateLimited = false;
      continue;
    }

    // Re-query caret fresh to avoid stale element errors
    let menuOpened = false;
    for (let retry = 0; retry < 3; retry++) {
      try {
        // Re-find the tweet each retry in case DOM refreshed
        const freshTweets = await page.$$('[data-testid="tweet"]');
        let freshTweet = null;
        for (const t of freshTweets) {
          const authorHandle = await page.evaluate(el => {
            const link = el.querySelector('a[href*="/status/"]');
            return link?.getAttribute("href")?.split("/")?.[1]?.toLowerCase() ?? null;
          }, t);
          if (authorHandle === ownHandle) { freshTweet = t; break; }
        }
        if (!freshTweet) break;

        const caret = await freshTweet.$('[data-testid="caret"]');
        if (!caret) break;
        await caret.click();
        await page.waitForSelector('[role="menuitem"]', { timeout: 3000 });
        menuOpened = true;
        break;
      } catch {
        await page.keyboard.press("Escape");
        await sleep(1000);
      }
    }
    if (!menuOpened) {
      await page.evaluate(() => window.scrollBy(0, 300));
      await sleep(800);
      continue;
    }

    const hasDelete = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="menuitem"]')).some(i => i.innerText?.trim().toLowerCase() === "delete")
    );

    if (!hasDelete) {
      await page.keyboard.press("Escape");
      await sleep(300);
      await page.evaluate(() => window.scrollBy(0, 300));
      await sleep(800);
      emptyScrolls++;
      if (emptyScrolls > 10) { console.log("Too many non-deletable posts — stopping."); break; }
      continue;
    }

    emptyScrolls = 0;

    await page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="menuitem"]'))
        .find(i => i.innerText?.trim().toLowerCase() === "delete")?.click()
    );

    try {
      await page.waitForSelector('[data-testid="confirmationSheetConfirm"]', { timeout: 3000 });
      await page.click('[data-testid="confirmationSheetConfirm"]');
    } catch {
      await page.evaluate(() =>
        Array.from(document.querySelectorAll('[role="button"]'))
          .find(b => b.innerText?.trim().toLowerCase() === "delete")?.click()
      );
    }

    // Verify deletion actually happened — if tweet is still there, don't count it
    let actuallyDeleted = false;
    try {
      await page.waitForFunction(
        txt => !Array.from(document.querySelectorAll('[data-testid="tweetText"]')).some(el => el.innerText?.trim() === txt),
        { timeout: 5000 }, postText
      );
      actuallyDeleted = true;
    } catch {
      // Tweet still visible — deletion failed silently
      console.log(`⚠️  Deletion did not go through for: "${postText.substring(0, 60)}" — retrying...`);
      await sleep(1000);
    }

    if (!actuallyDeleted) continue;

    // Detect stuck loop by tweet ID — same ID appearing repeatedly means X isn't removing it
    if (tweetId && tweetId === lastDeletedId) {
      sameIdStreak++;
      if (sameIdStreak >= 3) {
        console.log("⚠️  Same tweet ID appearing repeatedly — reloading page...");
        await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
        await sleep(3000);
        sameIdStreak = 0;
        lastDeletedId = null;
        continue;
      }
    } else {
      sameIdStreak = 0;
    }
    lastDeletedId = tweetId;

    count++;
    const entry = { index: count, text: postText, tweetId: tweetId ?? undefined, deletedAt: new Date().toISOString() };
    if (repliedToUrl) entry.repliedTo = repliedToUrl;
    log.push(entry);
    console.log(`🗑️  [${count}] "${postText.substring(0, 80)}"`);
    saveLog(logFile, log);
  }

  console.log(`✅ ${tab}: deleted ${count - log.length + count} item(s).`);
}

// ── Undo retweets ─────────────────────────────────────────────────────────────
async function undoRetweets(page, profileUrl, logFile, state) {
  const log = loadLog(logFile);
  let count = log.length;
  let emptyScrolls = 0;

  console.log("\nNavigating to posts tab for retweets...");
  await page.goto(profileUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
  try {
    await page.waitForSelector('[data-testid="tweet"]', { timeout: 10000 });
  } catch {
    console.log("No posts found for retweets — skipping.");
    return;
  }
  console.log("Looking for retweets...\n");

  while (count < DELETE_LIMIT) {
    // Find a retweet (has "Undo repost" in its caret menu)
    const tweets = await page.$$('[data-testid="tweet"]');
    let found = false;

    for (const tweet of tweets) {
      const caret = await tweet.$('[data-testid="caret"]');
      if (!caret) continue;
      await caret.click();

      try { await page.waitForSelector('[role="menuitem"]', { timeout: 2000 }); }
      catch { await page.keyboard.press("Escape"); continue; }

      const hasUndo = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[role="menuitem"]'))
          .some(i => i.innerText?.toLowerCase().includes("undo repost"))
      );

      if (!hasUndo) { await page.keyboard.press("Escape"); await sleep(200); continue; }

      const postText = await page.evaluate(el =>
        el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() ?? "(retweet)"
      , tweet);

      await page.evaluate(() =>
        Array.from(document.querySelectorAll('[role="menuitem"]'))
          .find(i => i.innerText?.toLowerCase().includes("undo repost"))?.click()
      );

      await sleep(800);
      count++;
      log.push({ index: count, text: postText, undoneAt: new Date().toISOString() });
      console.log(`↩️  [${count}] Undo repost: "${postText.substring(0, 80)}"`);
      saveLog(logFile, log);
      found = true;
      break;
    }

    if (!found) {
      await page.evaluate(() => window.scrollBy(0, 500));
      emptyScrolls++;
      if (emptyScrolls > 9) { console.log("No more retweets found."); break; }
      await sleep(3000);
    } else {
      emptyScrolls = 0;
    }
  }
}

// ── Unlike posts ──────────────────────────────────────────────────────────────
async function unlikePosts(page, profileUrl, logFile, state) {
  const log = loadLog(logFile);
  let count = log.length;
  let emptyScrolls = 0;

  console.log("\nNavigating to likes tab...");
  await page.goto(`${profileUrl}/likes`, { waitUntil: "domcontentloaded", timeout: 30000 });

  try { await page.waitForSelector('[data-testid="tweet"]', { timeout: 10000 }); }
  catch { console.log("No likes found — skipping."); return; }

  console.log("Starting unlike...\n");

  while (count < DELETE_LIMIT) {
    const tweet = await waitForTweet(page);
    if (!tweet) {
      await page.evaluate(() => window.scrollBy(0, 500));
      emptyScrolls++;
      if (emptyScrolls > 9) { console.log("No more likes."); break; }
      continue;
    }

    const { postText, tweetId } = await page.evaluate((el, handle) => {
      const statusLinks = Array.from(el.querySelectorAll('a[href*="/status/"]'));
      const ownLink = statusLinks.find(l => l.getAttribute("href")?.split("/")?.[1]?.toLowerCase() === handle);
      const id = ownLink?.getAttribute("href")?.split("/status/")?.[1] ?? null;
      return {
        postText: el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() ?? "(no text)",
        tweetId: id,
      };
    }, tweet, ownHandle);

    // For replies tab: find the link of the tweet being replied to (the parent tweet above)
    const repliedToUrl = tab === "replies" ? await page.evaluate((el, handle) => {
      // Walk up to find the thread container, then find a tweet NOT by us
      let node = el.parentElement;
      for (let i = 0; i < 10; i++) {
        if (!node) break;
        // Look for sibling tweets in the same thread group
        const allTweets = node.querySelectorAll('article[data-testid="tweet"]');
        for (const t of allTweets) {
          const statusLink = t.querySelector('a[href*="/status/"]');
          if (!statusLink) continue;
          const tweetHandle = statusLink.getAttribute("href")?.split("/")?.[1]?.toLowerCase();
          if (tweetHandle && tweetHandle !== handle) {
            return "https://x.com" + statusLink.getAttribute("href");
          }
        }
        node = node.parentElement;
      }
      return null;
    }, tweet, ownHandle) : null;

    // The like button on a liked post has aria-label containing "Unlike"
    const unlikeBtn = await tweet.$('[data-testid="unlike"]');
    if (!unlikeBtn) {
      await page.evaluate(() => window.scrollBy(0, 300));
      await sleep(800);
      emptyScrolls++;
      continue;
    }

    emptyScrolls = 0;
    await unlikeBtn.click();

    try {
      await page.waitForFunction(
        txt => !Array.from(document.querySelectorAll('[data-testid="tweetText"]')).some(el => el.innerText?.trim() === txt),
        { timeout: 5000 }, postText
      );
    } catch {}

    count++;
    log.push({ index: count, text: postText, unlikedAt: new Date().toISOString() });
    console.log(`💔 [${count}] Unliked: "${postText.substring(0, 80)}"`);
    saveLog(logFile, log);
  }

  console.log(`✅ Unliked ${count} post(s).`);
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  // Ask what to do
  console.log(`
What would you like to do? (enter numbers separated by commas)
  1) Delete posts
  2) Delete replies
  3) Undo retweets
  4) Unlike posts
  5) All of the above
`);
  const answer = await ask("Your choice (e.g. 1,3,4): ");
  const raw = new Set(answer.split(",").map(s => s.trim()));
  const choices = raw.has("5") ? new Set(["1", "2", "3", "4"]) : raw;

  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: false,
    defaultViewport: null,
    userDataDir: AUTOMATION_PROFILE,
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--start-maximized", "--no-first-run", "--no-default-browser-check", "--disable-blink-features=AutomationControlled"],
  });

  const [page] = await browser.pages();
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });

  // Prevent accidental navigation away from X profile pages
  await page.setRequestInterception(true);
  const ALLOWED_HOSTS = ["x.com", "abs.twimg.com", "pbs.twimg.com", "api.x.com", "t.co"];
  page.on("request", req => {
    const url = req.url();
    const type = req.resourceType();
    if (type === "document") {
      try {
        const host = new URL(url).hostname;
        if (!ALLOWED_HOSTS.some(h => host === h || host.endsWith("." + h))) {
          console.log("Blocked navigation to:", url);
          req.abort();
          return;
        }
      } catch {}
    }
    req.continue();
  });

  // Detect 429 rate limit from X API and pause
  const state = { rateLimited: false };
  page.on("response", async res => {
    if (res.url().includes("DeleteTweet") || res.url().includes("CreateRetweet") || res.url().includes("FavoriteTweet")) {
      if (res.status() === 429) {
        state.rateLimited = true;
      }
    }
  });

  console.log("\nOpening X...");
  await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 60000 });

  const isLoggedIn = await page.evaluate(() => !document.querySelector('a[href="/login"]'));
  if (!isLoggedIn) {
    await ask("Not logged in. Sign in to X in Chrome, then press Enter... ");
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 60000 });
  }

  // Auto-detect username
  let profileUrl;
  if (X_USERNAME) {
    profileUrl = `https://x.com/${X_USERNAME.replace("@", "")}`;
  } else {
    await page.waitForSelector('[data-testid="AppTabBar_Profile_Link"]', { timeout: 10000 });
    const username = await page.evaluate(() =>
      document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute("href")?.replace("/", "") ?? null
    );
    if (!username) throw new Error("Could not detect username. Pass it as argument: node script.js @handle");
    console.log(`Detected profile: @${username}`);
    profileUrl = `https://x.com/${username}`;
  }

  if (choices.has("1")) await deletePosts(page, profileUrl, "posts",   path.join(OUT_DIR, "deleted-posts.json"), state);
  if (choices.has("2")) await deletePosts(page, profileUrl, "replies", path.join(OUT_DIR, "deleted-replies.json"), state);
  if (choices.has("3")) await undoRetweets(page, profileUrl,           path.join(OUT_DIR, "undone-retweets.json"), state);
  if (choices.has("4")) await unlikePosts(page, profileUrl,            path.join(OUT_DIR, "unliked-posts.json"), state);

  console.log("\n✅ All done.");
  await browser.close();
})().catch(err => {
  console.error("❌", err.message ?? err);
  process.exitCode = 1;
});