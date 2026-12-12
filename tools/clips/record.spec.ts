import { test, expect, Page, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { newPlayer, joinAsPlayer, addPlayersViaApi, asUser, deckCard, pageReady } from '../../tests/e2e/specs/helpers';

/**
 * B-175: one short clip per tool for the website (tools/clips/README.md). Each clip starts a board the way the tool
 * pages do (index.php?tool=poker&team=…&preset=…), Lena joins in the recorded browser (light mode, 1280x720), the
 * others play through the API (no browser, no video). The waiting before the flow (loading, name dialog) is cut off
 * with ffmpeg; the clip runs from mark('start') to mark('end'), the still is taken at mark('still').
 * Content in German and made up (Andreas, 2026-12-11); the app itself stays English.
 */

const OUT = path.join(__dirname, 'out');
const FFMPEG = process.env.FFMPEG ?? '/usr/bin/ffmpeg';
const SIZE = { width: 1280, height: 720 };
const MAX_BYTES = 2 * 1024 * 1024;
const TEAM = 'Team Orion';

type Stage = {
  page: Page;
  t: string;
  others: string[];                 // UIDs of the other players (API), in the order of the names
  ids: Record<string, number>;      // the item ids by key (from before())
  mark: (name: 'start' | 'still' | 'end') => void;
  pause: (ms: number) => Promise<void>;
  play: (uid: string, card: string) => Promise<void>;
  post: (script: string, uid: string, params?: Record<string, string | number>) => Promise<any>;
};

type Clip = {
  slug: string;
  query: Record<string, string>;
  others: string[];
  before?: (request: APIRequestContext, t: string, uid: () => Promise<string>) => Promise<Record<string, number> | void>;
  run: (s: Stage) => Promise<void>;
};

/* an item through the API (heading, optional key and description) */
async function addItem(request: APIRequestContext, t: string, uid: string, heading: string, ext_id = '', description = '') {
  const form: Record<string, string> = { heading };
  if (ext_id !== '') form.ext_id = ext_id;
  if (description !== '') form.description = description;
  const res = await request.post(`/api/topic_item_add.php?t=${encodeURIComponent(t)}`, asUser(uid, { form }));
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).item_id as number;
}

/* the cards of the others, one after the other, then Lena's own: the cards are revealed with the last one */
async function voteRound(s: Stage, cards: string[], own: string) {
  for (const [i, card] of cards.entries()) {
    await s.play(s.others[i], card);
    await s.pause(1300);
  }
  await s.page.mouse.move(450, 560, { steps: 10 });
  await s.pause(400);
  await deckCard(s.page, own).hover();
  await s.pause(500);
  await deckCard(s.page, own).click();
  await expect(s.page.locator('#round_status')).toHaveText('revealed');
  await s.pause(300);
  await s.page.mouse.move(450, 470, { steps: 12 }); // off the deck: its tooltip goes
  await s.pause(1500);
  s.mark('still');
  await s.pause(4000);
}

