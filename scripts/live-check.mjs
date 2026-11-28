// Dev tool: checks a deployed Sharerare from one machine.
// Opens the site in two isolated Chrome windows, waits for a direct link and
// sends a text note across. Usage: node scripts/live-check.mjs https://<your-site>
//
// Chrome runs with plain host ICE candidates (see the note in test/e2e.test.js).
import puppeteer from 'puppeteer-core';

const base = process.argv[2];
if (!base) { console.error('Usage: node scripts/live-check.mjs https://<your-site>'); process.exit(2); }
// RESOLVE=host=ip pins a hostname, for the minutes while a new DNS record is still spreading.
const pin = process.env.RESOLVE ? [`--host-resolver-rules=MAP ${process.env.RESOLVE.replace('=', ' ')}`] : [];
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--no-first-run', ...pin],
});
const device = async (name) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.evaluateOnNewDocument((n) => localStorage.setItem('sr-name', n), name);
  await page.goto(base);
  return { page, errors };
};
const linkedTo = (d, name) => d.page.waitForFunction(
  (n) => [...window.sharerare.mesh.peers.values()].some((p) => p.state === 'connected' && p.hello?.name === n),
  { timeout: 20_000 }, name);

let failed = false;
try {
  const a = await device('Live check A');
  const b = await device('Live check B');
  await Promise.all([linkedTo(a, 'Live check B'), linkedTo(b, 'Live check A')]);
  console.log('ok  two windows linked directly');

  const route = await a.page.evaluate(async () => {
    const peer = [...window.sharerare.mesh.peers.values()].find((p) => p.state === 'connected');
    const stats = await peer.pc.getStats();
    let pair; stats.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
    return { servers: peer.pc.getConfiguration().iceServers.length, local: stats.get(pair.localCandidateId).candidateType, remote: stats.get(pair.remoteCandidateId).candidateType };
  });
  console.log(`ok  route: ${route.local} -> ${route.remote}, ICE servers configured: ${route.servers}`);
  if (route.servers !== 0 || route.local === 'relay' || route.remote === 'relay') throw new Error('route is not direct');

  const note = `live check ${Date.now()}`;
  await a.page.type('#note-input', note);
  await a.page.keyboard.press('Enter');
  await b.page.waitForFunction((t) => document.querySelector('#nearby')?.textContent.includes(t), { timeout: 10_000 }, note);
  console.log('ok  a note shared in one window appeared in the other');

  const errors = [...a.errors, ...b.errors];
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
  console.log('ok  no page or console errors');
} catch (e) {
  failed = true;
  console.error('FAIL', e.message);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
