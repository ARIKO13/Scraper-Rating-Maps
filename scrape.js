/**
 * scrape.js — JLA Convection: scraper rating & ulasan Google Maps
 * Jalankan: node scrape.js  (cron: 0 0 * * *)
 * Output  : reviews.json -> di-commit & push ke ARIKO13/Scraper-Rating-Maps (main)
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const PLACE_QUERY = process.env.PLACE_QUERY || 'JLA Convection';
const PLACE_URL = process.env.PLACE_URL || ''; // <<== ISI LINK GOOGLE MAPS PERSIS DI SINI, contoh:
//                                               https://www.google.com/maps/place/.../data=...
//                                               atau https://maps.app.goo.gl/xxxxx
const NO_PUSH = process.env.NO_PUSH === '1'; // set NO_PUSH=1 untuk test tanpa push ke GitHub
const OUT = path.join(__dirname, 'reviews.json');
const MAX_REVIEWS = 60;
const MAX_SCROLLS = 25;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

async function dismissConsent(page) {
  for (let i = 0; i < 3; i++) {
    if (!page.url().includes('consent.google')) return;
    const clicked = await page.evaluate(() => {
      const cands = Array.from(document.querySelectorAll('button, div[role="button"], form button'));
      const texts = ['tolak semua', 'reject all', 'tolak', 'setuju', 'accept all', 'i agree'];
      for (const t of texts) {
        const b = cands.find((x) => (x.innerText || '').trim().toLowerCase().includes(t));
        if (b) { b.click(); return t; }
      }
      return null;
    });
    log(`Consent: klik "${clicked}"`);
    await sleep(3000);
  }
}

async function clickText(page, sel, reSource) {
  return page.evaluate((sel, reSource) => {
    const regex = new RegExp(reSource);
    const els = Array.from(document.querySelectorAll(sel));
    const el = els.find((e) => regex.test((e.innerText || '').trim()));
    if (el) { el.click(); return true; }
    return false;
  }, sel, reSource);
}

async function extractReviews(page) {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('div[data-review-id]'));
    const out = [];
    for (const c of cards) {
      const nameEl = c.querySelector('.d4r55');
      const dateEl = c.querySelector('.rsqaWe');
      const textEl = c.querySelector('.wiI7pd, span[jscontroller="MZnM8e"] > span');
      const starEl = c.querySelector('span.kvMYJc') || Array.from(c.querySelectorAll('span[aria-label]')).find((s) => /bintang|star/i.test(s.getAttribute('aria-label') || ''));
      if (!nameEl && !starEl) continue; // bukan kartu ulasan (mis. respons owner tanpa nama)
      let badge = '';
      const headEl = c.querySelector('.RfnDt, .T7JVIe');
      if (headEl) badge = headEl.innerText.trim().replace(/\n/g, ' · ');
      const rating = starEl ? parseInt((starEl.getAttribute('aria-label') || '').replace(/\D+/g, ''), 10) || null : null;
      out.push({
        name: nameEl ? nameEl.innerText.trim() : '',
        badge: badge,
        rating: rating,
        comment: textEl ? textEl.innerText.trim() : '',
        date: dateEl ? dateEl.innerText.trim() : ''
      });
    }
    return out;
  });
}

async function extractHeader(page) {
  return page.evaluate(() => {
    const name = (document.querySelector('h1.DUwDvf') || {}).innerText || '';
    let rating = null, total = null;
    const rEl = document.querySelector('div.F7nice span span[aria-hidden="true"]');
    if (rEl) rating = parseFloat(rEl.innerText.replace(',', '.')) || null;
    const cEl = Array.from(document.querySelectorAll('span[aria-label], button[aria-label]')).find((e) => /ulasan|reviews/i.test(e.getAttribute('aria-label') || ''));
    if (cEl) total = parseInt((cEl.getAttribute('aria-label') || '').replace(/\D+/g, ''), 10) || null;
    const addrEl = document.querySelector('button[jsaction*="qdNrf"] .Io6YTe');
    const address = addrEl ? addrEl.innerText.trim() : '';
    return { name: name.trim(), rating, total, address };
  });
}

async function main() {
  log('Mulai scrape: ' + PLACE_QUERY);
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--lang=id-ID', '--window-size=1400,1000',
      '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 1000 });
  await page.setLocale?.('id-ID');

  const startUrl = PLACE_URL || `https://www.google.com/maps/search/${encodeURIComponent(PLACE_QUERY)}?hl=id&gl=id`;

  // --- 2 percobaan penuh bila Google tidak merender ulasan ---
  for (let round = 1; round <= 2; round++) {
    log(`Putaran ${round}: buka ${startUrl}`);
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    await dismissConsent(page);

    // Kalau dapat daftar hasil, tunggu & klik tempat pertama
    if (!/\/maps\/place\//.test(page.url())) {
      try {
        await page.waitForSelector('a[href*="/maps/place/"]', { timeout: 20000 });
        log('Dapat daftar hasil, klik tempat pertama');
        await page.click('a[href*="/maps/place/"]');
      } catch (e) { log('Tidak ada link hasil pencarian (Google mungkin auto-arahkan)'); }
      for (let i = 0; i < 15 && !/\/maps\/place\//.test(page.url()); i++) await sleep(1000);
    }
    log('URL tempat: ' + page.url());
    if (!/\/maps\/place\//.test(page.url())) continue;

    // Tunggu panel tempat render
    await page.waitForSelector('h1.DUwDvf', { timeout: 20000 }).catch(() => log('h1 tempat belum muncul'));

    // Buka tab Ulasan dengan retry (3 cara)
    const hasCards = () => page.evaluate(() => !!document.querySelector('div[data-review-id]'));
    for (let attempt = 1; attempt <= 3 && !(await hasCards()); attempt++) {
      let ok = await clickText(page, 'button[role="tab"], button', 'Ulasan|Reviews');
      await sleep(3000);
      if (!(await hasCards())) {
        ok = await clickText(page, 'span, a, button', 'ulasan$|reviews$') || ok;
        await sleep(3000);
      }
      if (!(await hasCards())) await sleep(4000);
      log(`Tab Ulasan percobaan ${attempt} (klik=${ok}, kartu=${await hasCards()})`);
    }

    // Scroll panel ulasan sampai habis / batas
    const scrollFeed = () => page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('div[data-review-id]'));
      const last = cards[cards.length - 1] || document.querySelector('div[data-review-id]');
      if (last) {
        let el = last;
        for (let i = 0; i < 14 && el; i++) {
          el = el.parentElement;
          if (el && el.scrollHeight > el.clientHeight + 10) { el.scrollTop = el.scrollHeight; el.scrollBy?.(0, 600); }
        }
      }
      const sels = ['div.m6QErb.DxyBCb', 'div[role="main"] div[role="region"]'];
      for (const s of sels) {
        document.querySelectorAll(s).forEach((e) => { if (e.scrollHeight > e.clientHeight + 10) e.scrollTop = e.scrollHeight; });
      }
    });
    const expandAll = () => page.evaluate(() => {
      document.querySelectorAll('button, span').forEach((b) => {
        const t = (b.innerText || '').trim();
        if (/^(Selengkapnya|More|Lihat ulasan lainnya)$/.test(t) && b.clientHeight > 0) { try { b.click(); } catch (e) {} }
      });
      document.querySelectorAll('button[jsaction*="expand"], span[jsaction*="expand"]').forEach((b) => { try { b.click(); } catch (e) {} });
    });
    for (let i = 0; i < MAX_SCROLLS; i++) {
      const n = (await extractReviews(page)).length;
      await scrollFeed();
      await sleep(1500);
      const n2 = (await extractReviews(page)).length;
      if (n2 >= MAX_REVIEWS) break;
      if (n2 === n && i > 2) {
        const more = await clickText(page, 'button, span', 'Ulasan lainnya|More reviews');
        if (!more) break;
        await sleep(2500);
      }
    }
    await expandAll();
    await sleep(1500);

    var header = await extractHeader(page);
    var reviewsRaw = await extractReviews(page);
    if (reviewsRaw.length > 0) break;
    log('Tidak ada ulasan terekstrak, coba putaran berikutnya...');
  }

  let reviews = reviewsRaw;

  // Dedup by name+date+comment
  const seen = new Set();
  reviews = reviews.filter((r) => {
    const k = `${r.name}|${r.date}|${r.comment.slice(0, 40)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_REVIEWS);

  reviews = reviews.map((r, i) => ({ ...r, order: i + 1 }));

  const total = header.total || reviews.length;
  const average = header.rating != null
    ? header.rating
    : (reviews.length ? reviews.reduce((s, r) => s + (r.rating || 0), 0) / reviews.filter((r) => r.rating).length : 0);
  const rated = reviews.filter((r) => r.rating);
  const pct = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  rated.forEach((r) => { pct[r.rating] = (pct[r.rating] || 0) + 1; });
  Object.keys(pct).forEach((k) => { pct[k] = rated.length ? Math.round((pct[k] / rated.length) * 100) : 0; });

  const data = {
    average: average,
    total: total,
    pct: pct,
    updated_at: new Date().toISOString(),
    place_name: header.name,
    place_address: header.address,
    reviews: reviews
  };
  if (!reviews.length) {
    await browser.close();
    log('PERINGATAN: 0 ulasan. reviews.json TIDAK diubah/push agar data lama di repo tetap aman.');
    return;
  }

  fs.writeFileSync(OUT, JSON.stringify(data, null, 2) + '\n');
  log(`Selesai: average=${average} total=${total} ulasan=${reviews.length} -> ${OUT}`);
  await browser.close();

  // --- Git sync ke GitHub ---
  if (NO_PUSH) { log('NO_PUSH aktif, skip git'); return; }
  try {
    const status = execSync('git status --porcelain reviews.json', { cwd: __dirname }).toString().trim();
    if (!status) { log('reviews.json tidak berubah, skip push'); return; }
    execSync('git add reviews.json && git commit -m "Auto-update reviews.json [cron]" && git push origin main', { cwd: __dirname, stdio: 'inherit' });
    log('Push ke GitHub: OK');
  } catch (e) {
    log('Git sync gagal: ' + e.message);
    process.exitCode = 1;
  }
}

main().catch((e) => { log('ERROR: ' + e.message); process.exit(1); });