const CLIPS: Clip[] = [
  {
    slug: 'planning-poker',
    query: { preset: 'Fibonacci', text: 'Sprint 24: Wir schätzen die Stories für das neue Kundenportal.' },
    others: ['Jonas', 'Mira', 'Tim'],
    before: async (request, t, uid) => {
      const u = await uid();
      await addItem(request, t, u, 'Login per E-Mail-Link', 'ORI-12', 'Kunden melden sich ohne Passwort an: Sie bekommen einen Link per E-Mail.');
      await addItem(request, t, u, 'Rechnungen als PDF', 'ORI-13');
    },
    run: async (s) => {
      s.mark('start');
      await s.pause(1500);
      await voteRound(s, ['five001', 'eight01', 'five001'], 'five001');
      s.mark('end');
    },
  },
  {
    slug: 'magic-estimation',
    query: { preset: 'Fibonacci', game: 'magic', text: 'Backlog-Refinement: Wir sortieren die Stories für das Kundenportal.' },
    others: ['Jonas', 'Mira', 'Tim'],
    before: async (request, t, uid) => {
      const u = await uid();
      const ids: Record<string, number> = {};
      for (const [key, heading] of [['ORI-21', 'Login per E-Mail-Link'], ['ORI-22', 'Rechnungen als PDF'],
        ['ORI-23', 'Suche im Kundenkonto'], ['ORI-24', 'Newsletter abbestellen'], ['ORI-25', 'Adresse ändern'],
        ['ORI-26', 'Zwei-Faktor-Anmeldung']]) ids[key] = await addItem(request, t, u, heading, key);
      return ids;
    },
    run: async (s) => {
      const ids = s.ids;
      s.mark('start');
      await s.pause(1200);
      await magicDrag(s.page, 'ORI-21', 'three01');
      await s.pause(900);
      await magicMove(s, s.others[0], ids['ORI-22'], 'eight01');
      await s.pause(1100);
      await magicMove(s, s.others[1], ids['ORI-24'], 'one0001');
      await s.pause(900);
      await magicDrag(s.page, 'ORI-26', 'eight01'); // values up to 8: the columns in view without scrolling
      await s.pause(900);
      await magicMove(s, s.others[2], ids['ORI-23'], 'five001');
      await s.pause(1000);
      await magicMove(s, s.others[0], ids['ORI-25'], 'two0001');
      await s.pause(1000);
      await magicDrag(s.page, 'ORI-22', 'five001');
      await s.pause(1400);
      s.mark('still');
      // the round ends: "New round" - finish the estimated items
      await s.page.locator('#magic_new_round_btn').hover();
      await s.pause(500);
      await s.page.locator('#magic_new_round_btn').click();
      const finish = s.page.locator('#magic_new_round [data-close="1"]');
      await expect(finish).toBeVisible();
      await s.pause(1600);
      await finish.hover();
      await s.pause(400);
      await finish.click();
      await expect(s.page.locator('#magic .mg-item')).toHaveCount(0);
      await s.pause(2200);
      s.mark('end');
    },
  },
  {
    slug: 'tier-schaetzung',
    query: { preset: 'Animals', text: 'Wie groß ist das? Vom Ameisen-Kleinkram bis zum Wal.' },
    others: ['Jonas', 'Mira', 'Tim'],
    before: async (request, t, uid) => {
      const u = await uid();
      await addItem(request, t, u, 'Umzug der Website auf den neuen Server', 'ORI-31');
      await addItem(request, t, u, 'Tippfehler im Impressum', 'ORI-32');
    },
    run: async (s) => {
      s.mark('start');
      await s.pause(1500);
      await voteRound(s, ['horse01', 'eleph01', 'horse01'], 'horse01');
      s.mark('end');
    },
  },
  {
    slug: 'team-assessment',
    query: { preset: 'Assessment', anonymous: '1' },
    others: ['Jonas', 'Mira', 'Tim'],
    run: async (s) => {
      s.mark('start');
      await s.pause(2000);
      await voteRound(s, ['satis01', 'enthu01', 'annoy01'], 'satis01');
      s.mark('end');
    },
  },
  {
    slug: 'squad-health-check',
    query: { preset: 'HealthCheck' },
    others: ['Jonas', 'Mira', 'Tim'],
    run: async (s) => {
      s.mark('start');
      await s.pause(2000);
      await voteRound(s, ['green01', 'yellow1', 'green01'], 'green01');
      s.mark('end');
    },
  },
  {
    // B-176: the Team Skills Check (www.komplexitaeter.de/methode/team-skills-check/); the items before the first card,
    // so the round counts for the item. Two on their own and one who can teach: "Enough of us", "Well set up", reserve
    slug: 'team-skills-check',
    query: { preset: 'TShape' },
    others: ['Jonas', 'Mira', 'Tim'],
    before: async (request, t, uid) => {
      const u = await uid();
      await addItem(request, t, u, 'Kubernetes-Betrieb', 'SK-1');
      await addItem(request, t, u, 'Automatisierte Tests', 'SK-2');
    },
    run: async (s) => {
      s.mark('start');
      await s.pause(2000);
      for (const [i, card] of ['tshape4', 'tshape2', 'tshape1'].entries()) {
        await s.play(s.others[i], card);
        await s.pause(1300);
      }
      await s.page.mouse.move(450, 560, { steps: 10 });
      await s.pause(400);
      await deckCard(s.page, 'tshape3').hover();
      await s.pause(500);
      await deckCard(s.page, 'tshape3').click();
      await expect(s.page.locator('#round_status')).toHaveText('revealed');
      await s.page.mouse.move(450, 470, { steps: 12 });
      await s.pause(1500);
      // at 720 px the verdict is below the T: scroll the result column down to it
      await s.page.locator('#tshape .ts-verdict').evaluate(el => el.scrollIntoView({ block: 'end', behavior: 'smooth' }));
      await s.pause(1200);
      s.mark('still');
      await s.pause(4000);
      s.mark('end');
    },
  },
  {
    slug: 'delegation-poker',
    query: { preset: 'Delegation Poker', text: 'Wer entscheidet was? Eine Karte pro Frage, dann reden wir über die Unterschiede.' },
    others: ['Jonas', 'Mira', 'Tim'],
    before: async (request, t, uid) => {
      const u = await uid();
      await addItem(request, t, u, 'Wer wählt neue Teammitglieder aus?', 'DP-1');
      await addItem(request, t, u, 'Wer legt die Urlaubsplanung fest?', 'DP-2');
    },
    run: async (s) => {
      s.mark('start');
      await s.pause(1500);
      await voteRound(s, ['dlg4', 'dlg5', 'dlg3'], 'dlg4');
      s.mark('end');
    },
  },
  {
    slug: 'gruppen-entscheidung',
    query: { preset: 'Judge', text: 'Vorschlag: Wir entscheiden im Konsent. Passt der Vorschlag für alle?' },
    others: ['Jonas', 'Mira', 'Tim'],
    before: async (request, t, uid) => {
      const u = await uid();
      await addItem(request, t, u, 'Feste Fokuszeit von 9 bis 11 Uhr, ohne Meetings', 'KS-1');
    },
    run: async (s) => {
      s.mark('start');
      await s.pause(1500);
      await voteRound(s, ['jdg1', 'jdg2', 'jdg1'], 'jdg1'); // full support, minor concerns: consent
      s.mark('end');
    },
  },
];

