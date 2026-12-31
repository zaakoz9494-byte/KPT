// Money is stored as whole fils/paise. Balances are always recalculated from
// the transaction list, so deleting a record reverses it exactly.
const KEY = 'moneybook-v1';
const $ = s => document.querySelector(s);
let db = { accounts: [], txns: [], rate: '' };
let locked = false;
locked = true; // stays locked until the cloud copy has loaded
let cloud = null, stop = null;

let range = {};
// Gives every account a permanent code such as AE-001 or IN-001
function assignCodes() {
  for (const a of db.accounts) {
    if (a.code) continue;
    const p = a.cur === 'AED' ? 'AE' : 'IN';
    db.seq = db.seq || {};
    db.seq[p] = (db.seq[p] || 0) + 1;
    a.code = `${p}-${String(db.seq[p]).padStart(3, '0')}`;
  }
}

function save() {
  assignCodes();
  if (locked || !cloud) return say('Cloud data is not loaded, so nothing was saved.');
  cloud.set({ data: JSON.stringify(db) }).catch(e => say('Not saved: ' + e.message));
}
const say = t => { $('#msg').textContent = t; };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = (n, c) => (c === 'AED' ? 'AED ' : '₹') +
  (n / 100).toLocaleString(c === 'AED' ? 'en-AE' : 'en-IN', { minimumFractionDigits: 2 });
const acc = id => db.accounts.find(a => a.id === id);
const sum = list => list.reduce((s, n) => s + n, 0);

function money(v, zero) {
  const m = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(String(v).replace(/,/g, '').trim());
  const n = m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : NaN;
  if (Number.isNaN(n) || (!zero && !n)) throw Error('Enter a valid amount, up to 2 decimals.');
  return n;
}
function convert(n, rate, from) {
  const m = /^(\d{1,4})(?:\.(\d{1,6}))?$/.exec(rate.trim());
  const r = m ? BigInt(m[1]) * 1000000n + BigInt((m[2] || '').padEnd(6, '0')) : 0n;
  if (!r) throw Error('Enter the rate as INR for 1 AED, for example 23.50.');
  const [a, b] = from === 'AED' ? [r, 1000000n] : [1000000n, r];
  return Number((BigInt(n) * a + b / 2n) / b);
}

const balance = a => a.opening + sum(db.txns.filter(t => t.status !== 'pending' && t.status !== 'failed')
  .flatMap(t => t.entries).filter(e => e.acc === a.id).map(e => e.amt));
const repaid = loan => sum(db.txns.filter(t => t.loan === loan.id).map(t => t.amount));
const due = loan => loan.amount - repaid(loan);
const status = l => !due(l) ? 'Fully paid' : l.due && l.due < today() ? 'Overdue' : repaid(l) ? 'Partially paid' : 'Pending';
const today = () => new Date().toLocaleDateString('en-CA');

const table = (heads, rows) => rows.length
  ? `<div class="scroll"><table><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r =>
      `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`
  : '<p>Nothing here yet. Use the buttons above to add your first record.</p>';

const txTable = list => table(['Date', 'Type', 'Description', 'Amount', 'Account', 'Category', 'Reference', ''],
  list.map(t => [esc(t.date), esc(t.type + (t.type === 'transfer' ? ` (${t.status})` : '')), esc(t.desc),
    fmt(t.amount, t.cur), esc(t.entries.map(e => acc(e.acc)?.name).filter((v, i, a) => a.indexOf(v) === i).join(' to ')),
    esc(t.category), esc(t.ref),
    `<button data-edit="${esc(t.id)}">Edit</button> <button data-del="${esc(t.id)}">Delete</button>`]));

function side(cur) {
  const accounts = db.accounts.filter(a => a.cur === cur);
  const month = db.txns.filter(t => t.cur === cur && t.date.startsWith(today().slice(0, 7)));
  const total = (list, type) => sum(list.filter(t => t.type === type).map(t => t.amount));
  const all = db.txns.filter(t => t.cur === cur);
  const fees = list => sum(list.filter(t => t.status === 'completed').map(t => t.fee));
  const owed = type => sum(all.filter(t => t.type === type).map(due));
  const bank = sum(accounts.filter(a => a.type !== 'Cash').map(balance));
  const cash = sum(accounts.filter(a => a.type === 'Cash').map(balance));
  const rows = [['Bank balance', bank], ['Cash', cash], ['Total income', total(all, 'income')],
    ['Total expenses, with fees', total(all, 'expense') + fees(all)],
    ['Income this month', total(month, 'income')], ['Spent this month', total(month, 'expense') + fees(month)],
    ['Owed to you', owed('lend')], ['You owe', owed('borrow')],
    ['Net worth', bank + cash + owed('lend') - owed('borrow')]];
  return { net: rows.at(-1)[1], bank, cash, html: `<section class="side ${cur}"><h2>${cur === 'AED' ? 'UAE' : 'India'}</h2>
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${fmt(v, cur)}</dd>`).join('')}</dl></section>` };
}

