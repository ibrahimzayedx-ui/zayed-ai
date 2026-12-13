// Gera os quadros do vídeo a partir de cinema.html (cada quadro = render(t)).
const puppeteer = require('../node_modules/puppeteer');
const path = require('path'); const fs = require('fs');
const out = process.argv[2]; const FPS = 30, DUR = 54.0;
// tempos da narração atual → tempos da animação (feita para a primeira narração)
const NEW = [0,2.48,4.48,7.42,15.36,16.60,21.28,25.24,30.48,34.92,41.56,47.76,51.80,54.0];
const OLD = [0,2.58,4.46,7.48,15.66,16.96,21.76,25.82,31.12,35.86,42.62,48.74,52.86,55.2];
const warp = t => { for (let i=0;i<NEW.length-1;i++) if (t<=NEW[i+1]) return OLD[i]+(t-NEW[i])/(NEW[i+1]-NEW[i])*(OLD[i+1]-OLD[i]); return OLD.at(-1); };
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
