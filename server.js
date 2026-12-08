const express = require('express');
const db = require('./db');
const mail = require('./mail');
const { createClient } = require('@supabase/supabase-js');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;
const PROD = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
if (PROD && !process.env.JWT_SECRET) throw new Error('Set JWT_SECRET in the environment before running in production.');
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret';
const BASE_URL = (process.env.BASE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : `http://localhost:${PORT}`)).replace(/\/$/, '');
const SELF_ROLES = ['student', 'faculty', 'staff', 'custodian'];       // roles a person may pick when registering
const ALL_ROLES = [...SELF_ROLES, 'moderator', 'admin'];
const MGR = ['admin', 'custodian', 'moderator'];                         // manage assets and every report
const STAFF = [...MGR, 'faculty', 'staff'];

app.set('trust proxy', 1); // behind Vercel / a reverse proxy: req.ip must be the visitor, not the proxy
app.use(cors({ origin: BASE_URL }));
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');      // reset/verify tokens live in the URL
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(self)'); // the QR scanner needs the camera
    next();
});
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- small helpers ----------
const hits = new Map();
// keyFn lets a limit follow the account instead of the IP (a whole campus can sit behind one IP)
const limiter = (max, ms, keyFn) => (req, res, next) => {
    const k = req.path + '|' + (keyFn ? keyFn(req) : req.ip), now = Date.now();
    const h = (hits.get(k) || []).filter(t => now - t < ms);
    if (h.length >= max) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    h.push(now); hits.set(k, h); next();
};
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 3600e3) hits.delete(k); }, 600000).unref();
const E = (res, code, msg, extra) => res.status(code).json({ error: msg, ...extra });
const wrap = fn => async (req, res) => {
    try { await fn(req, res); } catch (e) {
        console.error(e);
        const bad = /^(22|23)/.test(String((e && e.code) || '')); // bad input / constraint problems are the caller's fault
        res.status(bad ? 400 : 500).json({ error: bad ? 'Some of the information you entered is not valid.' : (PROD ? 'Something went wrong. Please try again.' : e.message) });
    }
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const isMod = u => u && ['admin', 'moderator'].includes(u.role);

// ---------- database check + first admin ----------
db.query('SELECT 1')
    .then(async () => {
        console.log('Connected to the database.');
        const [admins] = await db.query("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
        if (!admins.length && PROD && !process.env.ADMIN_PASSWORD) console.error('No admin exists yet: set ADMIN_PASSWORD (and ADMIN_USER / ADMIN_EMAIL) so the first admin can be created.');
        else if (!admins.length) {
            const u = process.env.ADMIN_USER || 'admin';
            const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'admin123', 10);
            await db.query("INSERT INTO users (id_number, email, email_verified, full_name, anon_name, password_hash, role, status) VALUES (?, ?, true, 'Administrator', 'CampusAdmin', ?, 'admin', 'approved')",
                [u, (process.env.ADMIN_EMAIL || 'admin@example.com').toLowerCase(), hash]);
            console.log(`Default admin created: ${u}`);
        }
    })
    .catch(err => console.error('Database connection failed:', err.message));

// ---------- photo / video evidence goes straight to Supabase Storage ----------
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const BUCKET = process.env.SUPABASE_BUCKET || 'evidence';
const MEDIA_PREFIX = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/`;
const supabase = SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }) : null;
const cleanMedia = m => (Array.isArray(m) ? m : []).slice(0, 4).filter(x => x && typeof x.url === 'string' && x.url.startsWith(MEDIA_PREFIX) && ['photo', 'video'].includes(x.type));

// ---------- auth ----------
const pv = h => sha(String(h)).slice(0, 12); // fingerprint of the password hash: changing the password invalidates old tokens
const signToken = u => jwt.sign({ id: u.id, pv: pv(u.password_hash) }, JWT_SECRET, { expiresIn: '7d' });
async function optionalAuth(req, res, next) {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (token) {
        try {
            const { id, pv: tv } = jwt.verify(token, JWT_SECRET);
            const [rows] = await db.query('SELECT id, id_number, email, full_name, anon_name, role, status, avatar, password_hash FROM users WHERE id = ?', [id]);
            if (rows.length && rows[0].status === 'approved' && tv === pv(rows[0].password_hash)) { const { password_hash, ...u } = rows[0]; req.user = u; }
        } catch (e) { /* invalid token = not logged in */ }
    }
    next();
}
const requireAuth = (req, res, next) => req.user ? next() : E(res, 401, 'Please log in');
const requireRole = (...roles) => (req, res, next) => req.user && roles.includes(req.user.role) ? next() : E(res, 403, 'Not allowed');
// Everything except sign-in, registration and email links requires a login
const OPEN = new Set(['/login', '/register', '/health', '/auth/verify-email', '/auth/resend-verification', '/auth/forgot', '/auth/reset']);
app.use('/api', optionalAuth, (req, res, next) => OPEN.has(req.path) || req.user ? next() : E(res, 401, 'Please log in'));

// ---------- censor, notifications, audit ----------
const BAD_WORDS = ['fuck', 'fucking', 'shit', 'bitch', 'bastard', 'asshole', 'idiot', 'stupid', 'moron', 'tangina', 'putangina', 'gago', 'bobo', 'tanga', 'ulol', 'pakyu', 'leche'];
const BAD_RE = new RegExp('\\b(' + BAD_WORDS.join('|') + ')\\b', 'gi');
async function clean(user, source, text) {
    const hitsSet = new Set();
    const out = String(text).replace(BAD_RE, w => { hitsSet.add(w.toLowerCase()); return '*'.repeat(w.length); });
    for (const w of hitsSet)
        await db.query('INSERT INTO violations (user_id, source, word, excerpt) VALUES (?, ?, ?, ?)', [user.id, source, w, String(text).slice(0, 200)]);
    return out;
}
async function notify(userId, message, link) {
    if (!userId) return;
    message = String(message).slice(0, 250);
    await db.query('INSERT INTO notifications (user_id, message, link) VALUES (?, ?, ?)', [userId, message, link || null]);
    try {
        const [[u]] = await db.query('SELECT email, email_verified, email_notify FROM users WHERE id = ?', [userId]);
        if (u && u.email_verified && u.email_notify)
            await mail.send(u.email, 'UniCore: ' + message.slice(0, 70), `${message}\n\nOpen UniCore: ${BASE_URL}/${link || ''}`);
    } catch (e) { console.error('email failed:', e.message); }
}
async function audit(u, action, entity, entityId, detail) {
    try {
        await db.query('INSERT INTO audit_logs (user_id, actor, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)',
            [u ? u.id : null, u ? `${u.full_name} (${u.role})` : 'system', action, entity || null, entityId || null, String(detail || '').slice(0, 250)]);
    } catch (e) { console.error('audit failed:', e.message); }
}
const ADJ = ['Swift', 'Quiet', 'Brave', 'Clever', 'Sunny', 'Mellow', 'Bright', 'Calm', 'Witty', 'Gentle', 'Bold', 'Lucky'];
const NOUN = ['Falcon', 'Panda', 'Maple', 'Comet', 'Otter', 'Lotus', 'Tiger', 'River', 'Koala', 'Cedar', 'Heron', 'Pixel'];
async function newAnon() {
    for (;;) {
        const n = ADJ[Math.random() * ADJ.length | 0] + NOUN[Math.random() * NOUN.length | 0] + (100 + Math.random() * 900 | 0);
        const [r] = await db.query('SELECT id FROM users WHERE anon_name = ?', [n]);
        if (!r.length) return n;
    }
}
async function makeToken(userId, type, hours) {
    const raw = crypto.randomBytes(32).toString('hex');
    await db.query('DELETE FROM email_tokens WHERE user_id = ? AND type = ?', [userId, type]);
    await db.query('INSERT INTO email_tokens (user_id, type, token_hash, expires_at) VALUES (?, ?, ?, ?)', [userId, type, sha(raw), new Date(Date.now() + hours * 3600e3)]);
    return raw;
}
async function useToken(raw, type) {
    const r = await db.pool.query('DELETE FROM email_tokens WHERE token_hash = $1 AND type = $2 AND expires_at > NOW() RETURNING user_id', [sha(String(raw || '')), type]);
    return r.rows.length ? r.rows[0].user_id : null; // delete + read in one step: a link can only be used once
}
async function sendVerification(u) {
    const link = `${BASE_URL}/email.html?mode=verify&token=${await makeToken(u.id, 'verify', 48)}`;
    return await mail.send(u.email, 'Verify your UniCore email', `Hello ${u.full_name},\n\nConfirm your email address to finish creating your UniCore account:\n${link}\n\nThe link works for 48 hours. After that, an admin must approve your account before you can log in.`, null, true);
}
async function sendReset(u) {
    const link = `${BASE_URL}/email.html?mode=reset&token=${await makeToken(u.id, 'reset', 1)}`;
    await mail.send(u.email, 'Reset your UniCore password', `Hello ${u.full_name},\n\nChoose a new password here:\n${link}\n\nThe link works for 1 hour. If you did not ask for this, ignore this email.`, null, true);
}

// ---------- registration, login, email links ----------
app.post('/api/register', limiter(30, 900000), wrap(async (req, res) => {
    const { id_number, email, full_name, password, role, department } = req.body;
    if ([id_number, email, full_name, password].some(v => typeof v !== 'string' || !v.trim())) return E(res, 400, 'ID number, email, full name and an 8+ character password are required');
    if (password.length < 8) return E(res, 400, 'ID number, email, full name and an 8+ character password are required');
    if (!/^[^@\s]{3,30}$/.test(id_number.trim())) return E(res, 400, 'ID number must be 3 to 30 characters with no spaces or @');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return E(res, 400, 'Enter a valid email address');
    if (!SELF_ROLES.includes(role)) return E(res, 400, 'Choose a valid role');
    try {
        const [r] = await db.query('INSERT INTO users (id_number, email, full_name, department, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
            [id_number.trim(), email.trim().toLowerCase(), full_name.trim(), (department || '').slice(0, 100), await bcrypt.hash(password, 10), role]);
        let sent = false;
        try { sent = await sendVerification({ id: r.insertId, email: email.trim().toLowerCase(), full_name: full_name.trim() }); }
        catch (e) { console.error('verification email failed:', mail.explain(e)); }
        res.status(201).json({ success: true, email_sent: sent, message: sent
            ? 'Account created. Check your email to verify your address; then an admin will approve your account.'
            : 'Account created, but the verification email could not be sent. Ask an administrator to verify your email, or use "Send the verification link again" on the login page later.' });
    } catch (e) {
        if (e.code === '23505') return E(res, 409, /email/.test(e.constraint || e.detail || '') ? 'That email is already registered' : 'That ID number is already registered');
        throw e;
    }
}));

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // so unknown accounts take as long as real ones
app.post('/api/login', limiter(10, 900000, req => String((req.body && req.body.login) || '').toLowerCase().slice(0, 80) + '|' + req.ip), wrap(async (req, res) => {
    const login = String((req.body && req.body.login) || ''), password = String((req.body && req.body.password) || '');
    const [rows] = await db.query('SELECT * FROM users WHERE id_number = ? OR LOWER(email) = LOWER(?) ORDER BY (id_number = ?) DESC LIMIT 1', [login, login, login]);
    const u = rows[0];
    const passOk = await bcrypt.compare(password, u ? u.password_hash : DUMMY_HASH);
    if (!u || !passOk) return E(res, 401, 'Invalid ID number / email or password');
    if (!u.email_verified) return E(res, 403, 'Please verify your email first. Check your inbox for the link.', { code: 'EMAIL_NOT_VERIFIED' });
    if (u.status === 'pending') return E(res, 403, 'Your email is verified. Your account is waiting for admin approval.');
    if (u.status === 'rejected') return E(res, 403, 'Your registration was rejected. Please contact the admin office.');
    if (u.status === 'banned') return E(res, 403, 'This account has been banned');
    res.json({ success: true, token: signToken(u), user: { id: u.id, id_number: u.id_number, anon_name: u.anon_name, full_name: u.full_name, role: u.role, avatar: u.avatar } });
}));

app.post('/api/auth/verify-email', limiter(20, 900000), wrap(async (req, res) => {
    const id = await useToken(req.body.token, 'verify');
    if (!id) return E(res, 400, 'This link is invalid or has expired. Request a new one from the login page.');
    await db.query('UPDATE users SET email_verified = true WHERE id = ?', [id]);
    const [[u]] = await db.query('SELECT id, full_name, id_number, status FROM users WHERE id = ?', [id]);
    if (u.status === 'pending') {
        const [admins] = await db.query("SELECT id FROM users WHERE role = 'admin' AND status = 'approved'");
        await Promise.allSettled(admins.map(a => notify(a.id, `New registration ready for approval: ${u.full_name} (${u.id_number})`, 'admin.html')));
    }
    res.json({ message: 'Email verified. An admin will approve your account soon.' });
}));

app.post('/api/auth/resend-verification', limiter(5, 900000), wrap(async (req, res) => {
    const [rows] = await db.query('SELECT id, email, full_name FROM users WHERE LOWER(email) = LOWER(?) AND email_verified = false', [req.body.email || '']);
    if (rows.length) await sendVerification(rows[0]).catch(e => console.error(e.message));
    res.json({ message: 'If that email is waiting for verification, a new link was sent.' });
}));

app.post('/api/auth/forgot', limiter(5, 900000), wrap(async (req, res) => {
    const [rows] = await db.query("SELECT id, email, full_name FROM users WHERE LOWER(email) = LOWER(?) AND status <> 'banned'", [req.body.email || '']);
    if (rows.length) await sendReset(rows[0]).catch(e => console.error(e.message));
    res.json({ message: 'If that email has an account, a password reset link was sent.' });
}));

app.post('/api/auth/reset', limiter(10, 900000), wrap(async (req, res) => {
    const { token, password } = req.body;
    if (typeof password !== 'string' || password.length < 8) return E(res, 400, 'Password must be 8+ characters');
    const id = await useToken(token, 'reset');
    if (!id) return E(res, 400, 'This link is invalid or has expired. Request a new one.');
    await db.query('UPDATE users SET password_hash = ?, email_verified = true WHERE id = ?', [await bcrypt.hash(password, 10), id]);
    res.json({ message: 'Password changed. You can log in now.' });
}));

// A logged-in user asks for a password-change link to be emailed to them
app.post('/api/auth/request-password-change', limiter(5, 900000, req => req.user.id), wrap(async (req, res) => {
    await sendReset(req.user);
    res.json({ message: `A password change link was sent to ${req.user.email}.` });
}));

app.get('/api/me', (req, res) => res.json({ user: req.user }));
app.get('/api/health', wrap(async (req, res) => {
    await db.query('SELECT 1');
    const out = { db: 'ok' };
    if (isMod(req.user)) Object.assign(out, { mail: mail.configured, storage: !!supabase, base_url: BASE_URL }); // details only for staff
    res.json(out);
}));

// ---------- profile, notifications, messages ----------
app.get('/api/profile', wrap(async (req, res) => {
    const [[p]] = await db.query(`SELECT id, id_number, email, email_verified, email_notify, full_name, anon_name, role, department, bio, avatar, created_at,
        (SELECT COUNT(*) FROM reports WHERE user_id = users.id) AS reports FROM users WHERE id = ?`, [req.user.id]);
    res.json(p);
}));
app.put('/api/profile', wrap(async (req, res) => {
    const { department, bio, avatar, email_notify } = req.body; // full name and ID number are fixed after registration
    await db.query('UPDATE users SET department = ?, bio = ?, avatar = ?, email_notify = ? WHERE id = ?',
        [(department || '').slice(0, 100), (bio || '').slice(0, 255), (avatar || 'c0').slice(0, 8), email_notify !== false, req.user.id]);
    res.json({ message: 'Profile saved' });
}));
app.get('/api/notifications', wrap(async (req, res) => {
    const [items] = await db.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50', [req.user.id]);
    res.json({ items, unread: items.filter(n => !n.is_read).length });
}));
app.post('/api/notifications/read', wrap(async (req, res) => {
    await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
    res.json({ message: 'ok' });
}));
app.get('/api/directory', wrap(async (req, res) => {
    const [rows] = await db.query("SELECT id, full_name, role, avatar FROM users WHERE status = 'approved' AND id <> ? AND full_name ILIKE ? LIMIT 15", [req.user.id, `%${req.query.q || ''}%`]);
    res.json(rows);
}));
app.get('/api/messages', wrap(async (req, res) => {
    const m = req.user.id;
    const [rows] = await db.query(`SELECT u.id, u.full_name, u.role, u.avatar,
        (SELECT body FROM messages x WHERE (x.sender_id = u.id AND x.recipient_id = ?) OR (x.sender_id = ? AND x.recipient_id = u.id) ORDER BY x.id DESC LIMIT 1) AS last_body,
        (SELECT COUNT(*) FROM messages x WHERE x.sender_id = u.id AND x.recipient_id = ? AND x.is_read = 0) AS unread
        FROM users u WHERE u.id IN (SELECT recipient_id FROM messages WHERE sender_id = ? UNION SELECT sender_id FROM messages WHERE recipient_id = ?)`, [m, m, m, m, m]);
    res.json(rows);
}));
app.get('/api/messages/:uid', wrap(async (req, res) => {
    const me = req.user.id, o = req.params.uid;
    const [msgs] = await db.query('SELECT * FROM messages WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?) ORDER BY id', [me, o, o, me]);
    await db.query('UPDATE messages SET is_read = 1 WHERE sender_id = ? AND recipient_id = ?', [o, me]);
    const [[u]] = await db.query('SELECT full_name FROM users WHERE id = ?', [o]);
    res.json({ name: u ? u.full_name : '', messages: msgs });
}));
app.post('/api/messages', limiter(60, 900000, req => req.user.id), wrap(async (req, res) => {
    const { to, body } = req.body;
    if (!body || !body.trim() || Number(to) === req.user.id) return E(res, 400, 'Invalid message');
    const [u] = await db.query("SELECT id FROM users WHERE id = ? AND status = 'approved'", [to]);
    if (!u.length) return E(res, 404, 'Recipient not found');
    await db.query('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)', [req.user.id, to, await clean(req.user, 'message', body.trim().slice(0, 2000))]);
    await notify(to, `New message from ${req.user.full_name}`, 'account.html#msgs');
    res.status(201).json({ message: 'Sent' });
}));

// ---------- departments (replace the old "communities") ----------
app.get('/api/departments', wrap(async (req, res) => {
    const [rows] = await db.query('SELECT d.*, (SELECT full_name FROM users WHERE id = d.head_id) AS head_name FROM departments d ORDER BY d.name');
    res.json(rows);
}));
app.post('/api/departments', requireRole('admin'), wrap(async (req, res) => {
    const { name, description, head_id } = req.body;
    if (!name || !name.trim()) return E(res, 400, 'Name is required');
    try { await db.query('INSERT INTO departments (name, description, head_id) VALUES (?, ?, ?)', [name.trim(), (description || '').slice(0, 255), head_id || null]); }
    catch (e) { if (e.code === '23505') return E(res, 409, 'That department already exists'); throw e; }
    await audit(req.user, 'create', 'department', null, name);
    res.status(201).json({ message: 'Department added' });
}));
app.patch('/api/departments/:id', requireRole('admin'), wrap(async (req, res) => {
    await db.query('UPDATE departments SET head_id = ? WHERE id = ?', [req.body.head_id || null, req.params.id]);
    await audit(req.user, 'update', 'department', +req.params.id, 'head changed');
    res.json({ message: 'Updated' });
}));
app.delete('/api/departments/:id', requireRole('admin'), wrap(async (req, res) => {
    await db.query('DELETE FROM departments WHERE id = ?', [req.params.id]);
    await audit(req.user, 'delete', 'department', +req.params.id, '');
    res.json({ message: 'Deleted' });
}));

// ---------- announcements ----------
app.get('/api/announcements', wrap(async (req, res) => {
    const [rows] = await db.query('SELECT * FROM announcements WHERE expires_at IS NULL OR expires_at > NOW() ORDER BY pinned DESC, id DESC LIMIT 20');
    res.json(rows.map(a => ({ ...a, can_delete: isMod(req.user) || a.user_id === req.user.id })));
}));
app.post('/api/announcements', requireRole(...STAFF), wrap(async (req, res) => {
    const { title, body, pinned, expires_at } = req.body;
    if (!title || !title.trim()) return E(res, 400, 'Title is required');
    const t = await clean(req.user, 'announcement', title.trim().slice(0, 200)), b = await clean(req.user, 'announcement', (body || '').slice(0, 3000));
    await db.query('INSERT INTO announcements (user_id, author, title, body, pinned, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        [req.user.id, `${req.user.full_name} (${req.user.role})`, t, b, !!pinned && isMod(req.user), expires_at || null]);
    await audit(req.user, 'create', 'announcement', null, t);
    res.status(201).json({ message: 'Announcement posted' });
}));
app.delete('/api/announcements/:id', wrap(async (req, res) => {
    const [[a]] = await db.query('SELECT user_id FROM announcements WHERE id = ?', [req.params.id]);
    if (!a) return E(res, 404, 'Not found');
    if (!isMod(req.user) && a.user_id !== req.user.id) return E(res, 403, 'Not allowed');
    await db.query('DELETE FROM announcements WHERE id = ?', [req.params.id]);
    res.json({ message: 'Deleted' });
}));

// ---------- file uploads (signed URLs) ----------
const UPLOAD_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' };
app.post('/api/upload-url', limiter(60, 3600e3, req => req.user.id), wrap(async (req, res) => {
    if (!supabase) return E(res, 500, 'File storage is not configured on the server');
    const { filename = '', content_type = '' } = req.body;
    if (!UPLOAD_EXT[content_type]) return E(res, 400, 'Use a JPG, PNG, WEBP or GIF photo, or an MP4, WEBM or MOV video');
    const objPath = `${crypto.randomUUID()}${UPLOAD_EXT[content_type]}`; // random name: nothing here points back to the uploader
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(objPath);
    if (error) throw error;
    res.json({ signedUrl: data.signedUrl, type: content_type.startsWith('video/') ? 'video' : 'photo', url: MEDIA_PREFIX + objPath });
}));

// ---------- anonymous reports (CRM) ----------
const R_CATS = ['damage', 'safety', 'cleanliness', 'equipment_fault', 'service', 'other'];
const R_PRIO = ['low', 'medium', 'high', 'urgent'];
const R_STAT = ['submitted', 'in_review', 'in_progress', 'resolved', 'dismissed'];
const canHandle = (u, r) => MGR.includes(u.role) || r.assigned_to === u.id || r.asset_manager === u.id;
const RSEL = `SELECT r.id, r.ref, r.title, r.description, r.category, r.priority, r.status, r.asset_id, r.assigned_to, r.created_at, r.updated_at, r.resolved_at,
    a.name AS asset_name, a.code AS asset_code, a.manager_id AS asset_manager, d.name AS department_name, ag.full_name AS assigned_name,
    (r.user_id = ?) AS mine, ru.anon_name AS reporter_alias
    FROM reports r LEFT JOIN assets a ON a.id = r.asset_id LEFT JOIN departments d ON d.id = r.department_id
    LEFT JOIN users ag ON ag.id = r.assigned_to JOIN users ru ON ru.id = r.user_id`;
const rscope = u => MGR.includes(u.role) ? ['1=1', []] : ['faculty', 'staff'].includes(u.role)
    ? ['(r.user_id = ? OR r.assigned_to = ? OR a.manager_id = ?)', [u.id, u.id, u.id]] : ['r.user_id = ?', [u.id]];
// The reporter's real identity is never sent: owners see "You", everyone else sees the anonymous alias.
const rshape = (r, u) => ({ ...r, reporter: r.mine ? 'You' : (r.reporter_alias || 'Anonymous'), can_handle: canHandle(u, r), reporter_alias: undefined, asset_manager: undefined });

app.post('/api/reports', limiter(20, 3600e3, req => req.user.id), wrap(async (req, res) => {
    let { title, description, category, priority, asset_id, media } = req.body;
    if (!title || !title.trim()) return E(res, 400, 'Title is required');
    if (!R_CATS.includes(category)) category = 'other';
    if (!R_PRIO.includes(priority)) priority = 'medium';
    title = await clean(req.user, 'report', title.trim().slice(0, 200));
    description = await clean(req.user, 'report', (description || '').slice(0, 4000));
    let assignee = null, dept = null;
    if (asset_id) {
        const [a] = await db.query('SELECT manager_id, department_id FROM assets WHERE id = ?', [asset_id]);
        if (a.length) {
            dept = a[0].department_id; assignee = a[0].manager_id;
            if (!assignee && dept) { const [d] = await db.query('SELECT head_id FROM departments WHERE id = ?', [dept]); assignee = d[0] && d[0].head_id || null; }
        }
    }
    const [r] = await db.query('INSERT INTO reports (user_id, title, description, category, priority, asset_id, department_id, assigned_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [req.user.id, title, description, category, priority, asset_id || null, dept, assignee]);
    for (const m of cleanMedia(media)) await db.query('INSERT INTO report_media (report_id, type, url) VALUES (?, ?, ?)', [r.insertId, m.type, m.url]);
    await db.query("INSERT INTO report_updates (report_id, kind, message, status_to) VALUES (?, 'system', 'Report submitted', 'submitted')", [r.insertId]);
    const [[row]] = await db.query('SELECT ref FROM reports WHERE id = ?', [r.insertId]);
    await notify(assignee, `New ${priority} report assigned to you: ${title}`, `reports.html?open=${r.insertId}`);
    if (priority === 'urgent') {
        const [mods] = await db.query("SELECT id FROM users WHERE role IN ('admin','custodian') AND status = 'approved' AND id <> ?", [assignee || 0]);
        await Promise.allSettled(mods.map(m => notify(m.id, `URGENT report ${row.ref}: ${title}`, `reports.html?open=${r.insertId}`)));
    }
    res.status(201).json({ id: r.insertId, ref: row.ref, message: 'Report submitted. Your identity stays anonymous.' });
}));

app.get('/api/reports', wrap(async (req, res) => {
    const [sw, sp] = rscope(req.user), q = req.query, w = [sw], p = [req.user.id, ...sp];
    if (R_STAT.includes(q.status)) { w.push('r.status = ?'); p.push(q.status); }
    if (R_CATS.includes(q.category)) { w.push('r.category = ?'); p.push(q.category); }
    if (R_PRIO.includes(q.priority)) { w.push('r.priority = ?'); p.push(q.priority); }
    if (q.assigned === 'me') { w.push('r.assigned_to = ?'); p.push(req.user.id); }
    if (q.mine) { w.push('r.user_id = ?'); p.push(req.user.id); }
    if (q.asset_id) { w.push('r.asset_id = ?'); p.push(q.asset_id); }
    if (q.q) { w.push('(r.title ILIKE ? OR r.description ILIKE ? OR r.ref ILIKE ?)'); const t = `%${q.q}%`; p.push(t, t, t); }
    const [rows] = await db.query(`${RSEL} WHERE ${w.join(' AND ')} ORDER BY r.updated_at DESC LIMIT 300`, p);
    res.json(rows.map(r => rshape(r, req.user)));
}));

app.get('/api/reports/:id', wrap(async (req, res) => {
    const [sw, sp] = rscope(req.user);
    const [[r]] = await db.query(`${RSEL} WHERE r.id = ? AND ${sw}`, [req.user.id, req.params.id, ...sp]);
    if (!r) return E(res, 404, 'Report not found');
    const out = rshape(r, req.user);
    const [media] = await db.query('SELECT type, url FROM report_media WHERE report_id = ?', [r.id]);
    const [ups] = await db.query(`SELECT u.id, u.kind, u.message, u.internal, u.status_to, u.created_at, (u.user_id = ?) AS mine, s.full_name AS staff_name, s.role AS staff_role
        FROM report_updates u LEFT JOIN users s ON s.id = u.user_id AND u.kind = 'staff' WHERE u.report_id = ? ORDER BY u.id`, [req.user.id, r.id]);
    out.media = media;
    out.updates = ups.filter(u => !u.internal || out.can_handle).map(u => ({ id: u.id, kind: u.kind, message: u.message, internal: u.internal, status_to: u.status_to, created_at: u.created_at,
        author: u.kind === 'system' ? 'System' : u.kind === 'reporter' ? (u.mine ? 'You' : 'Anonymous reporter') : `${u.staff_name || 'Staff'} (${u.staff_role || 'staff'})` }));
    res.json(out);
}));

app.post('/api/reports/:id/updates', wrap(async (req, res) => {
    const [sw, sp] = rscope(req.user);
    const [[r]] = await db.query(`${RSEL} WHERE r.id = ? AND ${sw}`, [req.user.id, req.params.id, ...sp]);
    if (!r) return E(res, 404, 'Report not found');
    const msg = (req.body.message || '').trim();
    if (!msg) return E(res, 400, 'Write a message first');
    const handler = canHandle(req.user, r), internal = handler && !!req.body.internal;
    const text = await clean(req.user, 'report reply', msg.slice(0, 3000));
    await db.query('INSERT INTO report_updates (report_id, user_id, kind, message, internal) VALUES (?, ?, ?, ?, ?)', [r.id, req.user.id, handler ? 'staff' : 'reporter', text, internal]);
    await db.query('UPDATE reports SET updated_at = NOW() WHERE id = ?', [r.id]);
    if (handler && !internal) { const [[o]] = await db.query('SELECT user_id FROM reports WHERE id = ?', [r.id]); await notify(o.user_id, `New update on your report ${r.ref}`, `reports.html?open=${r.id}`); }
    else if (!handler) await notify(r.assigned_to, `The reporter replied on ${r.ref}`, `reports.html?open=${r.id}`);
    res.status(201).json({ message: 'Posted' });
}));

app.patch('/api/reports/:id', wrap(async (req, res) => {
    const [sw, sp] = rscope(req.user);
    const [[r]] = await db.query(`${RSEL} WHERE r.id = ? AND ${sw}`, [req.user.id, req.params.id, ...sp]);
    if (!r) return E(res, 404, 'Report not found');
    if (!canHandle(req.user, r)) return E(res, 403, 'Only the assigned staff or an admin can update this report');
    const { status, priority, assigned_to } = req.body, [[o]] = await db.query('SELECT user_id FROM reports WHERE id = ?', [r.id]);
    if (assigned_to && MGR.includes(req.user.role)) {
        const [okH] = await db.query("SELECT id FROM users WHERE id = ? AND status = 'approved' AND role IN ('faculty','staff','custodian','moderator','admin')", [assigned_to]);
        if (!okH.length) return E(res, 400, 'Choose a staff member as the handler');
    }
    if (status !== undefined) {
        if (!R_STAT.includes(status)) return E(res, 400, 'Invalid status');
        await db.query('UPDATE reports SET status = ?, resolved_at = ? WHERE id = ?', [status, ['resolved', 'dismissed'].includes(status) ? new Date() : null, r.id]);
        await db.query("INSERT INTO report_updates (report_id, user_id, kind, message, status_to) VALUES (?, ?, 'system', ?, ?)", [r.id, req.user.id, `Status changed to ${status.replace('_', ' ')}`, status]);
        await notify(o.user_id, `Your report ${r.ref} is now ${status.replace('_', ' ')}`, `reports.html?open=${r.id}`);
        await audit(req.user, 'status', 'report', r.id, `${r.ref} -> ${status}`);
    }
    if (priority !== undefined && R_PRIO.includes(priority)) {
        await db.query('UPDATE reports SET priority = ? WHERE id = ?', [priority, r.id]);
        await db.query("INSERT INTO report_updates (report_id, user_id, kind, message, internal) VALUES (?, ?, 'system', ?, true)", [r.id, req.user.id, `Priority set to ${priority}`]);
    }
    if (assigned_to !== undefined && MGR.includes(req.user.role)) {
        await db.query('UPDATE reports SET assigned_to = ? WHERE id = ?', [assigned_to || null, r.id]);
        await db.query("INSERT INTO report_updates (report_id, user_id, kind, message, internal) VALUES (?, ?, 'system', ?, true)", [r.id, req.user.id, assigned_to ? 'Assigned to a new handler' : 'Unassigned']);
        await notify(assigned_to, `A report was assigned to you: ${r.title}`, `reports.html?open=${r.id}`);
        await audit(req.user, 'assign', 'report', r.id, r.ref);
    }
    await db.query('UPDATE reports SET updated_at = NOW() WHERE id = ?', [r.id]);
    res.json({ message: 'Updated' });
}));

app.delete('/api/reports/:id', requireRole('admin'), wrap(async (req, res) => {
    const [media] = await db.query('SELECT url FROM report_media WHERE report_id = ?', [req.params.id]);
    await db.query('DELETE FROM reports WHERE id = ?', [req.params.id]);
    if (supabase && media.length) await supabase.storage.from(BUCKET).remove(media.map(m => m.url.replace(MEDIA_PREFIX, '')));
    await audit(req.user, 'delete', 'report', +req.params.id, '');
    res.json({ message: 'Report deleted' });
}));

// ---------- admin ----------
app.get('/api/admin/stats', requireRole('admin', 'moderator', 'custodian'), wrap(async (req, res) => {
    const [[s]] = await db.query(`SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM users WHERE status = 'pending' AND email_verified) AS pending,
        (SELECT COUNT(*) FROM users WHERE status = 'banned') AS banned,
        (SELECT COUNT(*) FROM reports WHERE status NOT IN ('resolved','dismissed')) AS open_reports,
        (SELECT COUNT(*) FROM reports WHERE status NOT IN ('resolved','dismissed') AND priority = 'urgent') AS urgent_reports,
        (SELECT COUNT(*) FROM violations WHERE status = 'open') AS violations,
        (SELECT COUNT(*) FROM assets) AS assets`);
    res.json(s);
}));
app.get('/api/admin/users', requireRole('admin', 'moderator'), wrap(async (req, res) => {
    const [rows] = await db.query(`SELECT id, id_number, email, email_verified, full_name, anon_name, role, status, department, created_at FROM users
        ORDER BY (status = 'pending' AND email_verified) DESC, id DESC`);
    res.json(rows);
}));
app.patch('/api/admin/users/:id', requireRole('admin', 'moderator'), wrap(async (req, res) => {
    const { role, status, email_verified } = req.body;
    const [rows] = await db.query('SELECT id, role, anon_name, email_verified FROM users WHERE id = ?', [req.params.id]);
    if (!rows.length) return E(res, 404, 'User not found');
    if (Number(req.params.id) === req.user.id) return E(res, 400, "You can't change your own account here");
    if (rows[0].role === 'admin' && req.user.role !== 'admin') return E(res, 403, 'Not allowed');
    if (email_verified === true && !rows[0].email_verified) {
        await db.query('UPDATE users SET email_verified = true WHERE id = ?', [req.params.id]);
        rows[0].email_verified = true;
        await audit(req.user, 'verify_email', 'user', +req.params.id, 'email marked verified by staff');
    }
    if (role !== undefined) {
        if (req.user.role !== 'admin') return E(res, 403, 'Only admins can change roles');
        if (!ALL_ROLES.includes(role)) return E(res, 400, 'Invalid role');
        await db.query('UPDATE users SET role = ? WHERE id = ?', [role, req.params.id]);
        await audit(req.user, 'role', 'user', +req.params.id, role);
    }
    if (status !== undefined) {
        if (!['pending', 'approved', 'rejected', 'banned'].includes(status)) return E(res, 400, 'Invalid status');
        if (status === 'approved') {
            if (!rows[0].email_verified) return E(res, 400, 'This user has not verified their email yet');
            if (!rows[0].anon_name) await db.query('UPDATE users SET anon_name = ? WHERE id = ?', [await newAnon(), req.params.id]);
        }
        await db.query('UPDATE users SET status = ? WHERE id = ?', [status, req.params.id]);
        await audit(req.user, 'status', 'user', +req.params.id, status);
        if (status === 'approved') await notify(+req.params.id, 'Your UniCore account was approved. You can log in now.', 'login.html');
    }
    res.json({ message: 'User updated' });
}));
app.post('/api/admin/users/:id/send-reset', requireRole('admin'), wrap(async (req, res) => {
    const [[u]] = await db.query('SELECT id, email, full_name FROM users WHERE id = ?', [req.params.id]);
    if (!u) return E(res, 404, 'User not found');
    await sendReset(u);
    await audit(req.user, 'send-reset', 'user', u.id, '');
    res.json({ message: `Password reset link sent to ${u.email}` });
}));
app.get('/api/admin/violations', requireRole('admin', 'moderator'), wrap(async (req, res) => {
    const [rows] = await db.query(`SELECT v.*, u.id_number, u.full_name, u.anon_name, u.role, u.status AS user_status,
        (SELECT COUNT(*) FROM violations x WHERE x.user_id = v.user_id) AS total
        FROM violations v JOIN users u ON u.id = v.user_id WHERE v.status = 'open' ORDER BY v.id DESC LIMIT 100`);
    res.json(rows);
}));
app.patch('/api/admin/violations/:id', requireRole('admin', 'moderator'), wrap(async (req, res) => {
    const [[v]] = await db.query('SELECT * FROM violations WHERE id = ?', [req.params.id]);
    if (!v) return E(res, 404, 'Not found');
    const pen = req.body.status === 'penalized';
    await db.query('UPDATE violations SET status = ?, note = ? WHERE id = ?', [pen ? 'penalized' : 'dismissed', (req.body.note || '').slice(0, 255), v.id]);
    if (pen) {
        await notify(v.user_id, `Penalty notice: ${req.body.note || 'Disrespectful language'}`, 'account.html');
        if (req.body.ban) await db.query("UPDATE users SET status = 'banned' WHERE id = ? AND role <> 'admin'", [v.user_id]);
        await audit(req.user, 'penalize', 'user', v.user_id, req.body.note || '');
    }
    res.json({ message: 'Updated' });
}));
app.get('/api/admin/audit', requireRole('admin', 'moderator'), wrap(async (req, res) => {
    const [rows] = await db.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200');
    res.json(rows);
}));
const csv = rows => {
    if (!rows.length) return 'no data\n';
    const cols = Object.keys(rows[0]);
    // a cell that starts with = + - @ would run as a formula in Excel: prefix it with an apostrophe
    const q = v => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
    return [cols.join(','), ...rows.map(r => cols.map(c => q(r[c] instanceof Date ? r[c].toISOString() : r[c])).join(','))].join('\n') + '\n';
};
app.post('/api/admin/mail-test', requireRole('admin'), limiter(6, 900000, req => req.user.id), wrap(async (req, res) => {
    const info = { smtp_host: process.env.SMTP_HOST || '', smtp_port: process.env.SMTP_PORT || '587', user_set: !!process.env.SMTP_USER, pass_set: !!process.env.SMTP_PASS,
        mail_from: process.env.MAIL_FROM || process.env.SMTP_USER || '', base_url: BASE_URL };
    res.json({ ...info, to: req.user.email, ...(await mail.test(req.user.email)) });
}));
app.get('/api/admin/export/:what', requireRole('admin', 'moderator', 'custodian'), wrap(async (req, res) => {
    const Q = {
        assets: 'SELECT a.code, a.name, a.type, a.status, a.location, d.name AS department, a.next_maintenance FROM assets a LEFT JOIN departments d ON d.id = a.department_id ORDER BY a.code',
        reports: 'SELECT r.ref, r.title, r.category, r.priority, r.status, a.name AS asset, r.created_at, r.resolved_at FROM reports r LEFT JOIN assets a ON a.id = r.asset_id ORDER BY r.id',   // no reporter identity
        loans: 'SELECT l.code, a.name AS asset, u.full_name AS borrower, u.id_number, l.status, l.due_date, l.issued_at, l.returned_at FROM loans l JOIN assets a ON a.id = l.asset_id JOIN users u ON u.id = l.user_id ORDER BY l.id',
        bookings: 'SELECT b.code, a.name AS asset, u.full_name AS booked_by, b.start_time, b.end_time, b.status, b.checked_in_at FROM bookings b JOIN assets a ON a.id = b.asset_id JOIN users u ON u.id = b.user_id ORDER BY b.id',
        users: 'SELECT id_number, email, full_name, role, status, department, created_at FROM users ORDER BY id'
    };
    if (!Q[req.params.what]) return E(res, 404, 'Unknown export');
    if (req.params.what === 'users' && req.user.role !== 'admin') return E(res, 403, 'Not allowed');
    const [rows] = await db.query(Q[req.params.what]);
    await audit(req.user, 'export', req.params.what, null, `${rows.length} rows`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.what}.csv"`);
    res.send(csv(rows));
}));

