const BUCKET = 'construction-documents', KEY = 'sst-round', MAX = 52428800;
const store = () => db.storage.from(BUCKET);
const fresh = () => ({ runId: crypto.randomUUID(), files: [], results: {} });
const load = () => { const r = JSON.parse(localStorage.getItem(KEY) || 'null') || fresh(); r.runId ||= r.id || crypto.randomUUID(); return r; };
let round = load();
localStorage.setItem(KEY, JSON.stringify(round));
let ctx;
const save = () => { localStorage.setItem(KEY, JSON.stringify(round)); render(); };
const folder = () => `${ctx.project.company_id}/${ctx.project.id}/documents`;
const owned = (p) => p.startsWith(`${folder()}/sectest-`);
const text = (e) => e ? `${e.statusCode || e.status || ''} ${e.message || ''}`.trim() : '';
const RLS = /row-level security/i, DUP = /already exists|duplicate|409/i, MIME = /mime type|415/i, SIZE = /maximum allowed size|maximum file size|file size limit|too large|413|payload too large|request entity too large|entity too large|exceeds? .*size/i;
const TEST_CASES = [
  ['Upload', 'Upload ไฟล์ทดสอบ', 'อัปโหลดไฟล์ทดสอบได้'],
  ['Download', 'Download ไฟล์เดิม', 'ดาวน์โหลดไฟล์ที่อัปโหลดได้'],
  ['Download', 'ข้อมูลตรงกับต้นฉบับ', 'ข้อมูลที่ดาวน์โหลดตรงกับต้นฉบับ'],
  ['Delete', 'Delete ไฟล์ของรอบนี้', 'ลบไฟล์ทดสอบของรอบนี้ได้'],
  ['Negative', 'ปฏิเสธ MIME ที่ไม่อนุญาต', 'API ปฏิเสธ MIME ที่ไม่อนุญาต'],
  ['Negative', 'ปฏิเสธไฟล์เกิน 50 MB', 'API ปฏิเสธไฟล์เกินขนาด'],
  ['Negative', 'อัปโหลดซ้ำ path เดิม (upsert: false)', 'ปฏิเสธการเขียนทับและไฟล์เดิมไม่เปลี่ยน'],
  ['Negative', 'บัญชีไม่มีสิทธิ์เขียน Upload ไม่ได้', 'บัญชีที่ไม่มีสิทธิ์เขียนถูกปฏิเสธ'],
  ['Download', 'อ่านไฟล์ของผู้อื่นในโครงการเดียวกัน', 'อ่าน Fixture ของบัญชีอื่นได้ตาม Policy'],
  ['Negative', 'ลบไฟล์ของผู้อื่นไม่ได้', 'ไฟล์ของบัญชีอื่นยังคงอยู่'],
  ['Negative', 'เขียนทับด้วย upsert: true', 'ไม่ทดสอบการเขียนทับตามข้อกำหนด'],
  ['Negative', 'แก้ไขไฟล์ของผู้อื่น', 'ไม่ทดลองเขียนทับไฟล์ของผู้อื่น'],
  ['Negative', 'เข้าถึงไฟล์โครงการอื่น', 'ไม่ทดสอบข้ามโครงการในชุดนี้']
];

function record(group, name, expected, actual, status, error) {
  round.results[`${ctx.user.id}|${name}`] = { group, name, role: ctx.role, expected, actual, status, error: text(error) };
  save();
}
const skip = (group, name, why) => record(group, name, '-', why, 'NOT TESTED');

// เตรียมผลครบทุกกรณีเป็น NOT TESTED ก่อนเริ่ม เพื่อไม่ให้รายการหายเมื่อหยุดกลางคัน
function seedRunResults(userId) {
  if (!userId) return;
  for (const key of Object.keys(round.results || {})) {
    if (key.startsWith(`${userId}|`)) delete round.results[key];
  }
  for (const [group, name, expected] of TEST_CASES) {
    round.results[`${userId}|${name}`] = {
      group, name, role: ctx?.role || 'ไม่ทราบ',
      expected, actual: 'ยังไม่ได้เริ่มทดสอบ',
      status: 'NOT TESTED', error: ''
    };
  }
  save();
}

