// Run with node verify/cycles.mjs [new-output-directory]. No external target is accepted.
import { chromium, expect } from '@playwright/test';
import { publish } from './cycle-report.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const repo = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(process.argv[2] || 'erp-cycles-' + Date.now());
fs.mkdirSync(out);
const write = (name, data) => fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 2) + '\n');
const docker = (args, input) => execFileSync('docker', args, { encoding: 'utf8', input, timeout: 120000 }).trim();
const password = randomBytes(24).toString('hex');
const user = 'cycle-demo';
const log = { chapters: [], steps: [], requests: [], errors: [], result: 'incomplete' };
const size = { width: 1440, height: 900 };
let browser, container, base, p, context, started;
const clock = () => Math.round((performance.now() - started) / 10) / 100;
// Stop only this invocation's container on an interrupted local run.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (container) docker(['stop', container]);
    process.exit(1);
  });
}
const presentation = process.env.CYCLES_FAST !== '1';
const pause = (ms) => wait(presentation ? ms : Math.min(70, ms));

async function launch() {
  // The only database the runner can touch is a new SQLite file inside its own container.
  container = docker([
    'run',
    '--rm',
    '--detach',
    '--publish',
    '127.0.0.1::8000',
    '--volume',
    repo + ':/app:ro',
    '-e',
    'DATABASE_URL=sqlite:////tmp/cycles.sqlite3',
    '-e',
    'CELERY_TASK_ALWAYS_EAGER=True',
    '-e',
    'BOOTSTRAP_ADMIN=0',
    '-e',
    'DJANGO_SETTINGS_MODULE=djangoerp.settings.dev',
    'djangoerp-web',
    'python',
    'manage.py',
    'runserver',
    '0.0.0.0:8000',
    '--noreload',
  ]);
  base = 'http://' + docker(['port', container, '8000/tcp']);
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(base + '/readyz')).ok;
        } catch {
          return false;
        }
      },
      { timeout: 90000 },
    )
    .toBe(true);
  docker(
    [
      'exec',
      '-i',
      container,
      'python',
      'manage.py',
      'shell',
      '--no-imports',
      '-c',
      `import sys
from django.contrib.auth.models import User
from accounts.models import UserRole
from core.demo import build_demo_company

user = User.objects.create_user('cycle-demo', password=sys.stdin.read())
UserRole.objects.create(user=user, role='admin')
build_demo_company(created_by=user)`,
    ],
    password,
  );
  browser = await chromium.launch();
  context = await browser.newContext({
    viewport: size,
    recordVideo: { dir: out, size },
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  });
  await context.route('**/*', (route) => {
    const local = route
      .request()
      .url()
      .startsWith(base + '/');
    return local ? route.continue() : route.abort();
  });
  // Make click locations visible in a screencast without changing any application values.
  await context.addInitScript(() =>
    addEventListener('DOMContentLoaded', () => {
      const dot = document.createElement('div');
      dot.style =
        'position:fixed;width:20px;height:20px;z-index:2147483646;pointer-events:none;border-radius:50%;border:2px solid #007f94;background:#05b6bc38;box-shadow:0 0 0 2px white;transform:translate(-50%,-50%);display:none';
      document.body.append(dot);
      addEventListener(
        'mousemove',
        (e) => {
          dot.style.display = 'block';
          dot.style.left = e.clientX + 'px';
          dot.style.top = e.clientY + 'px';
        },
        true,
      );
    }),
  );
  p = await context.newPage();
  p.setDefaultTimeout(12000);
  started = performance.now();
  p.on('pageerror', (e) => log.errors.push(e.message));
  p.on('response', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/'))
      log.requests.push({ at: clock(), method: r.request().method(), path: url.pathname, status: r.status() });
  });
}

