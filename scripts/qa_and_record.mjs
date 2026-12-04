import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const DIST_DIR = resolve(ROOT, 'dist');
const DEMO_DIR = resolve(ROOT, 'demo');
const RAW_VIDEO_DIR = resolve(DEMO_DIR, 'raw_video');
const SCREENSHOT_PATH = resolve(DEMO_DIR, 'screenshot.png');
const CODELAB_CHECK_PATH = resolve(RAW_VIDEO_DIR, 'codelab_check.png');
const OUTPUT_MP4 = resolve(DEMO_DIR, 'qnx-ppstrace-demo.mp4');
const BASE_PREFIX = '/qnx-ppstrace-rtos';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8'
};

function startStaticServer(rootDir) {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      let cleanUrl = (req.url || '/').split('?')[0];
      if (cleanUrl.startsWith(BASE_PREFIX)) {
        cleanUrl = cleanUrl.slice(BASE_PREFIX.length) || '/';
      }
      let filePath = join(rootDir, cleanUrl === '/' ? 'index.html' : cleanUrl);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(rootDir, 'index.html');
      }
      const ext = extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(readFileSync(filePath));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}${BASE_PREFIX}` });
    });
  });
}

async function assertNoOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  }));
  if (metrics.scrollWidth > metrics.innerWidth) {
    throw new Error(
      `Horizontal overflow on ${label}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`
    );
  }
  return metrics;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  if (!existsSync(DIST_DIR)) {
    throw new Error('dist/ not found. Run npm.cmd run build first.');
  }
  mkdirSync(DEMO_DIR, { recursive: true });
  rmSync(RAW_VIDEO_DIR, { recursive: true, force: true });
  mkdirSync(RAW_VIDEO_DIR, { recursive: true });

  const { server, url } = await startStaticServer(DIST_DIR);
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu-sandbox']
  });

  const consoleErrors = [];
  const pageErrors = [];
  const httpErrors = [];

  const wireListeners = (page, tag) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`${tag}: ${msg.text()}`);
    });
    page.on('pageerror', (err) => pageErrors.push(`${tag}: ${err.message}`));
    page.on('response', (res) => {
      if (res.status() >= 400) httpErrors.push(`${tag}: ${res.status()} ${res.url()}`);
    });
  };

  try {
    // 1. Desktop 1280x720 QA + Screenshots
    console.log('[QA] Checking Desktop 1280x720 on / and /#codelab...');
    const deskCtx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1
    });
    const deskPage = await deskCtx.newPage();
    wireListeners(deskPage, 'desktop');

    await deskPage.goto(`${url}/`, { waitUntil: 'networkidle' });
    await deskPage.evaluate(() => document.fonts.ready);
    await sleep(300);
    await assertNoOverflow(deskPage, 'desktop /');
    await deskPage.screenshot({ path: SCREENSHOT_PATH, fullPage: false });
    console.log(`[QA] Captured ${SCREENSHOT_PATH} (1280x720)`);

    await deskPage.goto(`${url}/#codelab`, { waitUntil: 'networkidle' });
    await deskPage.evaluate(() => document.fonts.ready);
    await sleep(250);
    await assertNoOverflow(deskPage, 'desktop /#codelab');
    await deskPage.screenshot({ path: CODELAB_CHECK_PATH, fullPage: false });
    console.log(`[QA] Captured ${CODELAB_CHECK_PATH} for visual check`);
    await deskCtx.close();

    // 2. Mobile 390x844 QA
    console.log('[QA] Checking Mobile 390x844 on / and /#codelab...');
    const mobCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1
    });
    const mobPage = await mobCtx.newPage();
    wireListeners(mobPage, 'mobile');

    for (const suffix of ['/', '/#codelab']) {
      await mobPage.goto(`${url}${suffix}`, { waitUntil: 'networkidle' });
      await mobPage.evaluate(() => document.fonts.ready);
      await sleep(250);
      await assertNoOverflow(mobPage, `mobile ${suffix}`);
    }
    await mobCtx.close();

    if (consoleErrors.length > 0 || pageErrors.length > 0 || httpErrors.length > 0) {
      throw new Error(
        `Browser QA failed!\nConsole: ${consoleErrors.join('; ')}\nPage: ${pageErrors.join('; ')}\nHTTP: ${httpErrors.join('; ')}`
      );
    }
    console.log('[QA] Desktop & Mobile PASSED (0 console errors, 0 page errors, 0 HTTP errors, 0 overflow).');

    // 3. Record ~24s HD 1280x720 Demo Walkthrough
    console.log('[REC] Recording ~24s 1280x720 walkthrough...');
    const recCtx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      recordVideo: { dir: RAW_VIDEO_DIR, size: { width: 1280, height: 720 } }
    });
    const page = await recCtx.newPage();
    wireListeners(page, 'rec');

    // Scene 1 (0 - 3.8s): IVI Cockpit HVAC Cyclic Feedback Storm
    await page.goto(`${url}/`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await sleep(2300);
    await page.getByRole('button', { name: 'Next wire frame' }).click();
    await sleep(1200);

    // Scene 2 (3.8 - 7.4s): Apply Source-PID Echo Guard Counterfactual Fix (-82.4% delta rate)
    await page.getByTestId('toggle-fix-btn').click();
    await sleep(2900);

    // Scene 3 (7.4 - 12.4s): ADAS ENOBUFS Stall -> Inspect gap -> Apply SCHED_FIFO + 64-Slot Ring
    await page.getByRole('tab', { name: /ADAS ENOBUFS Stall/i }).click();
    await sleep(1900);
    await page.getByRole('button', { name: /Inspect gap frame/i }).click();
    await sleep(1100);
    await page.getByTestId('toggle-fix-btn').click();
    await sleep(1700);

    // Scene 4 (12.4 - 17.0s): Medical Schema Drift -> Jump to fault -> Snapshots -> Apply Fix
    await page.getByRole('tab', { name: /Medical Schema Drift/i }).click();
    await sleep(1500);
    await page.getByRole('button', { name: /Jump to frame/i }).first().click();
    await sleep(950);
    await page.getByRole('tab', { name: /Snapshots/i }).click();
    await sleep(1100);
    await page.getByTestId('toggle-fix-btn').click();
    await sleep(1100);

    // Scene 5 (17.0 - 23.5s): Interactive #codelab -> Check understanding -> Deep-link to Workbench
    await page.getByRole('button', { name: /Interactive Codelab/i }).click();
    await sleep(1250);
    await page.getByRole('button', { name: /marks the attribute non-persistent/i }).click();
    await sleep(1350);
    await page.getByRole('button', { name: /Diagnosing a Cockpit Cyclic Feedback Storm/i }).click();
    await sleep(1250);
    await page.getByTestId('open-in-workbench-btn').click();
    await sleep(1350);

    const videoPath = await page.video().path();
    await recCtx.close();

    if (consoleErrors.length > 0 || pageErrors.length > 0 || httpErrors.length > 0) {
      throw new Error(
        `Recording errors!\nConsole: ${consoleErrors.join('; ')}\nPage: ${pageErrors.join('; ')}\nHTTP: ${httpErrors.join('; ')}`
      );
    }

    console.log(`[REC] Encoding ${OUTPUT_MP4} with ffmpeg -preset veryfast -threads 2...`);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        videoPath,
        '-vf',
        'scale=1280:720:flags=lanczos,fps=30',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-threads',
        '2',
        '-crf',
        '21',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-an',
        OUTPUT_MP4
      ],
      { stdio: 'inherit' }
    );

    const probeOut = execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,r_frame_rate,codec_name:format=duration,size',
        '-of',
        'default=noprint_wrappers=1',
        OUTPUT_MP4
      ],
      { encoding: 'utf8' }
    );
    console.log('[REC] Verified MP4 metadata:\n' + probeOut.trim());
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