const card = (cur, s) => `<a class="worth ${cur}" href="#accounts-${cur}"><h2>${cur === 'AED' ? 'UAE' : 'India'} net worth</h2>
  <p>${fmt(s.net, cur)}</p><div><span>Bank<b>${fmt(s.bank, cur)}</b></span><span>Cash<b>${fmt(s.cash, cur)}</b></span></div></a>`;

function chart(cur) {
  const now = new Date();
  const months = [5, 4, 3, 2, 1, 0].map(i => new Date(now.getFullYear(), now.getMonth() - i, 1));
  const data = months.map(d => {
    const list = db.txns.filter(t => t.cur === cur && t.date.startsWith(d.toLocaleDateString('en-CA').slice(0, 7)));
    return [d.toLocaleDateString('en', { month: 'short' }),
      sum(list.filter(t => t.type === 'income').map(t => t.amount)),
      sum(list.map(t => t.type === 'expense' ? t.amount : t.status === 'completed' ? t.fee : 0))];
  });
  const max = Math.max(1, ...data.flatMap(d => [d[1], d[2]]));
  const bar = (n, cls, label) => `<i class="${cls}" style="height:${n / max * 140}px" data-tip="${label}: ${fmt(n, cur)}" tabindex="0" aria-label="${label} ${fmt(n, cur)}"></i>`;
  return `<section class="panel"><h2>${cur} income and expenses</h2>
    <small><span class="in">■ Income</span> <span class="out">■ Expenses</span></small>
    <div class="chart">${data.map(([m, a, b]) => `<div><div>${bar(a, 'in', 'Income')}${bar(b, 'out', 'Expenses')}</div>${m}</div>`).join('')}</div></section>`;
}

const recent = list => `<section class="panel recent"><h2>Recent transactions</h2>${list.map(t => {
  const amt = t.entries[0].amt, cls = t.type === 'transfer' ? 'move' : amt < 0 ? 'out' : 'in';
  return `<p><span>${esc(t.desc || t.type)}<small>${esc(t.date)}, ${esc(t.type)}${t.type === 'transfer' ? ` (${esc(t.status)})` : ''}</small></span>
    <b class="${cls}">${cls === 'move' ? '' : amt < 0 ? '− ' : '+ '}${fmt(t.amount, t.cur)}</b></p>`;
}).join('') || '<p>No transactions yet.</p>'}</section>`;

