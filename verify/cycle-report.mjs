// Offline viewer and flat exports for a completed, disposable cycle run.
import fs from 'node:fs';
import path from 'node:path';

const escape = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const time = (t) => [Math.floor(t / 60), Math.floor(t % 60)].map((n) => String(n).padStart(2, '0')).join(':');
const money = (v) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function publish(dir) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  const session = read('session.json');
  write(
    'verification/record-to-report/README.md',
    [
      '# Statement verification',
      'The desktop and phone images show the posted order, both completed saved reports, the balance sheet and the income statement.',
      'The browser checked the amounts and status labels. See [report.json](report.json) for each assertion and [the walkthrough](../../index.html) for the whole run.',
    ].join('\n\n') + '\n',
  );
  const { records, trial, balance_sheet: balance, income_statement: income } = read('books.json');
  const find = (rows, id) => rows.find((row) => row.id === id);
  const lines = records.JournalLine.map((line) => {
    const entry = find(records.JournalEntry, line.entry_id),
      account = find(records.Account, line.account_id);
    return [
      entry.date,
      entry.entry_number,
      entry.description,
      account.code,
      account.name,
      line.debit,
      line.credit,
      line.reference || entry.source_reference,
    ];
  });
  const moves = records.StockMove.map((m) => [
    m.move_date,
    m.reference,
    m.source_reference,
    find(records.Product, m.product_id).sku,
    m.move_type,
    m.quantity,
    m.unit_cost,
    m.total_value,
  ]);
  const events = records.AuditLog.map((e) => [
    e.timestamp,
    e.user_id,
    e.details.event,
    e.object_repr,
    JSON.stringify(e.details),
  ]);
  const sections = [
    ['Journal', 'Date|Entry|Description|Code|Account|Debit|Credit|Reference', lines],
    ['Stock', 'Date|Move|Document|SKU|Type|Units|Unit cost|Value', moves],
    ['Audit', 'Time (UTC)|User ID|Event|Record|Details', events],
    [
      'Trial balance',
      'Code|Account|Debit|Credit',
      trial.accounts.map((a) => [a.account_code, a.account_name, a.debit, a.credit]),
    ],
  ];
  const tables = sections
    .map(([name, columns, rows]) => {
      const header = columns.split('|'),
        file = name.toLowerCase().replaceAll(' ', '-') + '.csv';
      const csv = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
      write(file, [header, ...rows].map((row) => row.map(csv).join(',')).join('\r\n') + '\r\n');
      const row = (cells, tag) =>
        '<tr>' + cells.map((v) => '<' + tag + '>' + escape(v) + '</' + tag + '>').join('') + '</tr>';
      return (
        '<h2>' +
        name +
        ' <a href="' +
        file +
        '">CSV ↓</a></h2><div class="grid"><table>' +
        row(header, 'th') +
        rows.map((r) => row(r, 'td')).join('') +
        '</table></div>'
      );
    })
    .join('');
  const cash = records.SavedReport.find((r) => r.result_data.cash_accounts).result_data;
  const metrics = [
    ['Sales', income.total_revenue],
    ['Cost of sales', income.total_expenses],
    ['Net income', income.net_income],
    ['Operating cash', cash.operating_total],
    ['Ending cash', cash.ending_cash],
    ['Assets', balance.total_assets],
  ];
  const buttons = session.chapters
    .map((c) => '<button data-at="' + c.at + '"><time>' + time(c.at) + '</time>' + escape(c.text) + '</button>')
    .join('');
  const photos = session.steps
    .map(
      (s) =>
        '<a href="' +
        s.file +
        '">' +
        time(s.at) +
        ' · ' +
        escape(s.file.slice(3, -4).replaceAll('-', ' ')) +
        '</a>',
    )
    .join('');
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Four ERP cycles | DjangoERP</title><style>
  *{box-sizing:border-box}body{background:#f4f6f7;color:#142f40;font:15px/1.5 system-ui;margin:auto;max-width:1480px;padding:3vw}a,time,small{color:#07675c}
  h1{font-size:clamp(24px,3vw,44px);letter-spacing:-.04em;margin:0}small{font-weight:bold;letter-spacing:.12em}
  section{display:grid;grid-template-columns:2.3fr 1fr;gap:16px}video{width:100%;background:#102835;border-radius:8px}
  nav{height:min(39vw,560px);overflow:auto}button{background:white;color:inherit;width:100%;display:flex;gap:12px;text-align:left;padding:12px;cursor:pointer;line-height:1.4;border:0;border-bottom:1px solid #d5dfe6}
  button:hover{background:#dcefeb}button.on{background:#14384b;color:white}button.on time{color:#78edda}
  time{font:14px monospace}header,article{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin:18px 0}
  article{grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}header div{padding:15px;background:white;border-radius:7px}b{display:block;font-size:23px;font-variant-numeric:tabular-nums}
  .grid{overflow:auto}table{width:100%;border-collapse:collapse;background:white;font-size:14px;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:9px;vertical-align:top;border-bottom:1px solid #e3e9ed}th{color:white;background:#153d50}td{max-width:390px;overflow-wrap:anywhere}h2 a{font-size:14px;margin-left:12px}
  @media(max-width:800px){section{grid-template-columns:1fr}nav{height:220px}}
  </style><small>DJANGOERP &nbsp; / &nbsp; ${records.JournalEntry[0].date} &nbsp; / &nbsp; DEMO BOOKS</small>
  <h1>From demand to financial statements</h1>
  <p>Five widgets for ACME. The order drives material planning, component purchases and production. A manual journal settles Supply Co against PO-00001. All amounts are in demo currency.</p>
  <section><video controls preload="metadata" src="recording.webm" poster="${session.steps[0].file}"></video><nav>${buttons}</nav></section>
  <header>${metrics.map(([k, v]) => '<div>' + k + '<b>' + money(v) + '</b></div>').join('')}</header>
  <p>Opening capital of 10,000 plus 200 in operating cash leaves 10,200 in cash. Remaining components are worth 700. Both receivables and payables are clear. Trial balance debits and credits each total ${money(trial.total_debits)}.</p>
  <p><a href="books.json">All records and reports</a> · <a href="session.json">Browser activity</a> · <a href="verification/record-to-report/report.json">Desktop and phone checks</a></p>
  ${tables}<details><summary>All ${session.steps.length} screenshots</summary><article>${photos}</article></details>
  <script>const video=document.querySelector('video'),list=[...document.querySelectorAll('button')];let active;
  for(const button of list)button.onclick=()=>{video.currentTime=Number(button.dataset.at);video.play()};
  video.ontimeupdate=()=>{const next=list.filter(b=>+b.dataset.at<=video.currentTime+.01).pop();if(active===next)return;active?.classList.remove('on');active=next;if(active){active.classList.add('on');active.parentElement.scrollTop=active.offsetTop-active.parentElement.offsetTop-70}};</script></html>`;
  write('index.html', html);
}