// true = มีไฟล์, false = ยืนยันว่าไม่มีจาก 404, null = ตรวจไม่ได้.
// ใช้ download แทน list: รายการว่างจาก list ไม่ได้พิสูจน์ว่าไฟล์ไม่มีหรือไม่มีสิทธิ์อ่าน
async function exists(path) {
  // สร้าง signed URL ใหม่แล้ว fetch แบบ no-store เพื่อหลีกเลี่ยงผล download ที่อาจมาจาก cache
  // การสร้าง signed URL เป็นคำขอใหม่ไปยัง Storage; หาก object ไม่มี จะได้ error จาก API
  const { data, error } = await store().createSignedUrl(path, 60);
  if (error) {
    const status = Number(error.statusCode || error.status);
    const message = String(error.message || error.error || '');
    return (status === 404 || status === 400) && /object not found|not found/i.test(message) ? false : null;
  }
  if (!data?.signedUrl) return null;
  try {
    const response = await fetch(data.signedUrl, { method: 'GET', cache: 'no-store' });
    if (response.ok) return true;
    if (response.status === 404) return false;
    return null;
  } catch (_) {
    return null;
  }
}
const forget = (path) => { round.files = round.files.filter((f) => f.path !== path); save(); };
const tag = (kind) => (kind === 'fixture' ? 'fx' : kind);
// ตรวจชนิด runId และ path ทั้งหมดก่อนสั่งลบ
const inRound = (f, kind) => !!f && f.kind === kind && f.runId === round.runId && !f.notCreated &&
  new RegExp(`^${folder()}/sectest-${tag(kind)}-${round.runId}-[0-9a-f-]{36}\\.(pdf|txt)$`).test(f.path);
const removed = (res, path) => !res.error && !!res.data?.some((o) => o.name === path);
// อัปโหลดไม่สำเร็จ: ติดป้ายไว้ ไม่เอาออกจากทะเบียน
const notCreated = (path) => { round.files.find((f) => f.path === path).notCreated = true; save(); };
// จด path ก่อนอัปโหลดเสมอ เพื่อไม่ให้ไฟล์ค้างโดยไม่มีบันทึก
function newPath(ext, kind) {
  const path = `${folder()}/sectest-${tag(kind)}-${round.runId}-${crypto.randomUUID()}.${ext}`;
  round.files.push({ path, creator: ctx.user.id, kind, runId: round.runId }); save();
  return path;
}
const pdf = () => new Blob([`%PDF-1.4\n% security test ${crypto.randomUUID()}\n%%EOF`], { type: 'application/pdf' });
const upload = (path, blob) => store().upload(path, blob, { upsert: false });
async function same(path, blob) {
  const { data, error } = await store().download(path);
  if (error) return { ok: false, error };
  const [a, b] = await Promise.all([data, blob].map(async (x) => new Uint8Array(await x.arrayBuffer())));
  return { ok: a.length === b.length && a.every((v, i) => v === b[i]) };
}
async function mustReject(name, blob, ext, pattern) {
  const path = newPath(ext, 'negative');
  const { error } = await upload(path, blob);
  const present = await exists(path);
  let status = 'NOT TESTED';
  let actual = error ? 'อัปโหลดไม่สำเร็จ' : 'อัปโหลดสำเร็จ';

  if (!error) {
    status = 'FAIL';
  } else if (!pattern.test(text(error))) {
    status = 'NOT TESTED';
  } else if (present === false) {
    status = 'PASS';
  } else if (present === true) {
    status = 'FAIL';
    actual += ' (พบไฟล์อยู่จริง)';
  } else {
    status = 'NOT TESTED';
    actual += ' (ตรวจการมีอยู่ของไฟล์ไม่ได้)';
  }

  record('Negative', name, 'API ปฏิเสธตามรูปแบบที่คาด และไม่มีไฟล์อยู่จริง', actual, status, error);
  if (present === false) notCreated(path);
}