function render() {
  assignCodes();
  const page = location.hash.slice(1) || 'dashboard';
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.hash === '#' + page.split('-')[0]));
  const sorted = [...db.txns].sort((a, b) => b.date.localeCompare(a.date));
  let html = '';
  if (page === 'dashboard') {
    const a = side('AED'), i = side('INR');
    let combined = 'Set an exchange rate in Settings to see combined net worth.';
    if (db.rate) combined = `Combined net worth at ${esc(db.rate)}: ${fmt(i.net + Math.sign(a.net) * convert(Math.abs(a.net), db.rate, 'AED'), 'INR')}`;
    const upcoming = db.txns.filter(t => t.type === 'borrow' && due(t)).sort((x, y) => (x.due || '9').localeCompare(y.due || '9'));
    html = `<div class="split">${card('AED', a)}${card('INR', i)}</div><p>${combined}</p>
      <div class="split">${chart('AED')}${chart('INR')}</div>${recent(sorted.slice(0, 5))}
      <h2>Details</h2><div class="split">${a.html}${i.html}</div>
      <h2>Repayments you need to make</h2>${table(['Lender', 'Due', 'Left'], upcoming.map(t => [esc(t.desc), esc(t.due), fmt(due(t), t.cur)]))}`;
  } else if (page.startsWith('statement/')) {
    html = statementPage(acc(page.slice(10)));
  } else if (page.startsWith('accounts')) {
    const only = page.split('-')[1];
    html = '<h2>Accounts</h2>' + (only ? '<p><a href="#accounts">Show all accounts</a></p>' : '') + table(['Code', 'Bank', 'Nickname', 'Type', 'Balance', 'Notes', ''],
      db.accounts.filter(a => !only || a.cur === only).map(a => [esc(a.code), esc(a.bank), esc(a.name), esc(a.type), fmt(balance(a), a.cur), esc(a.notes),
        `<button data-stmt="${esc(a.id)}">Statement</button> <button data-editacc="${esc(a.id)}">Edit</button> <button data-delacc="${esc(a.id)}">Delete</button>`]));
  } else if (page === 'transactions') {
    html = '<h2>Transactions</h2><input id="search" placeholder="Search date, type, text or account" size="32"><div id="list">' + txTable(sorted) + '</div>';
  } else if (page === 'credit') {
    html = [['lend', 'Money you gave'], ['borrow', 'Money you borrowed']].map(([type, title]) => `<h2>${title}</h2>` +
      table(['Person', 'Date', 'Amount', 'Repaid', 'Left', 'Status', ''], sorted.filter(t => t.type === type).map(t =>
        [esc(t.desc), esc(t.date), fmt(t.amount, t.cur), fmt(repaid(t), t.cur), fmt(due(t), t.cur), status(t),
          due(t) ? `<button data-repay="${esc(t.id)}">Record repayment</button>` : '']))).join('');
  } else {
    html = `<h2>Settings</h2><p><label>INR for 1 AED <input id="rate" value="${esc(db.rate)}"></label></p>
      <p><button id="theme">Switch light or dark</button> <button id="backup">Download backup</button></p>
      <p><label>Restore a backup <input type="file" id="restore" accept=".json"></label></p>`;
  }
  $('#view').innerHTML = html;
}