// ---------- assets, loans, bookings, QR codes, supplies, feedback ----------
const IMG_EXT = /\.(png|jpe?g|webp|gif|avif)(\?[^\s"'<>]*)?$/i;
const IMG_HOSTS = /^https:\/\/(images\.unsplash\.com|images\.pexels\.com|upload\.wikimedia\.org|cdn\.pixabay\.com)\//i;
// accepted: our own storage upload, a picture bundled in /public/img, or an https image link from the web
const cleanImage = u => {
    if (typeof u !== 'string') return null;
    u = u.trim();
    if (!u || u.length > 400) return null;
    if (u.startsWith(MEDIA_PREFIX) && /\.(png|jpe?g|webp|gif|avif)$/i.test(u)) return u;
    if (/^img\/[a-z0-9_\-]+\.(svg|jpe?g|png|webp)$/i.test(u)) return u;
    if (/^https:\/\/[^\s"'<>]+$/i.test(u) && (IMG_EXT.test(u) || IMG_HOSTS.test(u))) return u;
    return null;
};
require('./campus')({ app, db, requireRole, clean, notify, audit, wrap, E, BASE_URL, MGR, STAFF, isMod, cleanImage });

if (require.main === module) app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Links in QR codes and emails use: ${BASE_URL}`);
    if (!mail.configured) console.log('Email is not configured (SMTP_*): verification/reset links will be printed here instead.');
});

module.exports = app; // Vercel runs the exported Express app