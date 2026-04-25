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

// ── Find a tweet to act on ────────────────────────────────────────────────────
async function findOwnTweet(page, ownHandle) {
  const tweets = await page.$$('[data-testid="tweet"]');
  for (const t of tweets) {
    const match = await page.evaluate((el, handle) => {
      // Own post: status link starts with /handle/
      const statusLink = el.querySelector('a[href*="/status/"]');
      const author = statusLink?.getAttribute("href")?.split("/")?.[1]?.toLowerCase();
      if (author === handle) return true;
      // Repost: "You reposted" social context
      const ctx = el.querySelector('[data-testid="socialContext"]');
      if (ctx?.innerText?.toLowerCase().includes("reposted")) return true;
      return false;
    }, t, ownHandle);
    if (match) return t;
  }
  return null;
}

// ── Delete posts / replies / media / highlights ───────────────────────────────
async function deletePosts(page, profileUrl, tab, logFile, state, ownHandle, repostLogFile = null) {
  const tabUrls = {
    posts:      profileUrl,
    replies:    `${profileUrl}/with_replies`,
    media:      `${profileUrl}/media`,
    highlights: `${profileUrl}/highlights`,
  };

  const log = loadLog(logFile);
  const repostLog = repostLogFile ? loadLog(repostLogFile) : null;
  let count = log.length;
  let repostCount = repostLog ? repostLog.length : 0;
  let emptyScrolls = 0;
  let lastDeletedId = null;
  let sameIdStreak  = 0;

  console.log(`\nNavigating to ${tab} tab...`);
  await page.goto(tabUrls[tab], { waitUntil: "domcontentloaded", timeout: 30000 });

  try {
    await page.waitForSelector('[data-testid="tweet"]', { timeout: 10000 });
  } catch {
    console.log(`No ${tab} found — skipping.`);
    return;
  }
  console.log(`Starting ${tab} deletion...\n`);

  // Media tab needs a different approach — click media item, delete from post page, come back
  if (tab === "media") {
    while (count < DELETE_LIMIT) {
      if (state.rateLimited) {
        console.log("⏳ Rate limited (429). Waiting 60s...");
        await sleep(60000);
        await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
        await sleep(3000);
        state.rateLimited = false;
        continue;
      }

      // Find first media item
      const mediaItem = await page.$('[data-testid="cellInnerDiv"] a[href*="/status/"]');
      if (!mediaItem) {
        await page.evaluate(() => window.scrollBy(0, 500));
        emptyScrolls++;
        if (emptyScrolls > 9) { console.log("No more media."); break; }
        await sleep(3000);
        continue;
      }
      emptyScrolls = 0;

      // Click media to open the post page
      const postUrl = await page.evaluate(el => "https://x.com" + el.getAttribute("href"), mediaItem);
      await page.goto(postUrl, { waitUntil: "domcontentloaded", timeout: 30000 });

      try { await page.waitForSelector('[data-testid="tweet"]', { timeout: 8000 }); }
      catch {
        await page.goto(tabUrls["media"], { waitUntil: "domcontentloaded", timeout: 30000 });
        await sleep(2000);
        continue;
      }

      // Find the tweet and get its text
      const tweet = await page.$('[data-testid="tweet"]');
      if (!tweet) {
        await page.goto(tabUrls["media"], { waitUntil: "domcontentloaded", timeout: 30000 });
        await sleep(2000);
        continue;
      }

      const postText = await page.evaluate(el =>
        el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() ?? "(no text)"
      , tweet);

      // Open caret and delete
      let deleted = false;
      for (let retry = 0; retry < 3; retry++) {
        try {
          const freshTweet = await page.$('[data-testid="tweet"]');
          if (!freshTweet) break;
          const caret = await freshTweet.$('[data-testid="caret"]');
          if (!caret) break;
          await caret.click();
          await page.waitForSelector('[role="menuitem"]', { timeout: 3000 });

          const hasDelete = await page.evaluate(() =>
            Array.from(document.querySelectorAll('[role="menuitem"]')).some(i => i.innerText?.trim().toLowerCase() === "delete")
          );
          if (!hasDelete) { await page.keyboard.press("Escape"); break; }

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
          deleted = true;
          break;
        } catch {
          await page.keyboard.press("Escape");
          await sleep(1000);
        }
      }

      if (deleted) {
        count++;
        const entry = { index: count, text: postText, tweetId: postUrl.split("/status/")?.[1], deletedAt: new Date().toISOString() };
        log.push(entry);
        console.log(`🗑️  [${count}] "${postText.substring(0, 80)}"`);
        saveLog(logFile, log);
        await sleep(1000);
      }

      // Go back to media tab
      await page.goto(tabUrls["media"], { waitUntil: "domcontentloaded", timeout: 30000 });
      try { await page.waitForSelector('[data-testid="cellInnerDiv"]', { timeout: 8000 }); }
      catch {}
      await sleep(1000);
    }
    console.log(`✅ media: done.`);
    return;
  }

  while (count < DELETE_LIMIT) {
    // Rate limit check
    if (state.rateLimited) {
      console.log("⏳ Rate limited (429). Waiting 60s...");
      await sleep(60000);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      await sleep(3000);
      state.rateLimited = false;
      continue;
    }

    const tweet = await findOwnTweet(page, ownHandle);

    if (!tweet) {
      await page.evaluate(() => window.scrollBy(0, 500));
      emptyScrolls++;
      if (emptyScrolls > 9) { console.log(`No more ${tab} found.`); break; }
      await sleep(3000);
      continue;
    }
    emptyScrolls = 0;

    // Get post info
    const { postText, tweetId } = await page.evaluate((el, handle) => {
      const links = Array.from(el.querySelectorAll('a[href*="/status/"]'));
      const ownLink = links.find(l => l.getAttribute("href")?.split("/")?.[1]?.toLowerCase() === handle);
      return {
        postText: el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() ?? "(no text)",
        tweetId:  ownLink?.getAttribute("href")?.split("/status/")?.[1] ?? null,
      };
    }, tweet, ownHandle);

    // Replied-to URL for replies tab
    const repliedToUrl = tab === "replies" ? await page.evaluate((el, handle) => {
      let node = el.parentElement;
      for (let i = 0; i < 10; i++) {
        if (!node) break;
        const allTweets = node.querySelectorAll('article[data-testid="tweet"]');
        for (const t of allTweets) {
          const link = t.querySelector('a[href*="/status/"]');
          if (!link) continue;
          const h = link.getAttribute("href")?.split("/")?.[1]?.toLowerCase();
          if (h && h !== handle) return "https://x.com" + link.getAttribute("href");
        }
        node = node.parentElement;
      }
      return null;
    }, tweet, ownHandle) : null;

    // Check if this is a repost — handle via repost icon click instead of caret
    const isRepost = await page.evaluate(el => {
      const ctx = el.querySelector('[data-testid="socialContext"]');
      return ctx?.innerText?.toLowerCase().includes("reposted") ?? false;
    }, tweet);

    if (isRepost) {
      // Click the repost icon directly — opens a small popover with "Undo repost"
      let undone = false;
      for (let retry = 0; retry < 3; retry++) {
        try {
          const freshTweet = await findOwnTweet(page, ownHandle);
          if (!freshTweet) break;
          // Click the green unretweet button (data-testid="unretweet")
          const repostBtn = await freshTweet.$('[data-testid="unretweet"]');
          if (!repostBtn) break;
          await repostBtn.click();
          // Wait for the dropdown menu
          await page.waitForSelector('[role="menuitem"]', { timeout: 3000 });
          // Click "Undo repost" menu item
          await page.evaluate(() => {
            const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
            const btn = items.find(i => i.innerText?.toLowerCase().includes("undo repost"));
            btn?.click();
          });
          await sleep(500);
          undone = true;
          break;
        } catch {
          await page.keyboard.press("Escape");
          await sleep(1000);
        }
      }
      if (!undone) {
        await page.evaluate(() => window.scrollBy(0, 300));
        await sleep(800);
        continue;
      }
    } else {
      // Own post — open caret menu and delete
      let menuOpened = false;
      for (let retry = 0; retry < 3; retry++) {
        try {
          const freshTweet = await findOwnTweet(page, ownHandle);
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

      // Confirm modal
      try {
        await page.waitForSelector('[data-testid="confirmationSheetConfirm"]', { timeout: 3000 });
        await page.click('[data-testid="confirmationSheetConfirm"]');
      } catch {
        await page.evaluate(() =>
          Array.from(document.querySelectorAll('[role="button"]'))
            .find(b => b.innerText?.trim().toLowerCase() === "delete")?.click()
        );
      }
    }

    emptyScrolls = 0;

    // Verify tweet actually disappeared
    let actuallyDeleted = false;
    try {
      await page.waitForFunction(
        txt => !Array.from(document.querySelectorAll('[data-testid="tweetText"]')).some(el => el.innerText?.trim() === txt),
        { timeout: 5000 }, postText
      );
      actuallyDeleted = true;
    } catch {
      console.log(`⚠️  Did not disappear: "${postText.substring(0, 60)}" — retrying...`);
      await sleep(1000);
    }

    if (!actuallyDeleted) continue;

    // Stuck loop detection by tweet ID
    if (tweetId && tweetId === lastDeletedId) {
      sameIdStreak++;
      if (sameIdStreak >= 3) {
        console.log("⚠️  Same tweet ID repeating — reloading...");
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

  console.log(`✅ ${tab}: done. Total deleted this session: ${count - (APPEND_MODE ? loadLog(logFile).length - (count) : 0)}`);
}

// ── Unlike posts ──────────────────────────────────────────────────────────────
async function unlikePosts(page, profileUrl, logFile, state, ownHandle) {
  const log = loadLog(logFile);
  let count = log.length;
  let emptyScrolls = 0;

  console.log("\nNavigating to likes tab...");
  await page.goto(`${profileUrl}/likes`, { waitUntil: "domcontentloaded", timeout: 30000 });

  try { await page.waitForSelector('[data-testid="tweet"]', { timeout: 10000 }); }
  catch { console.log("No likes found — skipping."); return; }
  console.log("Starting unlike...\n");

  while (count < DELETE_LIMIT) {
    if (state.rateLimited) {
      console.log("⏳ Rate limited (429). Waiting 60s...");
      await sleep(60000);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      await sleep(3000);
      state.rateLimited = false;
      continue;
    }

    // Find first tweet that has the unlike button (pink heart = already liked)
    const tweets = await page.$$('[data-testid="tweet"]');
    let tweet = null;
    let unlikeBtn = null;
    for (const t of tweets) {
      const btn = await t.$('[data-testid="unlike"]');
      if (btn) { tweet = t; unlikeBtn = btn; break; }
    }

    if (!tweet || !unlikeBtn) {
      await page.evaluate(() => window.scrollBy(0, 500));
      emptyScrolls++;
      if (emptyScrolls > 9) { console.log("No more likes."); break; }
      await sleep(3000);
      continue;
    }

    emptyScrolls = 0;

    const postText = await page.evaluate(el =>
      el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() ?? "(no text)"
    , tweet);

    await unlikeBtn.click();

    // Wait for THIS tweet's button to flip from "unlike" to "like"
    let unliked = false;
    for (let i = 0; i < 5; i++) {
      await sleep(800);
      const stillUnlike = await tweet.$('[data-testid="unlike"]');
      if (!stillUnlike) { unliked = true; break; }
    }

    if (!unliked) {
      console.log(`⚠️  Unlike did not register for: "${postText.substring(0, 60)}" — retrying...`);
      continue;
    }

    count++;
    log.push({ index: count, text: postText, unlikedAt: new Date().toISOString() });
    console.log(`💔 [${count}] "${postText.substring(0, 80)}"`);
    saveLog(logFile, log);
  }

  console.log(`✅ likes: done.`);
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`
What would you like to do? (enter numbers separated by commas)
  1) Delete posts (includes reposts)
  2) Delete replies
  3) Unlike posts
  4) Delete media
  5) Delete highlights
  6) All of the above
`);
  const answer = await ask("Your choice (e.g. 1,3): ");
  const raw = new Set(answer.split(",").map(s => s.trim()));
  const choices = raw.has("6") ? new Set(["1", "2", "3", "4", "5"]) : raw;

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

  // Block navigation away from X
  await page.setRequestInterception(true);
  const ALLOWED = ["x.com", "abs.twimg.com", "pbs.twimg.com", "api.x.com", "t.co"];
  page.on("request", req => {
    if (req.resourceType() === "document") {
      try {
        const host = new URL(req.url()).hostname;
        if (!ALLOWED.some(h => host === h || host.endsWith("." + h))) {
          req.abort(); return;
        }
      } catch {}
    }
    req.continue();
  });

  // Detect 429 rate limit
  const state = { rateLimited: false };
  page.on("response", res => {
    if (res.status() === 429 &&
        (res.url().includes("DeleteTweet") || res.url().includes("FavoriteTweet") || res.url().includes("UnfavoriteTweet"))) {
      state.rateLimited = true;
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

  const ownHandle = profileUrl.split("/").pop().toLowerCase();

  if (choices.has("1")) await deletePosts(page, profileUrl, "posts",      path.join(OUT_DIR, "deleted-posts.json"),      state, ownHandle, path.join(OUT_DIR, "undone-reposts.json"));
  if (choices.has("2")) await deletePosts(page, profileUrl, "replies",    path.join(OUT_DIR, "deleted-replies.json"),    state, ownHandle);
  if (choices.has("3")) await unlikePosts(page, profileUrl,               path.join(OUT_DIR, "unliked-posts.json"),      state, ownHandle);
  if (choices.has("4")) await deletePosts(page, profileUrl, "media",      path.join(OUT_DIR, "deleted-media.json"),      state, ownHandle);
  if (choices.has("5")) await deletePosts(page, profileUrl, "highlights", path.join(OUT_DIR, "deleted-highlights.json"), state, ownHandle);

  console.log("\n✅ All done.");
  await browser.close();
})().catch(err => {
  console.error("❌", err.message ?? err);
  process.exitCode = 1;
});