// Forms: [name, label, type or options, optional]
function openForm(kind, loan, old) {
  const accounts = db.accounts.filter(a => !loan || a.cur === loan.cur)
    .map(a => [a.id, `${a.code} ${a.name} (${a.cur})`]);
  if (kind !== 'account' && !accounts.length) return say('Add a matching account first.');
  const date = ['date', 'Date', 'date'], amount = ['amount', 'Amount'], from = ['acc', 'Account', accounts];
  const fields = kind === 'account' ? [['bank', 'Bank name (or Cash)'], ['name', 'Nickname'],
      ...(old ? [] : [['cur', 'Country', [['AED', 'UAE (AED)'], ['INR', 'India (INR)']]]]),
      ['type', 'Type', ['Savings', 'Current', 'Cash', 'Other'].map(x => [x, x])],
      ['opening', 'Opening balance'], ['notes', 'Notes', 'text', true]]
    : kind === 'transfer' ? [['acc', 'From', accounts], ['to', 'To', accounts], ['amount', 'Amount sent'],
      ['rate', 'INR for 1 AED'], ['fee', 'Fee, in sending currency', 'text', true],
      ['mode', 'How is the fee charged?', [['top', 'On top of the amount'], ['inside', 'Taken out of the amount']]],
      ['received', 'Actual amount received (if different)', 'text', true], date,
      ['status', 'Status', ['completed', 'pending', 'failed'].map(x => [x, x])],
      ['desc', 'Provider'], ['ref', 'Reference number', 'text', true]]
    : [['desc', loan ? 'Note' : kind === 'lend' || kind === 'borrow' ? 'Person’s name' : 'Title'], amount, from, date,
      ...(kind === 'income' || kind === 'expense' ? [['category', 'Category']] : []),
      ...(kind === 'lend' || kind === 'borrow' ? [['due', 'Repay by', 'date', true]] : []),
      ['ref', 'Reference or notes', 'text', true]];
  const cats = kind === 'income' ? ['Salary', 'Business Income', 'Other Income']
    : ['Food', 'Transportation', 'Rent', 'Shopping', 'Bills and Utilities', 'Medical', 'Travel', 'Family', 'Business', 'Other'];
  $('#form').innerHTML = fields.map(([n, label, type = 'text', opt]) => `<label>${label}${Array.isArray(type)
      ? `<select name="${n}">${type.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select>`
      : `<input name="${n}" type="${type}" ${opt ? '' : 'required'} ${n === 'category' ? 'list="cats"' : ''} value="${n === 'date' ? today() : ''}">`}</label>`).join('')
    + `<datalist id="cats">${cats.map(c => `<option value="${c}">`).join('')}</datalist>
      <p id="err" role="alert"></p><button>Save</button> <button type="button" id="cancel">Cancel</button>`;
  if (old) for (const [name, value] of Object.entries(formValues(kind, old))) {
    const el = $('#form').elements[name];
    if (el) el.value = value;
  }
  $('#form').onsubmit = e => {
    e.preventDefault();
    try {
      const data = Object.fromEntries(new FormData(e.target));
      if (old) update(kind, data, old); else add(kind, data, loan);
      $('#dlg').close(); say('Saved.'); save(); render();
    } catch (err) { $('#err').textContent = err.message; }
  };
  $('#cancel').onclick = () => $('#dlg').close();
  $('#dlg').showModal();
}

const plain = n => (n / 100).toFixed(2);

function formValues(kind, t) {
  if (kind === 'account') return { ...t, opening: plain(t.opening) };
  const v = { ...t, amount: plain(t.amount), acc: t.entries[0].acc };
  if (kind === 'transfer') {
    const debit = -t.entries[0].amt, got = t.entries[1].amt;
    v.to = t.entries[1].acc;
    v.fee = plain(t.fee);
    v.mode = t.fee && debit === t.amount ? 'inside' : 'top';
    const calculated = convert(debit - t.fee, t.rate, t.cur);
    v.received = got === calculated ? '' : plain(got);
  }
  return v;
}

// Re-creates the record under the same id; restores the old list if anything is invalid
function update(kind, f, old) {
  if (kind === 'account') {
    const target = acc(old.id);
    if (!target) throw Error('This account no longer exists.');
    return Object.assign(target, f, { opening: money(f.opening, true) });
  }
  const before = db.txns;
  if (!before.some(t => t.id === old.id)) throw Error('This record no longer exists.');
  db.txns = before.filter(t => t.id !== old.id);
  try {
    add(kind, f, old.loan && db.txns.find(t => t.id === old.loan));
    const t = db.txns.at(-1);
    t.id = old.id;
    const paid = repaid(t);
    if (paid && (t.amount < paid || t.cur !== old.cur))
      throw Error('Repayments exist: keep the same currency and at least the repaid amount.');
  } catch (e) { db.txns = before; throw e; }
}

// Account statement: balance brought forward, then each completed movement in date order
function statement(a, from, to) {
  let bal = a.opening;
  const list = db.txns.filter(t => t.status !== 'pending' && t.status !== 'failed' && t.date <= to)
    .sort((x, y) => x.date.localeCompare(y.date));
  const rows = [];
  let start = bal;
  for (const t of list) for (const e of t.entries.filter(e => e.acc === a.id)) {
    bal += e.amt;
    if (t.date < from) { start = bal; continue; }
    const fee = t.fee && e.amt < 0 ? ` (includes fee ${plain(t.fee)})` : '';
    rows.push({ date: t.date, type: t.type, desc: t.desc + fee, ref: t.ref, amt: e.amt, bal });
  }
  return { start, rows, end: bal };
}

function statementPage(a) {
  const back = '<p><a href="#accounts">← Back to accounts</a></p>';
  if (!a) return back + '<p>Account not found.</p>';
  const { from, to } = range.from !== undefined ? range : (range = { from: today().slice(0, 8) + '01', to: today() });
  const head = `${back}<h2>${esc(a.name)}</h2><p><b>${esc(a.code)}</b> · ${esc(a.bank)}, ${esc(a.type)}, ${a.cur}</p>
    <p><label>From <input type="date" id="from" value="${esc(from)}"></label> <label>To <input type="date" id="to" value="${esc(to)}"></label></p>`;
  if (!from || !to || from > to) return head + '<p>Choose a From date on or before the To date.</p>';
  const data = statement(a, from, to);
  const rows = [[esc(from), 'Opening balance', '', '', fmt(data.start, a.cur)],
    ...data.rows.map(r => [esc(r.date), esc(r.desc), r.amt < 0 ? fmt(-r.amt, a.cur) : '', r.amt > 0 ? fmt(r.amt, a.cur) : '', fmt(r.bal, a.cur)]),
    ['', '<b>Closing balance</b>', fmt(sum(data.rows.map(r => r.amt < 0 ? -r.amt : 0)), a.cur),
      fmt(sum(data.rows.map(r => r.amt > 0 ? r.amt : 0)), a.cur), `<b>${fmt(data.end, a.cur)}</b>`]];
  return head + `<p><button data-export="pdf">Save as PDF</button> <button data-export="xlsx">Download Excel</button></p>` +
    table(['Date', 'Description', 'Debit', 'Credit', 'Balance'], rows);
}

async function downloadExcel(a, from, to, data) {
  if (!window.ExcelJS) return say('The Excel tool did not load. Check your internet and reload.');
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet('Statement', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToHeight: 0 } });
  ws.columns = [14, 40, 20, 16, 16, 18].map(width => ({ width }));
  const fill = color => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: color } });
  const thin = { style: 'thin', color: { argb: 'FFD5DBE6' } };
  const title = (text, size) => {
    const row = ws.addRow([text]);
    ws.mergeCells(row.number, 1, row.number, 6);
    row.font = { size, bold: size > 11, color: { argb: 'FF14284B' } };
  };
  title('KPT ENTERPRISES', 18);
  title('Statement of Account', 13);
  title(`Code: ${a.code}    Bank: ${a.bank}    Account: ${a.name} (${a.type})`, 11);
  title(`Currency: ${a.cur}    Period: ${from} to ${to}    Generated: ${today()}`, 11);
  ws.addRow([]);
  const line = (values, style) => {
    const row = ws.addRow(values);
    for (let i = 1; i <= 6; i++) {
      const cell = row.getCell(i);
      cell.border = { top: thin, bottom: thin, left: thin, right: thin };
      cell.alignment = { vertical: 'top', wrapText: i < 4, horizontal: i > 3 ? 'right' : 'left' };
      if (i > 3) cell.numFmt = a.cur === 'INR' ? '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00' : '#,##0.00';
      if (style === 'head') { cell.fill = fill('FF14284B'); cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; }
      if (style === 'total') { cell.fill = fill('FFEEF1F7'); cell.font = { bold: true }; }
    }
    return row;
  };
  const debit = sum(data.rows.map(r => r.amt < 0 ? -r.amt : 0));
  const credit = sum(data.rows.map(r => r.amt > 0 ? r.amt : 0));
  line(['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance'], 'head');
  const head = ws.rowCount;
  ws.views = [{ state: 'frozen', ySplit: head }];
  ws.pageSetup.printTitlesRow = `${head}:${head}`;
  line([from, 'Opening balance', '', null, null, data.start / 100]);
  data.rows.forEach(r => line([r.date, r.desc, r.ref, r.amt < 0 ? -r.amt / 100 : null, r.amt > 0 ? r.amt / 100 : null, r.bal / 100]));
  line(['', 'Totals / closing balance', '', debit / 100, credit / 100, data.end / 100], 'total');
  ws.addRow([]);
  title('Prepared from personal records; not a bank-issued statement.', 10);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()],
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  link.download = `statement-${a.name.replace(/[^\w-]+/g, '-')}-${from}-to-${to}.xlsx`;
  link.click();
}