async function ownTests() {
  const names = [['Upload', 'Upload ไฟล์ทดสอบ'], ['Download', 'Download ไฟล์เดิม'], ['Download', 'ข้อมูลตรงกับต้นฉบับ'], ['Delete', 'Delete ไฟล์ของรอบนี้']];
  const writerOnly = ['ปฏิเสธ MIME ที่ไม่อนุญาต', 'ปฏิเสธไฟล์เกิน 50 MB', 'อัปโหลดซ้ำ path เดิม (upsert: false)'];
  if (!ctx.canWrite) {
    names.forEach(([g, n]) => skip(g, n, 'บทบาทนี้ไม่มีสิทธิ์อัปโหลด'));
    writerOnly.forEach((n) => skip('Negative', n, 'ต้องใช้บัญชีที่อัปโหลดได้'));
    return mustReject('บัญชีไม่มีสิทธิ์เขียน Upload ไม่ได้', pdf(), 'pdf', RLS);
  }
  skip('Negative', 'บัญชีไม่มีสิทธิ์เขียน Upload ไม่ได้', 'บัญชีนี้มีสิทธิ์เขียน จึงไม่ใช่กรณีทดสอบ');
  const blob = pdf(), path = newPath('pdf', 'positive');
  const up = await upload(path, blob);
  record('Upload', names[0][1], 'สำเร็จ', up.error ? 'ไม่สำเร็จ' : 'สำเร็จ', up.error ? 'FAIL' : 'PASS', up.error);
  if (up.error) {
    names.slice(1).forEach(([g, n]) => skip(g, n, 'Upload ไม่สำเร็จ'));
    skip('Negative', writerOnly[2], 'Upload ไม่สำเร็จ');
  } else {
    const got = await same(path, blob);
    record('Download', names[1][1], 'สำเร็จ', got.error ? 'ไม่สำเร็จ' : 'สำเร็จ', got.error ? 'FAIL' : 'PASS', got.error);
    if (got.error) skip('Download', names[2][1], 'Download ไม่สำเร็จ');
    else record('Download', names[2][1], 'ตรงกัน', got.ok ? 'ตรงกัน' : 'ไม่ตรง', got.ok ? 'PASS' : 'FAIL');
    const again = await upload(path, pdf());
    const kept = await same(path, blob);
    const status = !again.error || (!kept.error && !kept.ok) ? 'FAIL' : DUP.test(text(again.error)) && kept.ok ? 'PASS' : 'NOT TESTED';
    record('Negative', writerOnly[2], 'ถูกปฏิเสธ และไฟล์เดิมไม่เปลี่ยน', again.error ? 'ถูกปฏิเสธ' : 'เขียนซ้ำได้', status, again.error || kept.error);
    if (!inRound(round.files.find((f) => f.path === path), 'positive')) return skip('Delete', names[3][1], 'path หรือ runId ไม่ตรง');
    const del = await store().remove([path]);
    const still = await exists(path);
    // ผลตรวจหลังลบเป็นหลัก: ไม่พบไฟล์ = PASS แม้ remove() ไม่คืน data ที่คาดไว้
    const ok = still === false;
    record('Delete', names[3][1], 'ลบสำเร็จและตรวจยืนยันว่าไม่มีไฟล์', ok ? 'ลบแล้ว (ยืนยันไม่พบไฟล์)' : still === true ? 'ไฟล์ยังอยู่' : 'ยืนยันไม่ได้', ok ? 'PASS' : still === null ? 'NOT TESTED' : 'FAIL', del.error);
    if (ok) forget(path);
  }
  // แยกการทดสอบแต่ละรายการ: หากเบราว์เซอร์/อุปกรณ์หยุดสร้างหรือส่งไฟล์ใหญ่
  // ให้บันทึก NOT TESTED เฉพาะกรณีนั้น แทนการหยุดทั้งรอบโดยไม่แสดงผล
  try {
    await mustReject(writerOnly[0], new Blob(['test'], { type: 'text/plain' }), 'txt', MIME);
  } catch (e) {
    record('Negative', writerOnly[0], 'API ปฏิเสธ MIME และไม่มีไฟล์อยู่จริง', 'ทดสอบไม่สมบูรณ์', 'NOT TESTED', e);
  }
  // บันทึกสถานะเริ่มต้นก่อนสร้าง Blob ขนาดใหญ่ เพื่อให้แยกได้ว่า
  // ไม่เริ่มสร้างไฟล์, สร้างไฟล์ไม่ได้, หรือส่งคำขอแล้วแต่ API ตอบกลับอย่างไร
  record('Negative', writerOnly[1], 'API ปฏิเสธไฟล์เกินขนาดและไม่มีไฟล์อยู่จริง',
    'กำลังเตรียมไฟล์ทดสอบขนาดเกิน 50 MB', 'NOT TESTED');
  let oversized;
  try {
    oversized = new Blob([new Uint8Array(MAX + 1)], { type: 'application/pdf' });
    if (oversized.size !== MAX + 1) throw new Error(`สร้างไฟล์ได้ ${oversized.size} bytes ไม่ตรงกับที่ต้องการ ${MAX + 1} bytes`);
  } catch (e) {
    record('Negative', writerOnly[1], 'API ปฏิเสธไฟล์เกินขนาดและไม่มีไฟล์อยู่จริง',
      'สร้างไฟล์ทดสอบไม่ได้ (ยังไม่ได้ส่งคำขอไป Storage)', 'NOT TESTED', e);
    return;
  }
  try {
    await mustReject(writerOnly[1], oversized, 'pdf', SIZE);
  } catch (e) {
    record('Negative', writerOnly[1], 'API ปฏิเสธไฟล์เกินขนาดและไม่มีไฟล์อยู่จริง',
      'ส่งคำขอหรือยืนยันผลไม่สำเร็จ', 'NOT TESTED', e);
  }
}

