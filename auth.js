const TEST_CODE = 'TEST-SEC-001';
const signIn = (email, password) => db.auth.signInWithPassword({ email, password });
const signOut = async () => { await db.auth.signOut({ scope: 'local' }); location.href = 'login.html'; };

// อ่านบทบาทจากฐานข้อมูลทุกครั้ง ไม่มีการกำหนดบทบาทให้ผู้ใช้ในโค้ด
async function getContext() {
  const { data: { user } } = await db.auth.getUser();
  if (!user) return null;
  const ctx = { user, profile: null, project: null, member: null, errors: [] };
  const read = async (q) => { const { data, error } = await q.maybeSingle(); if (error) ctx.errors.push(error.message); return data; };
  ctx.profile = await read(db.from('profiles').select('company_id,role').eq('id', user.id));
  if (ctx.profile?.company_id)
    ctx.project = await read(db.from('projects').select('id,company_id').eq('company_id', ctx.profile.company_id).eq('project_code', TEST_CODE));
  if (ctx.project)
    ctx.member = await read(db.from('project_members').select('role').eq('project_id', ctx.project.id).eq('user_id', user.id));
  ctx.isAdmin = ['owner', 'admin'].includes(ctx.profile?.role);
  ctx.allowed = !!ctx.project && (ctx.isAdmin || !!ctx.member);
  // ค่าที่คาดหวังตาม Storage Policy (ตัวบังคับสิทธิ์จริงคือ RLS)
  ctx.canWrite = ctx.allowed && (ctx.isAdmin || ['estimator', 'purchasing', 'accountant', 'site_manager'].includes(ctx.member?.role));
  ctx.role = ctx.isAdmin ? ctx.profile.role : (ctx.member?.role || 'ไม่พบข้อมูล');
  return ctx;
}