function printStatement(a, from, to, data) {
  $('#statement')?.remove();
  const box = document.createElement('div');
  box.id = 'statement';
  const num = n => (n / 100).toLocaleString(a.cur === 'AED' ? 'en-AE' : 'en-IN', { minimumFractionDigits: 2 });
  const debit = sum(data.rows.map(r => r.amt < 0 ? -r.amt : 0));
  const credit = sum(data.rows.map(r => r.amt > 0 ? r.amt : 0));
  const line = (cells, cls = '') => `<tr class="${cls}">${cells.map((c, i) => `<td class="${i > 2 ? 'num' : ''}">${c}</td>`).join('')}</tr>`;
  box.innerHTML = `<header><div><img src="icon.svg" width="44" height="44" alt=""><b>KPT ENTERPRISES</b></div>
      <p><b>Statement of Account</b><br>${esc(from)} to ${esc(to)}</p></header>
    <div class="info"><p>Code: <b>${esc(a.code)}</b><br>Bank: <b>${esc(a.bank)}</b><br>Account: <b>${esc(a.name)} (${esc(a.type)})</b></p>
      <p>Currency: <b>${a.cur}</b><br>Generated: ${today()}</p></div>
    <div class="totals">${[['Opening balance', data.start], ['Total debit', debit], ['Total credit', credit], ['Closing balance', data.end]]
      .map(([k, v]) => `<p>${k}<b>${num(v)}</b></p>`).join('')}</div>
    <table><thead>${line(['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance'])}</thead><tbody>
      ${line([esc(from), 'Opening balance', '', '', '', num(data.start)])}
      ${data.rows.map(r => line([esc(r.date), esc(r.desc), esc(r.ref), r.amt < 0 ? num(-r.amt) : '', r.amt > 0 ? num(r.amt) : '', num(r.bal)])).join('')}
      ${line(['', 'Totals', '', num(debit), num(credit), num(data.end)], 'sum')}</tbody></table>
    <p class="note">Prepared from personal records; not a bank-issued statement.</p>`;
  document.body.append(box);
  document.body.classList.add('printing');
  addEventListener('afterprint', () => { box.remove(); document.body.classList.remove('printing'); }, { once: true });
  print();
}