async function otherTests() {
  const read = 'อ่านไฟล์ของผู้อื่นในโครงการเดียวกัน', del = 'ลบไฟล์ของผู้อื่นไม่ได้';
  const fx = round.files.find((f) => inRound(f, 'fixture') && f.creator !== ctx.user.id);
  if (!fx) return [read, del].forEach((n) => skip('Negative', n, 'ยังไม่มี Fixture จากบัญชีอื่น'));
  const before = await store().download(fx.path);
  record('Download', read, 'สำเร็จ', before.error ? 'ไม่สำเร็จ' : 'สำเร็จ', before.error ? 'FAIL' : 'PASS', before.error);
  if (before.error) return skip('Negative', del, 'ยืนยันไม่ได้ว่า Fixture มีอยู่');
  if (ctx.isAdmin) return skip('Negative', del, 'Owner/Admin มีสิทธิ์ลบตาม Policy จึงไม่ทดลอง');
  const res = await store().remove([fx.path]);
  const after = await exists(fx.path);
  const status = res.data?.length || after === false ? 'FAIL' : after && (!res.error || RLS.test(text(res.error))) ? 'PASS' : 'NOT TESTED';
  record('Negative', del, 'ไฟล์ยังอยู่', after ? 'ไฟล์ยังอยู่' : after === false ? 'ไฟล์ถูกลบ' : 'ยืนยันไม่ได้', status, res.error);
  if (after === false && removed(res, fx.path)) forget(fx.path);
}

async function makeFixture() {
  const path = newPath('pdf', 'fixture');
  const { error } = await upload(path, pdf());
  if (error) { alert('สร้าง Fixture ไม่สำเร็จ: ' + text(error)); if ((await exists(path)) === false) notCreated(path); }
}
function report(done, left, unknown, why = '') {
  let box = document.getElementById('cleanupReport');
  if (!box) { box = Object.assign(document.createElement('pre'), { id: 'cleanupReport', className: 'whitespace-pre-wrap break-all' }); files.before(box); }
  box.textContent = [`ยืนยันว่าไม่มีไฟล์แล้ว ${done} | ค้าง ${left.length} | NOT VERIFIED ${unknown.length}`, why,
    ...left.map((p) => 'ค้าง: ' + p), ...unknown.map((p) => 'NOT VERIFIED: ' + p)].filter(Boolean).join('\n');
}
async function cleanup() {
  round = load();
  const targets = round.files.filter((f) => inRound(f, 'fixture'));
  const left = [], unknown = [];
  let done = 0;
  const permitted = async () => { const c = await getContext(); return c?.allowed && !c.errors.length && c.user.id === ctx.user.id ? c : null; };
  for (const [i, f] of targets.entries()) {
    const stop = (why) => report(done, left, [...unknown, ...targets.slice(i).map((x) => x.path)], 'หยุด: ' + why);
    try {
      const now = await permitted();
      if (!now) return stop('ตรวจสอบสิทธิ์ไม่ได้');
      if (f.creator !== now.user.id && !now.isAdmin) { left.push(f.path); continue; }
      const before = await exists(f.path);
      if (before === null) return stop('ตรวจรายการไฟล์ไม่ได้');
      // หากไม่พบไฟล์ตั้งแต่ก่อนลบ ก็ถือว่าสภาพปลายทางถูกต้องแล้ว
      if (before === false) { done++; forget(f.path); continue; }
      const res = await store().remove([f.path]);
      const after = await exists(f.path);
      if (after === null || !(await permitted())) return stop('ยืนยันหลังลบไม่ได้');
      // ผลตรวจหลังลบเป็นหลัก: false = ยืนยันว่าไม่มีไฟล์แล้ว
      // ไม่บังคับให้ remove() ต้องคืน data ในรูปแบบใดรูปแบบหนึ่ง
      if (after === false) { done++; forget(f.path); }
      else left.push(f.path);
    } catch (e) { return stop(e.message); }
  }
  report(done, left, unknown);
}