function mark(text) {
  console.log(text);
  log.chapters.push({ at: clock(), text });
}
async function snap(name, ms = 1300) {
  await pause(320);
  const file = String(log.steps.length + 1).padStart(2, '0') + '-' + name + '.png';
  log.steps.push({ at: clock(), file, path: new URL(p.url()).pathname });
  await p.screenshot({ path: path.join(out, file) });
  await pause(ms);
}
const loc = (s) => p.locator(s);
const btn = (name) => p.getByRole('button', { name, exact: true });
const page = '#erp-page';
async function click(target) {
  const element = typeof target === 'string' ? loc(target) : target;
  await element.hover();
  await pause(160);
  await element.click();
  await pause(325);
}
const see = (text, where = page) => expect(loc(where)).toContainText(text, { timeout: 12000 });
async function nav(key) {
  const link = loc('#erp-nav a[data-key="' + key + '"]');
  const dest = await link.getAttribute('href');
  await click(link);
  await p.waitForURL(base + dest);
  await loc('#erp-page h1').waitFor();
}
const next = () => click('#erp-page a[href$="/new/"]');
async function val(id, value) {
  await loc('#f-' + id).fill(String(value));
  await pause(200);
}
const select = (id, value) => loc('#f-' + id).selectOption(value);
async function pick(id, query) {
  const input = loc('#f-' + id);
  await input.fill(query);
  const option = loc('[role=option]:visible').filter({ hasText: new RegExp('^' + query + '(?: |$)') });
  await click(option);
  await expect(input).toHaveValue(new RegExp('^' + query + '(?: |$)'));
}
async function save() {
  await click('#erp-page form button[type=submit]');
  await loc('#tab-overview').waitFor();
  await pause(450);
}
async function action(name, dialog = true) {
  if (dialog) {
    await click(btn(name));
    await pause(600);
  }
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === 'POST' && r.url().startsWith(base + '/api/')),
    click(dialog ? 'dialog.erp-dialog[open] button[type=submit]' : btn(name)),
  ]);
  expect(response.ok()).toBe(true);
  await pause(540);
}
const tab = (key) => click('#tab-' + key);
async function row(term) {
  await click(loc('#erp-page tbody tr').filter({ hasText: term }).locator('a').first());
  await loc('#tab-overview').waitFor();
}
async function signIn() {
  await p.goto(base + '/app/');
  await loc('#erp-login input[name=username]').fill(user);
  await loc('#erp-login input[type=password]').fill(password);
  await click('#erp-login button');
  await see('Welcome');
}
async function journal(description, dr, cr, amount, ref) {
  await nav('finance.journal-entries');
  await next();
  await val('description', description);
  await select('status', 'posted');
  await click(btn('+ Add line'));
  for (const [i, account] of [dr, cr].entries()) {
    await pick('account-' + i, account);
    await val('debit-' + i, i ? 0 : amount);
    await val('credit-' + i, i ? amount : 0);
    await val('reference-' + i, ref);
  }
  await see('balanced', '.card-head p[aria-live]');
  await snap(ref + '-form');
  await save();
  await snap(ref + '-posted');
}
async function run() {
  mark('Record opening capital of 10,000 in the new demo company.');
  await signIn();
  await snap('workspace');
  await journal('Opening capital', '1000', '3000', 10000, 'CAPITAL');
  await nav('home');

  mark('Enter a customer order for five widgets at 250 each.');
  await click('#erp-page a[href="/app/sales/orders/new/"]');
  await pick('customer', 'ACME');
  await pick('warehouse', 'WH1');
  await val('requested_date', new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10));
  await pick('product-0', 'WIDGET');
  await val('quantity-0', 5);
  await val('unit_price-0', 250);
  await snap('order-form');
  await save();
  await see(/WIDGET/, '#detail-panel');
  await snap('draft');
  mark('Confirm the order to make the demand visible to planning.');
  await action('Confirm', false);
  await see('Ship', '.page-actions');
  await snap('confirmed');
  mark('Run MRP for the warehouse. Review component demand and safety stock.');
  await nav('planning.mrp-runs');
  await next();
  await pick('warehouse', 'WH1');
  await save();
  await see('Convert to orders');
  await snap('mrp');
  await tab('flow');
  await snap('plan', 2000);
  mark('Convert the proposals to a purchase order and a work order.');
  await action('Convert to orders');
  await nav('planning.planned-orders');
  await see('Converted', '#erp-page');
  await snap('converted', 2400);
  mark('Confirm the purchase order and receive the components from Supply Co.');
  await nav('purchasing.orders');
  await row('PO-00001');
  await snap('purchase');
  await action('Confirm', false);
  await action('Receive');
  await see('Received', '[aria-current=step]');
  await snap('receipt');
  mark('Trace the inventory debit, supplier payable and incoming stock moves.');
  await tab('accounting');
  await see('Balanced', '#detail-panel');
  await snap('receipt-gl', 2000);
  await tab('stock');
  await snap('receipt-stock');
  await nav('inventory.stock-levels');
  await snap('on-hand');
  mark('Pay Supply Co in full. Match the manual bank entry to PO-00001.');
  await journal('Settle Supply Co purchase order PO-00001', '2100', '1000', 1050, 'PO-00001');
  await tab('history');
  await snap('supplier-audit');

  mark('Check component availability, confirm the job and start production.');
  await nav('manufacturing.work-orders');
  await row('WO-00001');
  await snap('job');
  await action('Confirm', false);
  await snap('availability');
  await action('Start', false);
  await snap('in-progress');
  mark('Complete the job. Five widgets absorb the cost of their components.');
  await action('Complete');
  await see('Completed', '[aria-current=step]');
  await tab('stock');
  await snap('production-stock', 2100);
  await tab('accounting');
  await snap('production-ledger', 1900);
  await nav('inventory.stock-levels');
  await snap('inventory');
  mark('Return to the sales queue and ship the five finished widgets.');
  await nav('home');
  await click('#erp-page a[href*="sales/orders/"][href*="confirmed"]');
  await row('SO-00001');
  await action('Ship');
  await see('Create invoice');
  await snap('shipment');
  await tab('stock');
  await snap('stock');
  mark('Create the customer invoice and post 1,250 to receivables and sales.');
  await action('Create invoice');
  await nav('finance.invoices');
  await row('INV-00001');
  await snap('invoice');
  await action('Post to ledger');
  await tab('accounting');
  await see('Balanced', '#detail-panel');
  await snap('invoice-gl', 2100);
  mark('Collect the full amount by bank transfer and post it to cash.');
  await nav('finance.payments');
  await next();
  await val('payment_reference', 'ACME-REMIT-01');
  await pick('invoice', 'INV-00001');
  await val('amount', 1250);
  await select('payment_method', 'bank_transfer');
  await pick('deposit_account', '1000');
  await snap('payment-form');
  await save();
  await action('Post to ledger');
  await tab('accounting');
  await see('Balanced', '#detail-panel');
  await snap('payment-gl', 2100);
  mark('Verify the paid invoice, document links, balanced entries and audit history.');
  await nav('finance.invoices');
  await see('Paid', '#erp-page');
  await snap('paid');
  await nav('sales.orders');
  await row('SO-00001');
  for (let k of ['flow', 'accounting', 'history', 'data']) {
    await tab(k);
    await snap(k, 1880);
  }

  mark('Review the seven posted entries and the detailed event history.');
  await nav('finance.journal-entries');
  await see('JE-00007');
  await snap('journal');
  await nav('admin.audit-log');
  await see('INV-00001');
  await snap('audit');
  mark('Reconcile the trial balance, balance sheet and income statement.');
  await nav('finance.statements');
  await see('Balanced');
  await snap('trial-balance', 2000);
  for (const [report, total] of [
    ['balance_sheet', '10,900.00'],
    ['income_statement', '900.00'],
  ]) {
    await loc('#erp-page select').selectOption(report);
    await see(total, '#erp-page table');
    await snap(report, 2100);
  }
  mark('Save the full ledger, including every account, transaction and reference.');
  await saved('general_ledger', 'All accounts');
  mark('Map bank, receivables, payables and contributed capital for cash reporting.');
  await saved('cash_flow', 'Cash reconciliation', {
    cash_accounts: ['1000'],
    activity_accounts: { 1100: 'operating', 2100: 'operating', 3000: 'financing' },
  });
  mark('Regenerate cash flow. Operating cash of 200 plus capital of 10,000 gives 10,200.');
  await action('Regenerate', false);
  await see('Completed', '[aria-current=step]');
  await tab('data');
  await see('10200', '#detail-panel');
  await p.mouse.move(720, 600);
  await p.mouse.wheel(0, 800);
  await snap('cash-detail', 2400);
  await nav('finance.saved-reports');
  await expect(loc('#erp-page tbody tr')).toHaveCount(2);
  await snap('reports');
  mark('Verify the final balance sheet at phone width and sign out.');
  await nav('finance.statements');
  await loc('#erp-page select').selectOption('balance_sheet');
  await see('10,900.00');
  await loc('#erp-toast .toast').first().waitFor({ state: 'hidden' });
  await p.setViewportSize({ width: 390, height: 844 });
  await snap('phone-balance');
  await p.setViewportSize(size);
  await click(btn('Sign out'));
  await see('Sign in to DjangoERP', '#erp-login');
  await snap('signed-out');
}
async function saved(type, name, configuration) {
  await p.goto(base + '/app/finance/report-templates/');
  await next();
  await val('name', name);
  await select('report_type', type);
  if (configuration) await val('configuration', JSON.stringify(configuration, null, 2));
  await snap(type + '-template');
  await save();
  await nav('finance.saved-reports');
  await next();
  await pick('template', name);
  await val('name', name);
  await snap(type + '-form');
  await save();
  await see('Completed', '[aria-current=step]');
  await see('Regenerate', '.page-actions');
  await snap(type + '-completed', 1800);
}
try {
  await launch();
  await run();
  const report = JSON.parse(
    docker([
      'exec',
      container,
      'python',
      'manage.py',
      'shell',
      '--no-imports',
      '-c',
      "exec(open('verify/reconcile_cycles.py').read())",
    ]),
  );
  write('books.json', report);
  expect(log.errors).toEqual([]);
  expect(log.requests.filter((r) => r.status >= 400)).toEqual([]);
  execFileSync(
    process.execPath,
    ['verify/runner.mjs', '--base', base, '--scenarios', 'verify/cycles', '--out', path.join(out, 'verification')],
    { cwd: repo, stdio: 'inherit', env: { ...process.env, CYCLE_DEMO_PASSWORD: password } },
  );
  log.result = 'pass';
} catch (e) {
  if (p) await snap('failed', 0).catch((err) => console.error(err.message));
  throw e;
} finally {
  try {
    if (context) await context.close();
    if (p) fs.renameSync(await p.video().path(), path.join(out, 'recording.webm'));
    if (browser) await browser.close();
    write('session.json', log);
    if (log.result === 'pass') publish(out);
  } finally {
    if (container) docker(['stop', container]);
  }
}

console.log('PASS', path.join(out, 'index.html'));
