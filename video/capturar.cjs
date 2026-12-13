// Gera os quadros do vídeo a partir de cinema.html (cada quadro = render(t)).
const puppeteer = require('../node_modules/puppeteer');
const path = require('path'); const fs = require('fs');
const out = process.argv[2]; const FPS = 30, DUR = 64.6;
const warp = t => t;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--allow-file-access-from-files'] });
  const pg = await b.newPage(); await pg.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await pg.goto('file:///' + path.resolve(__dirname, 'cinema.html').replace(/\\/g, '/'));
  const list = process.argv[3] ? process.argv[3].split(',').map(Number) : [...Array(Math.round(DUR * FPS)).keys()];
  for (const f of list) {
    await pg.evaluate(t => window.render(t), warp(f / FPS));
    await pg.screenshot({ path: `${out}/f${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 });
  }
  await b.close();
})();
