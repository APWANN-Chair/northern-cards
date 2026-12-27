import fs from 'node:fs';
import path from 'node:path';

const GAS_DIR = import.meta.dirname;
const ROOT_DIR = path.resolve(GAS_DIR, '..');

export const TARGETS = [
  { name: 'checkin', src: 'build/checkin.gs', dest: 'gas/checkin/CheckIn.gs', manifest: 'gas/checkin/appsscript.json' },
  { name: 'certificates', src: 'build/certificates.gs', dest: 'gas/certificates/Code.gs', manifest: 'gas/certificates/appsscript.json' },
  // The board page's Certificates tab reaches the same code through the check-in web app.
  { name: 'checkin-certificates', src: 'build/certificates.gs', dest: 'gas/checkin/Certificates.gs', manifest: 'gas/checkin/appsscript.json' },
  { name: 'newsletter', src: 'build/newsletter.gs', dest: 'gas/newsletter/newsletter.gs', manifest: 'gas/newsletter/appsscript.json' },
];

/** Validate source scripts and Apps Script manifests, then copy staged files unless check=true. */
export function stage({ check = false, root = ROOT_DIR } = {}) {
  const results = [];
  for (const t of TARGETS) {
    const srcPath = path.join(root, t.src);
    const destPath = path.join(root, t.dest);
    const manifestPath = path.join(root, t.manifest);

    if (!fs.existsSync(srcPath)) throw new Error(`Missing source file: ${t.src}`);
    const srcText = fs.readFileSync(srcPath, 'utf8');
    if (!srcText.trim()) throw new Error(`Empty source file: ${t.src}`);

    if (!fs.existsSync(manifestPath)) throw new Error(`Missing manifest: ${t.manifest}`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.runtimeVersion !== 'V8') throw new Error(`Invalid runtimeVersion in ${t.manifest}`);
    const services = manifest.dependencies?.enabledAdvancedServices || [];
    if (!services.some(s => s.serviceId === 'gmail' && s.version === 'v1')) {
      throw new Error(`Missing Gmail v1 advanced service in ${t.manifest}`);
    }

    if (!check) {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, srcText, 'utf8');
    }
    results.push({ name: t.name, src: t.src, dest: t.dest, manifest: t.manifest, written: !check });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const check = process.argv.includes('--check');
  const results = stage({ check });
  for (const r of results) {
    console.log(check ? `ok: ${r.src} -> ${r.dest} (check only)` : `staged: ${r.src} -> ${r.dest}`);
  }
}
