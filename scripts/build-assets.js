// Turns the text copies in assets/ (base64) back into image files in public/.
// Runs automatically after `npm install` (see "postinstall" in package.json),
// so Render rebuilds the photos and icons on every deploy.
// File names: "img__kale.webp.b64" -> "public/img/kale.webp".
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'assets');
let n = 0;
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.b64')) continue;
  const rel = f.slice(0, -4).split('__').join('/');
  const out = path.join(root, 'public', rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\s+/g, ''), 'base64'));
  n++;
}
console.log(`build-assets: wrote ${n} image files`);