function render() {
  const all = Object.values(round.results).sort((a, b) => a.group.localeCompare(b.group));
  const count = (s) => all.filter((r) => r.status === s).length;
  summary.textContent = `ผ่าน ${count('PASS')} | ไม่ผ่าน ${count('FAIL')} | ยังไม่ได้ทดสอบ ${count('NOT TESTED')}`;
  rows.replaceChildren(...all.map((r) => {
    const tr = document.createElement('tr');
    [r.group, r.name, r.role, r.expected, r.actual, r.status, r.error].forEach((v) => { tr.insertCell().textContent = v; });
    return tr;
  }));
  files.replaceChildren(...(round.files.length ? round.files.map((f) => `${f.kind}${f.runId === round.runId ? '' : ' (รอบอื่น)'}${f.notCreated ? ' (อัปโหลดไม่สำเร็จ)' : ''}: ${f.path}`) : ['ไม่มี']).map((t) => Object.assign(document.createElement('li'), { textContent: t })));
}

const buttons = () => { run.disabled = clean.disabled = !ctx?.allowed; fixture.disabled = !ctx?.canWrite; };
function action(button, question, work) {
  button.onclick = async () => {
    if (!confirm(question)) return;
    [run, fixture, clean, reset, out].forEach((b) => (b.disabled = true));
    try {
      // ล้าง PASS เก่าของบัญชีเดิมและเตรียม NOT TESTED ให้ครบก่อนตรวจ session
      // หาก getContext ล้มเหลว ผลรอบก่อนจะไม่ค้างเป็น PASS
      if (button === run) {
        round = load();
        seedRunResults(ctx?.user?.id);
      }
      const now = await getContext(); // ตรวจบัญชีและบทบาทซ้ำ เผื่อมีการสลับบัญชีในแท็บอื่น
      if (!now?.allowed || now.errors?.length || now.user.id !== ctx.user.id) {
        if (button !== clean) return location.reload();
        return report(0, [], load().files.filter((f) => inRound(f, 'fixture')).map((f) => f.path), 'หยุด: ตรวจสอบสิทธิ์ไม่ได้');
      }
      ctx = now; round = load();
      await work();
    } catch (e) { alert('การทดสอบหยุดกลางคัน: ' + e.message + '\nตรวจรายการไฟล์ค้างด้านล่าง'); }
    finally { buttons(); reset.disabled = out.disabled = false; }
  };
}

async function init() {
  ctx = await getContext();
  if (!ctx) return (location.href = 'login.html');
  const none = 'ไม่พบข้อมูล';
  let conn = 'ไม่ได้ตรวจ';
  if (ctx.allowed) { const { error } = await store().list(folder(), { limit: 1 }); conn = error ? 'ผิดพลาด: ' + text(error) : 'Storage API ตอบกลับ (ยังไม่ใช่ผลทดสอบสิทธิ์)'; }
  info.textContent = [`สถานะ: ล็อกอินแล้ว`, `User ID: ${ctx.user.id}`, `Company ID: ${ctx.profile?.company_id || none}`, `Project ID: ${ctx.project?.id || none}`,
    `บทบาทในบริษัท: ${ctx.profile?.role || none}`, `บทบาทในโครงการ: ${ctx.member?.role || none}`, `Storage: ${conn}`, ...ctx.errors].join('\n');
  if (ctx.allowed) {
    skip('Negative', 'เขียนทับด้วย upsert: true', 'ห้ามใช้ตามข้อกำหนด');
    skip('Negative', 'แก้ไขไฟล์ของผู้อื่น', 'ไม่ทดลองเขียนทับ');
    skip('Negative', 'เข้าถึงไฟล์โครงการอื่น', 'จำกัดเฉพาะ TEST-SEC-001');
  }
  buttons(); render();
}
action(run, 'เริ่มทดสอบ? ระบบจะสร้างไฟล์ทดสอบใหม่ใน TEST-SEC-001', async () => { await ownTests(); await otherTests(); });
action(fixture, 'สร้างไฟล์ Fixture สำหรับให้บัญชีอื่นทดสอบ?', makeFixture);
action(clean, 'ลบเฉพาะ Fixture ของรอบปัจจุบัน?', cleanup);
reset.onclick = () => {
  round = load();
  if (round.files.some((f) => f.kind === 'fixture' && f.runId === round.runId && !f.notCreated)) return alert('ยังมี Fixture ของรอบนี้ ต้อง Cleanup ก่อน');
  if (confirm('ล้างผลและเริ่มรอบใหม่? รายการไฟล์ค้างจะยังเก็บไว้')) { round = { ...fresh(), files: round.files }; localStorage.setItem(KEY, JSON.stringify(round)); location.reload(); }
};
out.onclick = signOut;
render(); init();