/* a move of another player: grab, a moment in the hand, drop */
async function magicMove(s: Stage, uid: string, item: number, bucket: string) {
  await s.post('magic_grab.php', uid, { item });
  await s.pause(500);
  await s.post('magic_drop.php', uid, { item, bucket });
}

/* Lena drags an item with the mouse, slowly enough to follow */
async function magicDrag(page: Page, key: string, bucket: string) {
  const item = page.locator('#magic .mg-item').filter({ has: page.locator('.mg-key', { hasText: new RegExp(`^${key}$`) }) });
  const target = page.locator(`#magic [data-mg-bucket="${bucket}"]`);
  await expect(item).toBeVisible();
  await expect(async () => { // both ends in view (the scale may be wider than the table)
    await target.scrollIntoViewIfNeeded({ timeout: 2000 });
    await item.scrollIntoViewIfNeeded({ timeout: 2000 });
  }).toPass({ timeout: 10_000 });
  let from: { x: number; y: number } | null = null;
  let to: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => {
    from = await item.boundingBox();
    to = await target.boundingBox();
    return from !== null && to !== null;
  }).toBe(true);
  await page.mouse.move(from!.x + 20, from!.y + 10, { steps: 12 });
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.mouse.move(from!.x + 40, from!.y + 30, { steps: 4 });
  await page.mouse.move(to!.x + to!.width / 2, to!.y + Math.min(to!.height / 2, 60), { steps: 30 });
  await expect(target).toHaveClass(/target/);
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(target.locator('.mg-item')).toContainText([key]);
}

