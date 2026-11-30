/**
 * Static safety checks for CI and local development.
 * These are static checks, NOT functional tests. See docs/TEST_REPORT.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
};

const failures = [];
const note = (msg) => console.log('  ok  ' + msg);
const bad = (msg) => { failures.push(msg); console.log('  FAIL ' + msg); };

// 1. Inline scripts parse -----------------------------------------------------
console.log('Inline script syntax');
for (const file of ['index.html', 'app.html']) {
  const html = read(file);
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (let i = 0; i < blocks.length; i++) {
    try { new vm.Script(blocks[i], { filename: file + ':inline-' + (i + 1) }); }
    catch (e) { bad(file + ' inline script ' + (i + 1) + ': ' + e.message); }
  }
  note(file + ': ' + blocks.length + ' inline script block(s) parsed');
}

// 2. Frontend must not call api.php directly ----------------------------------
console.log('Frontend API wiring');
for (const file of ['index.html', 'app.html']) {
  const html = read(file);
  if (/fetch\s*\(\s*['"]api\.php/.test(html)) bad(file + ' still fetches api.php directly');
  else note(file + ': no direct api.php fetch');
  if (!/om-config\.js/.test(html)) bad(file + ' does not load public config');
  else note(file + ': loads assets/js/om-config.js');
}

// 3. Action parity: frontend calls must exist in the Edge Function ------------
console.log('Action parity');
const apiSource = read('supabase/functions/om-api/api.ts');
const implemented = new Set([...apiSource.matchAll(/A === '([a-z0-9_]+)'/g)].map((m) => m[1]));
const called = new Set();
for (const file of ['index.html', 'app.html']) {
  const html = read(file);
  for (const m of html.matchAll(/api\(\s*'([a-z0-9_]+)'/g)) called.add(m[1]);
}
for (const action of called) {
  if (!implemented.has(action)) bad('frontend calls action not implemented by Edge Function: ' + action);
}
note(called.size + ' frontend actions checked against ' + implemented.size + ' implemented actions');

// 4. No privileged credentials in browser-shipped files -----------------------
console.log('Secret scan (browser-shipped files)');
const shipped = ['index.html', 'app.html', '404.html', 'legal.css', 'acceptable-use.html',
  'privacy.html', 'security.html', 'terms.html', 'sw.js',
  'assets/js/om-config.js', 'assets/js/om-push.js'];
const secretRe = /(sb_secret_[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;
for (const file of shipped) {
  const hits = read(file).match(secretRe);
  if (hits) bad(file + ' contains a credential-looking value');
}
note(shipped.length + ' shipped files scanned');

// 5. Migrations must be non-destructive ---------------------------------------
console.log('Migration safety');
for (const file of fs.readdirSync('supabase/migrations')) {
  const sql = read('supabase/migrations/' + file);
  if (/\btruncate\b|\bdrop\s+table\b|\bdelete\s+from\s+(?!.*where)/i.test(sql)) {
    bad(file + ' contains a destructive statement');
  } else note(file + ': no destructive statements');
}

// 6. Required deliverables exist ----------------------------------------------
console.log('Required files');
const required = [
  'README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'LICENSE', '.gitignore', '.env.example',
  'supabase/config.toml', 'supabase/functions/om-api/index.ts',
  'docs/PROJECT_AUDIT.md', 'docs/EXISTING_FEATURES.md', 'docs/DATABASE_SCHEMA.md',
  'docs/API_INVENTORY.md', 'docs/SECURITY_AUDIT.md', 'docs/MIGRATION_PLAN.md',
  'docs/ARCHITECTURE.md', 'docs/API_DOCUMENTATION.md', 'docs/DEPLOYMENT_GUIDE.md',
  'docs/TEST_REPORT.md', 'docs/FEATURE_PARITY.md',
];
for (const f of required) {
  if (!fs.existsSync(path.join(root, f))) bad('missing required file: ' + f);
}
note(required.length + ' required files checked');

console.log('\n' + (failures.length ? failures.length + ' FAILURE(S)' : 'ALL STATIC CHECKS PASSED'));
process.exit(failures.length ? 1 : 0);