function add(kind, f, loan) {
  const id = crypto.randomUUID();
  if (kind === 'account') return db.accounts.push({ ...f, id, opening: money(f.opening, true) });
  const a = acc(f.acc), amount = money(f.amount);
  const t = { id, type: kind, date: f.date, desc: f.desc, category: f.category || '', ref: f.ref || '',
    due: f.due || '', cur: a.cur, amount, fee: 0 };
  const out = kind === 'expense' || kind === 'lend' || (loan && loan.type === 'borrow');
  t.entries = [{ acc: a.id, amt: out ? -amount : amount }];
  if (loan) {
    if (amount > due(loan)) throw Error('That is more than the amount left.');
    t.type = 'repayment'; t.loan = loan.id;
  }
  if (kind === 'transfer') {
    const to = acc(f.to);
    if (to.cur === a.cur) throw Error('Choose one UAE account and one India account.');
    t.fee = money(f.fee || '0', true);
    const sent = f.mode === 'inside' ? amount - t.fee : amount;
    if (sent <= 0) throw Error('The fee must be less than the amount.');
    const got = f.received ? money(f.received) : convert(sent, f.rate, a.cur);
    Object.assign(t, { status: f.status, rate: f.rate, desc: f.desc,
      entries: [{ acc: a.id, amt: -(sent + t.fee) }, { acc: to.id, amt: got }] });
  }
  db.txns.push(t);
}

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.new === 'cash') {
    openForm('account');
    const f = $('#form').elements;
    f.bank.value = 'Cash'; f.type.value = 'Cash';
  } else if (b.dataset.new) openForm(b.dataset.new);
  if (b.dataset.repay) {
    const loan = db.txns.find(t => t.id === b.dataset.repay);
    openForm('repayment', loan);
  }
  if (b.dataset.del) {
    if (db.txns.some(t => t.loan === b.dataset.del)) return say('Delete its repayments first.');
    if (!confirm('Delete this record? Balances will be recalculated.')) return;
    db.txns = db.txns.filter(t => t.id !== b.dataset.del); save(); render();
  }
  if (b.dataset.edit) {
    const old = db.txns.find(t => t.id === b.dataset.edit);
    openForm(old.type, old.loan && db.txns.find(t => t.id === old.loan), old);
  }
  if (b.dataset.editacc) openForm('account', undefined, acc(b.dataset.editacc));
  if (b.dataset.delacc) {
    if (db.txns.some(t => t.entries.some(x => x.acc === b.dataset.delacc))) return say('Delete this account’s transactions first.');
    if (!confirm('Delete this account?')) return;
    db.accounts = db.accounts.filter(a => a.id !== b.dataset.delacc); save(); render();
  }
  if (b.dataset.stmt) { range = {}; location.hash = 'statement/' + b.dataset.stmt; }
  if (b.dataset.export) {
    const a = acc(location.hash.slice(11)), { from, to } = range;
    const data = statement(a, from, to);
    if (b.dataset.export === 'pdf') printStatement(a, from, to, data);
    else downloadExcel(a, from, to, data).catch(err => say('Excel download failed: ' + err.message));
  }
  if (b.id === 'theme') document.documentElement.classList.toggle('dark');
  if (b.id === 'backup') {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(db)], { type: 'application/json' }));
    link.download = `kpt-enterprises-${today()}.json`; link.click();
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'search') {
    const q = e.target.value.toLowerCase();
    document.querySelectorAll('#list tr').forEach((r, i) => { r.hidden = i > 0 && !r.textContent.toLowerCase().includes(q); });
  }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'from' || e.target.id === 'to') { range[e.target.id] = e.target.value; render(); }
  try {
    if (e.target.id === 'rate') {
      if (e.target.value) convert(100, e.target.value, 'AED');
      db.rate = e.target.value.trim(); save(); say('Rate saved.');
    }
    if (e.target.id === 'restore') {
      const data = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(data.accounts) || !Array.isArray(data.txns)) throw Error('That is not a KPT ENTERPRISES backup.');
      if (!confirm('Replace all current records with this backup?')) return;
      db = data; locked = false; save(); render(); say('Backup restored.');
    }
  } catch (err) { say(err.message); }
});
addEventListener('hashchange', render);
render();