for (const clip of CLIPS) {
  test(clip.slug, async ({ browser, request }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const raw = path.join(OUT, '.raw', clip.slug);
    fs.rmSync(raw, { recursive: true, force: true });
    const page = await newPlayer(browser, {
      viewport: SIZE, deviceScaleFactor: 1, colorScheme: 'light', locale: 'de-DE',
      recordVideo: { dir: raw, size: SIZE },
    });
    const t0 = Date.now();
    const marks: Record<string, number> = {};
    await page.addInitScript(() => { try { localStorage.setItem('COLOR_MODE', 'light'); } catch (e) { /* none */ } });

    // the board as the tool pages start it
    const query = new URLSearchParams({ tool: 'poker', team: TEAM, ...clip.query });
    await page.goto('/?' + query.toString());
    await page.waitForURL(/\?t=/);
    const url = page.url();
    const t = new URL(url).searchParams.get('t') as string;
    const newUid = async () => (await (await request.post('/api/uid.php')).json()).id as string;
    const ids = (clip.before ? await clip.before(request, t, newUid) : null) || {};
    const others = await addPlayersViaApi(page, url, clip.others);
    await joinAsPlayer(page, url, 'Lena');
    await pageReady(page);
    // light mode: the user's saved mode comes from the server and wins over the local one, so switch on the board
    await page.waitForTimeout(800);
    if (!(await page.locator('body').evaluate(el => el.classList.contains('light-theme')))) await page.locator('#cmode_btn').click();
    await expect(page.locator('body')).toHaveClass(/light-theme/);
    await page.mouse.move(450, 470); // an empty spot of the table (no card popover)
    await page.waitForTimeout(2500); // the board settles (colour transition, fonts, cards fly in)

    const stage: Stage = {
      page, t, others, ids,
      mark: (name) => { marks[name] = (Date.now() - t0) / 1000; },
      pause: (ms) => page.waitForTimeout(ms),
      play: async (uid, card) => {
        const res = await page.request.post(`/api/setc.php?t=${encodeURIComponent(t)}&cardkey=${card}`, asUser(uid));
        expect(res.ok(), await res.text()).toBeTruthy();
      },
      post: async (script, uid, params = {}) => {
        const q = new URLSearchParams({ t, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
        const res = await page.request.post(`/api/${script}?${q}`, asUser(uid));
        expect(res.status(), `${script}: ${await res.text()}`).toBe(200);
        const text = await res.text();
        return text === '' ? null : JSON.parse(text);
      },
    };
    await clip.run(stage);
    const video = page.video()!;
    const closed = (Date.now() - t0) / 1000;
    await page.context().close();
    const source = await video.path();
    // the video starts with the page, a moment before t0: shift the marks by what the video is longer than measured
    const duration = probeDuration(source);
    const offset = Number.isFinite(duration) ? Math.max(0, duration - closed) : 0;
    console.log(`${clip.slug}: video ${duration.toFixed(2)} s, measured ${closed.toFixed(2)} s, offset ${offset.toFixed(2)} s`);
    for (const name of Object.keys(marks)) marks[name] += offset;
    encode(clip.slug, source, marks);
  });
}

/* the length of a video in seconds (ffprobe next to ffmpeg) */
function probeDuration(file: string): number {
  const ffprobe = FFMPEG.replace(/ffmpeg$/, 'ffprobe');
  return parseFloat(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }).trim());
}

/* trim to the flow, MP4 (H.264) + WebM (VP9) under 2 MB each, a JPG still */
function encode(slug: string, source: string, marks: Record<string, number>) {
  const start = marks.start, end = marks.end, still = marks.still ?? (start + end) / 2;
  expect(start, 'mark start').toBeDefined();
  expect(end, 'mark end').toBeGreaterThan(start);
  const cut = ['-ss', start.toFixed(2), '-to', end.toFixed(2), '-i', source, '-an'];
  const run = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
  const mp4 = path.join(OUT, slug + '.mp4');
  const webm = path.join(OUT, slug + '.webm');
  for (const crf of [20, 24, 28, 32]) {
    run([...cut, '-vf', 'fps=25,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
      '-profile:v', 'high', '-movflags', '+faststart', mp4]);
    if (fs.statSync(mp4).size < MAX_BYTES) break;
  }
  for (const crf of [30, 36, 42, 48]) {
    run([...cut, '-vf', 'fps=25', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', String(crf), '-row-mt', '1',
      '-deadline', 'good', '-cpu-used', '2', webm]);
    if (fs.statSync(webm).size < MAX_BYTES) break;
  }
  run(['-ss', still.toFixed(2), '-i', source, '-frames:v', '1', '-q:v', '3', path.join(OUT, slug + '.jpg')]);
  for (const file of [mp4, webm]) expect(fs.statSync(file).size, file).toBeLessThan(MAX_BYTES);
  fs.writeFileSync(path.join(OUT, slug + '.json'), JSON.stringify({ duration: +(end - start).toFixed(1), still: +(still - start).toFixed(1),
    mp4: fs.statSync(mp4).size, webm: fs.statSync(webm).size }) + '\n');
}