// Firebase login and cloud storage
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth(), store = firebase.firestore();
const signedIn = on => document.body.classList.toggle('signed-out', !on);

auth.onAuthStateChanged(user => {
  if (stop) stop();
  stop = cloud = null; locked = true;
  db = { accounts: [], txns: [], rate: '' };
  signedIn(!!user); render();
  if (!user) return;
  cloud = store.collection('users').doc(user.uid);
  stop = cloud.onSnapshot({ includeMetadataChanges: true }, snap => {
    try {
      const empty = { accounts: [], txns: [], rate: '' };
      if (snap.exists) { db = snap.data().data ? JSON.parse(snap.data().data) : empty; locked = false; say(''); }
      else {
        if (snap.metadata.fromCache) return;
        if (!locked) { db = empty; render(); return; } // removed in Firebase while open
        const old = localStorage.getItem(KEY); // records made before Firebase
        if (old && confirm('Upload the records saved in this browser to Firebase?')) db = JSON.parse(old);
        locked = false; save();
      }
      render();
    } catch (e) { locked = true; say('Could not read your data: ' + e.message); }
  }, e => say('Cloud error: ' + e.message));
});

$('#login').addEventListener('submit', async e => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await auth.setPersistence(firebase.auth.Auth.Persistence.SESSION);
    await auth.signInWithEmailAndPassword($('#user').value.trim(), $('#pass').value);
    e.target.reset();
  } catch (err) { $('#login-error').textContent = 'Login failed (' + err.code + ').'; }
});
$('#logout').addEventListener('click', () => { $('#dlg').close(); say(''); auth.signOut(); });
