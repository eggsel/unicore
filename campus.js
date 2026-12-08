// Assets, QR proofs (borrow / return / avail), supplies, maintenance, feedback, clearance, alerts
const QR = require('qrcode');
const crypto = require('crypto');

module.exports = ({ app, db, requireRole, clean, notify, audit, wrap, E, BASE_URL, MGR, STAFF, isMod, cleanImage }) => {
    const STATUSES = ['Available', 'Reserved', 'Checked-Out', 'Pending', 'Under Maintenance', 'Decommissioned'];
    const TYPES = ['equipment', 'lab', 'room', 'facility', 'service'];
    const BOOKABLE = ['room', 'lab', 'facility', 'service'];
    const PREFIX = { equipment: 'EQ', lab: 'LB', room: 'RM', facility: 'FC', service: 'SV' };
    const isMgr = (u, a) => MGR.includes(u.role) || a.manager_id === u.id;
    const getAsset = async id => (await db.query('SELECT * FROM assets WHERE id = ?', [id]))[0][0];
    const dq = async (sql, p) => (await db.query(sql, p))[0];
    const APP_TZ = process.env.APP_TZ || 'Asia/Manila'; // times inside notifications are written in this time zone
    const fmtTime = t => new Date(t).toLocaleString('en-PH', { timeZone: APP_TZ, dateStyle: 'medium', timeStyle: 'short' });
    const CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,28}$/;
    const BAD_IMG = 'That photo link is not valid. Upload a JPG, PNG, WEBP or GIF, or paste an https:// link that ends in .jpg, .png or .webp.';

    // ---- Units: equipment, labs and rooms can have many identical units (10 microscopes, 5 computer labs, 12 classrooms).
    //      Equipment: every loan holds one unit.  Labs / rooms: every booking holds one unit for its time slot. ----
    const MULTI = ['equipment', 'lab', 'room'];
    const bookedNowSql = `(SELECT COUNT(*) FROM bookings b WHERE b.asset_id = a.id AND b.status IN ('pending','approved','checked_in') AND b.start_time <= NOW() AND b.end_time > NOW())`;
    // most bookings that overlap at one moment inside [from, to): a new booking fits only if this is below the quantity
    const peakInSlot = async (q, id, from, to) => (await q(`SELECT COALESCE(MAX(c), 0)::int AS n FROM (
        SELECT (SELECT COUNT(*) FROM bookings o WHERE o.asset_id = ? AND o.status IN ('pending','approved','checked_in') AND o.start_time <= p.t AND o.end_time > p.t) AS c
        FROM (SELECT CAST(? AS timestamptz) AS t UNION SELECT start_time FROM bookings WHERE asset_id = ? AND status IN ('pending','approved','checked_in') AND start_time > ? AND start_time < ?) p) x`,
        [id, from, id, from, to]))[0].n;
    // highest number of upcoming bookings that overlap at the same moment (the quantity cannot go below this)
    const peakFuture = async id => (await dq(`SELECT COALESCE(MAX(c), 0)::int AS n FROM (
        SELECT (SELECT COUNT(*) FROM bookings o WHERE o.asset_id = b.asset_id AND o.status IN ('pending','approved','checked_in') AND o.start_time <= b.start_time AND o.end_time > b.start_time) AS c
        FROM bookings b WHERE b.asset_id = ? AND b.status IN ('pending','approved','checked_in') AND b.end_time > NOW()) t`, [id]))[0].n;
    const inUseSql = `(SELECT COUNT(*) FROM loans l WHERE l.asset_id = a.id AND l.status IN ('requested','checked_out'))`;
    const outSql = `(SELECT COUNT(*) FROM loans l WHERE l.asset_id = a.id AND l.status = 'checked_out')`;
    // When is every unit of a room / lab free again? null when at least one unit is free right now.
    // Only the end of a booking can free a unit, so the answer is "now" or the first booking end after which a unit is open.
    function nextFree(bookings, qty) {
        const now = Date.now(), list = (bookings || []).map(b => [new Date(b.start_time).getTime(), new Date(b.end_time).getTime()]);
        const busy = t => list.filter(([s, e]) => s <= t && e > t).length;
        if (busy(now) < qty) return null;
        for (const t of list.map(x => x[1]).filter(e => e > now).sort((x, y) => x - y)) if (busy(t) < qty) return new Date(t).toISOString();
        return null;
    }
    async function withFreeAt(rows) {
        const ids = rows.filter(r => BOOKABLE.includes(r.type) && !['Under Maintenance', 'Decommissioned'].includes(r.status)).map(r => r.id);
        if (!ids.length) return rows;
        const live = await dq("SELECT asset_id, start_time, end_time FROM bookings WHERE asset_id = ANY(?) AND status IN ('pending','approved','checked_in') AND end_time > NOW()", [ids]);
        return rows.map(r => ids.includes(r.id) ? { ...r, free_at: nextFree(live.filter(b => b.asset_id === r.id), r.quantity || 1) } : r);
    }
    const withUnits = r => {
        const q = r.quantity || 1, blocked = ['Under Maintenance', 'Decommissioned'].includes(r.status);
        const used = r.type === 'equipment' ? (r.in_use || 0) : (r.booked_now || 0); // labs / rooms: bookings happening right now
        return { ...r, quantity: q, available_units: MULTI.includes(r.type) ? (blocked ? 0 : Math.max(0, q - used)) : null };
    };
    const countInUse = async id => (await db.query("SELECT COUNT(*) AS n FROM loans WHERE asset_id = ? AND status IN ('requested','checked_out')", [id]))[0][0].n;
    // Keep assets.status in step with the loans: units left -> Available, none left -> Reserved (waiting) or Checked-Out.
    // Maintenance / decommissioned / pending are set by people and never overwritten here.
    async function syncStatus(id, q = dq) {
        const [a] = await q('SELECT status, quantity FROM assets WHERE id = ?', [id]);
        if (!a || ['Under Maintenance', 'Decommissioned', 'Pending'].includes(a.status)) return;
        const [c] = await q("SELECT COUNT(*) FILTER (WHERE status = 'requested')::int AS r, COUNT(*) FILTER (WHERE status = 'checked_out')::int AS o FROM loans WHERE asset_id = ?", [id]);
        const left = a.quantity - c.r - c.o, st = left > 0 ? 'Available' : (c.o > 0 ? 'Checked-Out' : 'Reserved');
        if (st !== a.status) await q('UPDATE assets SET status = ?, updated_at = NOW() WHERE id = ?', [st, id]);
    }
    // One request at a time per asset: stops two people grabbing the last unit or the same time slot.
    async function withAssetLock(assetId, fn) {
        const client = await db.pool.connect();
        const q = async (sql, p = []) => { let i = 0; return (await client.query(sql.replace(/\?/g, () => '$' + (++i)), p)).rows; };
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(1001, $1)', [assetId]);
            const out = await fn(q);
            await client.query('COMMIT');
            return out;
        } catch (e) { try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ } throw e; }
        finally { client.release(); }
    }

    // ---- QR helpers: asset QR = asset ID label; loan/booking QR = proof of borrowing, returning, availing ----
    const scanUrl = (code, act) => `${BASE_URL}/scan.html?c=${encodeURIComponent(code)}${act ? '&do=' + act : ''}`;
    const qrPayload = async (code, act) => ({ code, url: scanUrl(code, act), svg: await QR.toString(scanUrl(code, act), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
    const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    async function newCode(prefix, table) {
        for (;;) {
            const c = prefix + '-' + Array.from(crypto.randomBytes(8), b => ALPHA[b % ALPHA.length]).join('');
            const [r] = await db.query(`SELECT id FROM ${table} WHERE code = ?`, [c]);
            if (!r.length) return c;
        }
    }
    async function nextAssetCode(type) {
        const p = PREFIX[type] || 'AS';
        const [rows] = await db.query('SELECT code FROM assets WHERE code LIKE ?', [p + '-%']);
        const max = rows.reduce((m, r) => Math.max(m, parseInt(r.code.slice(p.length + 1), 10) || 0), 0);
        return `${p}-${String(max + 1).padStart(4, '0')}`;
    }

    // ---- Assets (live list, add / edit / remove) ----
    app.get('/api/assets', wrap(async (req, res) => {
        const [rows] = await db.query(`SELECT a.*, d.name AS department_name, (SELECT full_name FROM users WHERE id = a.manager_id) AS manager_name,
            (SELECT ROUND(AVG(stars),1) FROM feedback f WHERE f.asset_id = a.id) AS avg_rating,
            (SELECT COUNT(*) FROM feedback f WHERE f.asset_id = a.id) AS rating_count,
            (a.next_maintenance IS NOT NULL AND a.next_maintenance <= (CURRENT_DATE + 7) AND a.status <> 'Decommissioned') AS maintenance_due,
            (SELECT COUNT(*) FROM reports r WHERE r.asset_id = a.id AND r.status NOT IN ('resolved','dismissed')) AS open_reports,
            ${inUseSql} AS in_use, ${outSql} AS out_units, ${bookedNowSql} AS booked_now
            FROM assets a LEFT JOIN departments d ON d.id = a.department_id ORDER BY a.type, a.name`);
        res.json(await withFreeAt(rows.map(withUnits)));
    }));
    app.get('/api/assets/next-code', requireRole(...MGR), wrap(async (req, res) => res.json({ code: await nextAssetCode(req.query.type) })));
    app.post('/api/assets', requireRole('admin', 'custodian'), wrap(async (req, res) => {
        const b = req.body, type = TYPES.includes(b.type) ? b.type : 'equipment';
        if (!b.name || !String(b.name).trim()) return E(res, 400, 'Name is required');
        const status = STATUSES.includes(b.status) ? b.status : 'Available';
        const qty = MULTI.includes(type) ? (b.quantity === undefined || b.quantity === '' ? 1 : parseInt(b.quantity, 10)) : 1;
        if (!(qty >= 1 && qty <= 9999)) return E(res, 400, 'Quantity must be a whole number from 1 to 9999');
        let bd = null; // standard borrow duration in days (a book: 7, a microscope: 1). Empty = the borrower picks a return date.
        if (type === 'equipment' && b.borrow_days !== undefined && b.borrow_days !== null && b.borrow_days !== '') {
            bd = parseInt(b.borrow_days, 10);
            if (!(bd >= 1 && bd <= 365)) return E(res, 400, 'Borrow duration must be from 1 to 365 days');
        }
        let image = null;
        if (b.image_url) { image = cleanImage(b.image_url); if (!image) return E(res, 400, BAD_IMG); }
        let code = b.code && String(b.code).trim().toUpperCase();
        if (code) {
            if (!CODE_RE.test(code) || /^(LN|BK)-/.test(code)) return E(res, 400, 'IDs use letters, numbers and dashes only, and cannot start with LN- or BK-');
        } else code = await nextAssetCode(type);
        const [dup] = await db.query('SELECT id FROM assets WHERE code = ?', [code]);
        if (dup.length) return E(res, 409, `The ID ${code} is already used`);
        const [r] = await db.query('INSERT INTO assets (code, name, type, location, status, department_id, manager_id, maintenance_interval_days, next_maintenance, image_url, quantity, borrow_days) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
            [code, String(b.name).trim().slice(0, 120), type, (b.location || '').slice(0, 120), status, b.department_id || null, b.manager_id || null, b.maintenance_interval_days || null, b.next_maintenance || null, image, qty, bd]);
        await notify(b.manager_id, `You were assigned to manage ${b.name}`, 'index.html');
        await audit(req.user, 'create', 'asset', r.insertId, `${code} ${b.name} x${qty}`);
        res.status(201).json({ id: r.insertId, code });
    }));
    // Admins, custodians and moderators can edit everything; the asset's own manager can only change its status.
    app.patch('/api/assets/:id', wrap(async (req, res) => {
        const a = await getAsset(req.params.id);
        if (!a) return E(res, 404, 'Not found');
        const full = MGR.includes(req.user.role), own = a.manager_id === req.user.id;
        if (!full && !own) return E(res, 403, 'Not allowed');
        const allowed = full ? ['status', 'name', 'type', 'code', 'location', 'department_id', 'manager_id', 'next_maintenance', 'maintenance_interval_days', 'image_url', 'quantity', 'borrow_days'] : ['status'];
        const u = {};
        for (const k of allowed) if (req.body[k] !== undefined) u[k] = req.body[k] === '' ? null : req.body[k];
        if (!Object.keys(u).length) return E(res, 400, 'Nothing to update');
        if ('status' in u && !STATUSES.includes(u.status)) return E(res, 400, 'Invalid status');
        if ('name' in u) { if (!u.name || !String(u.name).trim()) return E(res, 400, 'Name is required'); u.name = String(u.name).trim().slice(0, 120); }
        if ('location' in u && u.location) u.location = String(u.location).slice(0, 120);
        if ('image_url' in u && u.image_url !== null) { u.image_url = cleanImage(u.image_url); if (!u.image_url) return E(res, 400, BAD_IMG); }
        if ('code' in u) {
            if (req.user.role !== 'admin') return E(res, 403, 'Only admins can change an asset ID');
            u.code = String(u.code || '').trim().toUpperCase();
            if (!CODE_RE.test(u.code) || /^(LN|BK)-/.test(u.code)) return E(res, 400, 'IDs use letters, numbers and dashes only, and cannot start with LN- or BK-');
            if (u.code !== a.code && (await db.query('SELECT id FROM assets WHERE code = ?', [u.code]))[0].length) return E(res, 409, `The ID ${u.code} is already used`);
        }
        if ('type' in u && !TYPES.includes(u.type)) return E(res, 400, 'Invalid type');
        const used = await countInUse(a.id), type = u.type || a.type;
        if (!MULTI.includes(type)) { if (a.type === 'equipment' && used) return E(res, 400, 'This item has open loans. Close them before changing its type.'); if ('type' in u || 'quantity' in u) u.quantity = 1; }
        else if ('quantity' in u || 'type' in u) {
            const n = u.quantity === undefined || u.quantity === null ? a.quantity : parseInt(u.quantity, 10);
            if (!(n >= 1 && n <= 9999)) return E(res, 400, 'Quantity must be a whole number from 1 to 9999');
            const need = type === 'equipment' ? used : await peakFuture(a.id);
            if (n < need) return E(res, 400, `${need} unit(s) are reserved, borrowed or booked at the same time. Quantity cannot go below that.`);
            u.quantity = n;
        }
        if ('borrow_days' in u && u.borrow_days !== null) {
            u.borrow_days = parseInt(u.borrow_days, 10);
            if (!(u.borrow_days >= 1 && u.borrow_days <= 365)) return E(res, 400, 'Borrow duration must be from 1 to 365 days');
        }
        if (type !== 'equipment' && ('type' in u || 'borrow_days' in u)) u.borrow_days = null; // only borrowable items have one
        const keys = Object.keys(u);
        await db.query(`UPDATE assets SET ${keys.map(k => k + ' = ?').join(', ')}, updated_at = NOW() WHERE id = ?`, [...keys.map(k => u[k]), a.id]);
        if (type === 'equipment' && 'quantity' in u && !('status' in u)) await syncStatus(a.id);
        if (u.manager_id && +u.manager_id !== a.manager_id) await notify(u.manager_id, `You were assigned to manage ${u.name || a.name}`, 'index.html');
        await audit(req.user, 'update', 'asset', a.id, `${a.code}: ${keys.map(k => `${k}=${String(u[k]).slice(0, 40)}`).join(', ')}`);
        res.json({ message: 'Updated' });
    }));
    app.delete('/api/assets/:id', requireRole('admin'), wrap(async (req, res) => {
        const a = await getAsset(req.params.id);
        if (!a) return E(res, 404, 'Not found');
        if (await countInUse(a.id)) return E(res, 400, 'This item has open loan requests or is checked out. Resolve them first.');
        await db.query('DELETE FROM assets WHERE id = ?', [a.id]);
        await audit(req.user, 'delete', 'asset', a.id, `${a.code} ${a.name}`);
        res.json({ message: `${a.name} removed` });
    }));
    app.get('/api/assets/qr', requireRole(...MGR), wrap(async (req, res) => {
        const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
        const [rows] = ids.length ? await db.query('SELECT id, code, name, type, location FROM assets WHERE id = ANY(?) ORDER BY code', [ids]) : await db.query('SELECT id, code, name, type, location FROM assets ORDER BY code');
        res.json(await Promise.all(rows.map(async r => ({ ...r, ...(await qrPayload(r.code)) }))));
    }));
    app.get('/api/assets/:id/qr', wrap(async (req, res) => {
        const a = await getAsset(req.params.id);
        if (!a) return E(res, 404, 'Not found');
        if (!isMgr(req.user, a)) return E(res, 403, 'Not allowed');
        res.json({ ...(await qrPayload(a.code)), title: a.name, subtitle: a.location, kind: 'asset' });
    }));

    // ---- Recent activity feed for the front page (anonymous: feedback shows the alias only) ----
    app.get('/api/activity', wrap(async (req, res) => {
        const [rows] = await db.query(`
            (SELECT 'feedback' AS kind, f.created_at AS at, u.anon_name AS who, u.avatar, a.id AS asset_id, a.name AS title, a.type, a.image_url, f.stars, f.comment AS text
               FROM feedback f JOIN users u ON u.id = f.user_id JOIN assets a ON a.id = f.asset_id ORDER BY f.created_at DESC LIMIT 6)
            UNION ALL
            (SELECT 'asset', a.created_at, NULL, NULL, a.id, a.name, a.type, a.image_url, NULL::smallint, a.location FROM assets a ORDER BY a.created_at DESC LIMIT 4)
            UNION ALL
            (SELECT 'announcement', n.created_at, n.author, NULL, NULL, n.title, NULL, NULL, NULL::smallint, n.body FROM announcements n WHERE n.expires_at IS NULL OR n.expires_at > NOW() ORDER BY n.created_at DESC LIMIT 3)
            ORDER BY at DESC LIMIT 9`);
        res.json(rows);
    }));

    // ---- Loans: request -> issue (scan) -> return (scan). Not anonymous. One loan = one unit. ----
    async function loanAction(user, loan, action, reason) {
        const a = await getAsset(loan.asset_id), mgr = isMgr(user, a);
        const T = {
            issue: { mgr: true, from: 'requested', status: 'checked_out', set: 'issued_at = NOW(), handler_id = ?' },
            reject: { mgr: true, from: 'requested', status: 'rejected', set: 'reject_reason = ?' },
            return: { mgr: true, from: 'checked_out', status: 'returned', set: 'returned_at = NOW(), returned_by = ?' },
            cancel: { from: 'requested', status: 'cancelled' },
            undo: { mgr: true, from: 'returned', status: 'checked_out', set: 'returned_at = NULL, returned_by = NULL' } // a return scanned by mistake
        }[action];
        if (!T || loan.status !== T.from) return { error: 'That action is not available for this loan', code: 400 };
        if (T.mgr ? !mgr : !(loan.user_id === user.id || mgr)) return { error: 'Not allowed', code: 403 };
        let why = '';
        if (action === 'reject') { why = String(reason || '').trim().slice(0, 200); if (why.length < 3) return { error: 'Please write a reason for rejecting this request', code: 400 }; }
        if (action === 'undo') {
            if (!loan.returned_at || Date.now() - new Date(loan.returned_at).getTime() > 15 * 60 * 1000) return { error: 'A return can only be undone within 15 minutes', code: 400 };
            if (await countInUse(a.id) >= a.quantity) return { error: 'That unit was already given to someone else', code: 409 };
        }
        const [r] = await db.query(`UPDATE loans SET status = ?${T.set ? ', ' + T.set : ''} WHERE id = ? AND status = ?`, [T.status, ...(action === 'reject' ? [why] : T.set && T.set.includes('?') ? [user.id] : []), loan.id, T.from]);
        if (!r.affectedRows) return { error: 'This request was already updated. Refresh and try again.', code: 409 };
        await syncStatus(a.id);
        if (loan.user_id !== user.id) await notify(loan.user_id, (action === 'reject' ? `${a.name}: request rejected. Reason: ${why}` : `${a.name}: ${T.status.replace('_', ' ')}`).slice(0, 250), 'requests.html');
        await audit(user, action, 'loan', loan.id, `${loan.code} ${a.name}${why ? ' | ' + why : ''}`.slice(0, 245));
        return { message: { issue: 'Item issued. Proof recorded.', reject: 'Request rejected', return: 'Returned. The loan is finished and the proof is recorded.', cancel: 'Request cancelled', undo: 'Return undone. The item is marked as borrowed again.' }[action] };
    }
    app.post('/api/loans', wrap(async (req, res) => {
        const a = await getAsset(req.body.asset_id);
        if (!a || a.type !== 'equipment' || a.status !== 'Available') return E(res, 400, 'This item is not available');
        let due = String(req.body.due_date || '');
        if (a.borrow_days) { // fixed borrow duration (e.g. a book: 7 days): the due date is worked out here, not chosen
            const today = new Date().toLocaleDateString('en-CA', { timeZone: APP_TZ }); // YYYY-MM-DD in the campus time zone
            due = new Date(new Date(today + 'T00:00:00Z').getTime() + a.borrow_days * 864e5).toISOString().slice(0, 10);
        } else {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || isNaN(new Date(due))) return E(res, 400, 'A valid return date is required');
            if (due < new Date(Date.now() - 864e5).toISOString().slice(0, 10)) return E(res, 400, 'The return date cannot be in the past');
        }
        const [od] = await db.query("SELECT id FROM loans WHERE user_id = ? AND status = 'checked_out' AND due_date < CURRENT_DATE", [req.user.id]);
        if (od.length) return E(res, 400, 'You have overdue equipment. Please return it before borrowing again.');
        const [mine] = await db.query("SELECT id FROM loans WHERE user_id = ? AND asset_id = ? AND status IN ('requested','checked_out')", [req.user.id, a.id]);
        if (mine.length) return E(res, 400, 'You already have a request or loan for this item.');
        const code = await newCode('LN', 'loans');
        const out = await withAssetLock(a.id, async q => {
            const [fresh] = await q('SELECT status, quantity FROM assets WHERE id = ?', [a.id]);
            if (!fresh || fresh.status !== 'Available') return { err: 'This item is not available' };
            const [{ n }] = await q("SELECT COUNT(*)::int AS n FROM loans WHERE asset_id = ? AND status IN ('requested','checked_out')", [a.id]);
            if (fresh.quantity - n <= 0) return { err: 'All units are already reserved or borrowed' };
            const [row] = await q('INSERT INTO loans (code, asset_id, user_id, due_date) VALUES (?,?,?,?) RETURNING id', [code, a.id, req.user.id, due]);
            await syncStatus(a.id, q);
            return { id: row.id };
        });
        if (out.err) return E(res, 400, out.err);
        await notify(a.manager_id, `${req.user.full_name} requested ${a.name}`, 'requests.html');
        res.status(201).json({ id: out.id, code, due_date: due, message: `Request sent. It is due back on ${due}. Show the QR code to the custodian to receive the item.` });
    }));
    const scope = (req, alias) => {
        const all = MGR.includes(req.user.role);
        const w = req.query.desk ? (all ? '1=1' : 'a.manager_id = ?') : `${alias}.user_id = ?`;
        return [w, w === '1=1' ? [] : [req.user.id]];
    };
    app.get('/api/loans', wrap(async (req, res) => {
        const [w, p] = scope(req, 'x');
        const [rows] = await db.query(`SELECT x.*, a.name AS asset_name, a.code AS asset_code, u.full_name AS borrower, u.id_number,
            (x.status = 'checked_out' AND x.due_date < CURRENT_DATE) AS overdue
            FROM loans x JOIN assets a ON a.id = x.asset_id JOIN users u ON u.id = x.user_id WHERE ${w} ORDER BY x.id DESC LIMIT 100`, p);
        res.json(rows);
    }));
    app.patch('/api/loans/:id', wrap(async (req, res) => {
        const [[l]] = await db.query('SELECT * FROM loans WHERE id = ?', [req.params.id]);
        if (!l) return E(res, 404, 'Not found');
        const r = await loanAction(req.user, l, req.body.action, req.body.reason);
        r.error ? E(res, r.code, r.error) : res.json(r);
    }));
    app.get('/api/loans/:id/qr', wrap(async (req, res) => {
        const [[l]] = await db.query('SELECT * FROM loans WHERE id = ?', [req.params.id]);
        if (!l) return E(res, 404, 'Not found');
        const a = await getAsset(l.asset_id);
        if (l.user_id !== req.user.id && !isMgr(req.user, a)) return E(res, 403, 'Not allowed');
        const ret = l.status === 'checked_out'; // once the item is borrowed, its QR becomes the return QR
        res.json({ ...(await qrPayload(l.code, ret ? 'return' : null)), title: a.name, subtitle: ret ? 'Return QR · show this to the custodian when you hand it back' : `Loan · ${l.status.replace('_', ' ')}`, kind: 'loan', purpose: ret ? 'return' : 'borrow' });
    }));

    // ---- Bookings (rooms, labs, facilities, services): request -> approve -> check in (availed) ----
    async function bookingAction(user, b, action, reason) {
        const a = await getAsset(b.asset_id), mgr = isMgr(user, a);
        const T = {
            approve: { mgr: true, from: ['pending'], status: 'approved', set: 'approved_by = ?, approved_at = NOW()' },
            reject: { mgr: true, from: ['pending'], status: 'rejected', set: 'reject_reason = ?' },
            checkin: { mgr: true, from: ['approved'], status: 'checked_in', set: 'checked_in_by = ?, checked_in_at = NOW()' },
            cancel: { from: ['pending', 'approved'], status: 'cancelled' }
        }[action];
        if (!T || !T.from.includes(b.status)) return { error: 'That action is not available for this booking', code: 400 };
        if (T.mgr ? !mgr : !(b.user_id === user.id || mgr)) return { error: 'Not allowed', code: 403 };
        let why = '';
        if (action === 'reject') { why = String(reason || '').trim().slice(0, 200); if (why.length < 3) return { error: 'Please write a reason for rejecting this booking', code: 400 }; }
        const [r] = await db.query(`UPDATE bookings SET status = ?${T.set ? ', ' + T.set : ''} WHERE id = ? AND status = ANY(?)`, [T.status, ...(action === 'reject' ? [why] : T.set ? [user.id] : []), b.id, T.from]);
        if (!r.affectedRows) return { error: 'This booking was already updated. Refresh and try again.', code: 409 };
        if (b.user_id !== user.id) await notify(b.user_id, (action === 'reject' ? `Your booking of ${a.name} was rejected. Reason: ${why}` : `Your booking of ${a.name}: ${T.status.replace('_', ' ')}`).slice(0, 250), 'requests.html');
        await audit(user, action, 'booking', b.id, `${b.code} ${a.name}${why ? ' | ' + why : ''}`.slice(0, 245));
        return { message: { approve: 'Booking approved', reject: 'Booking rejected', checkin: 'Checked in. Proof of availing recorded.', cancel: 'Booking cancelled' }[action] };
    }
    // Booking time arranging: "peak" = how many bookings overlap at the busiest moment inside [s, e) (times in ms).
    // A booking fits when the peak is below the quantity. If it does not fit, first-fit finds the earliest start that does.
    const bkPeak = (list, s, e) => Math.max(0, ...[s, ...list.map(b => b.s).filter(x => x > s && x < e)].map(t => list.filter(b => b.s <= t && b.e > t).length));
    const bkFirstFit = (list, qty, s, dur) => {
        for (const c of [s, ...list.map(b => b.e).filter(x => x > s).sort((x, y) => x - y)]) if (bkPeak(list, c, c + dur) < qty) return c;
        return Math.max(s, ...list.map(b => b.e));
    };
    app.post('/api/bookings', wrap(async (req, res) => {
        const { asset_id, start_time, end_time, purpose, auto_arrange } = req.body;
        const a = await getAsset(asset_id);
        if (!a || !BOOKABLE.includes(a.type)) return E(res, 400, 'This resource cannot be booked');
        if (['Under Maintenance', 'Decommissioned'].includes(a.status)) return E(res, 400, 'Resource is unavailable');
        if (!(new Date(end_time) > new Date(start_time)) || new Date(start_time) < new Date()) return E(res, 400, 'Pick a valid future time range');
        const code = await newCode('BK', 'bookings');
        const out = await withAssetLock(a.id, async q => {
            const [fresh] = await q('SELECT quantity FROM assets WHERE id = ?', [a.id]);
            const qty = (fresh && fresh.quantity) || 1;
            const live = (await q("SELECT start_time, end_time FROM bookings WHERE asset_id = ? AND status IN ('pending','approved','checked_in') AND end_time > ?", [a.id, start_time]))
                .map(b => ({ s: new Date(b.start_time).getTime(), e: new Date(b.end_time).getTime() }));
            let s = new Date(start_time).getTime(), e = new Date(end_time).getTime(), moved = false;
            if (bkPeak(live, s, e) >= qty) { // that time is full: no free unit
                if (!auto_arrange) return { err: qty > 1 ? `All ${qty} are already booked for that time` : 'That time slot is already taken', next: bkFirstFit(live, qty, s, e - s) };
                const dur = e - s; s = bkFirstFit(live, qty, s, dur); e = s + dur; moved = true; // move to the next time a unit is free
            }
            const [row] = await q('INSERT INTO bookings (code, asset_id, user_id, start_time, end_time, purpose) VALUES (?,?,?,?,?,?) RETURNING id', [code, a.id, req.user.id, new Date(s), new Date(e), (purpose || '').slice(0, 255)]);
            return { id: row.id, moved, start: new Date(s).toISOString(), end: new Date(e).toISOString() };
        });
        if (out.err) { // nothing free then: tell the user (a notification they can reopen later) and when the next free time is
            const tip = out.next ? ` The next free time is ${fmtTime(out.next)}.` : '';
            await notify(req.user.id, `${a.name}: ${out.err}.${tip}`.slice(0, 250), `index.html?asset=${a.id}&do=book`);
            return E(res, 409, `${out.err}.${tip}`, { next_free: out.next ? new Date(out.next).toISOString() : null });
        }
        if (out.moved) await notify(req.user.id, `${a.name}: ${fmtTime(start_time)} was full, so your booking was moved to ${fmtTime(out.start)} - ${fmtTime(out.end)}.`.slice(0, 250), 'requests.html');
        await notify(a.manager_id, `${req.user.full_name} requested to book ${a.name}`, 'requests.html');
        res.status(201).json({ id: out.id, code, moved: out.moved, start_time: out.start, end_time: out.end,
            message: out.moved ? 'That time was already full, so your booking was moved to the next free time. Show the QR code when you arrive.' : 'Booking requested. Show the QR code when you arrive.' });
    }));
    app.get('/api/bookings', wrap(async (req, res) => {
        if (req.query.asset_id) { // public schedule inside the app: times only, no names
            const [rows] = await db.query("SELECT start_time, end_time, status FROM bookings WHERE asset_id = ? AND status IN ('pending','approved','checked_in') AND end_time > NOW() ORDER BY start_time", [req.query.asset_id]);
            return res.json(rows);
        }
        const [w, p] = scope(req, 'x');
        const [rows] = await db.query(`SELECT x.*, a.name AS asset_name, a.code AS asset_code, u.full_name AS booker, u.id_number FROM bookings x
            JOIN assets a ON a.id = x.asset_id JOIN users u ON u.id = x.user_id WHERE ${w} ORDER BY x.start_time DESC LIMIT 100`, p);
        res.json(rows);
    }));
    app.patch('/api/bookings/:id', wrap(async (req, res) => {
        const [[b]] = await db.query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
        if (!b) return E(res, 404, 'Not found');
        const r = await bookingAction(req.user, b, req.body.action, req.body.reason);
        r.error ? E(res, r.code, r.error) : res.json(r);
    }));
    app.get('/api/bookings/:id/qr', wrap(async (req, res) => {
        const [[b]] = await db.query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
        if (!b) return E(res, 404, 'Not found');
        const a = await getAsset(b.asset_id);
        if (b.user_id !== req.user.id && !isMgr(req.user, a)) return E(res, 403, 'Not allowed');
        res.json({ ...(await qrPayload(b.code)), title: a.name, subtitle: `Booking · ${b.status.replace('_', ' ')}`, kind: 'booking' });
    }));

    // ---- Scan: resolve any QR code (asset ID, loan proof, booking proof) and run actions ----
    async function resolve(code) {
        code = String(code || '').trim().toUpperCase();
        if (code.startsWith('LN-')) { const [[l]] = await db.query('SELECT * FROM loans WHERE code = ?', [code]); return l && { kind: 'loan', row: l }; }
        if (code.startsWith('BK-')) { const [[b]] = await db.query('SELECT * FROM bookings WHERE code = ?', [code]); return b && { kind: 'booking', row: b }; }
        const [[a]] = await db.query('SELECT * FROM assets WHERE code = ?', [code]);
        return a && { kind: 'asset', row: a };
    }
    const nm = async id => id ? ((await db.query('SELECT full_name FROM users WHERE id = ?', [id]))[0][0] || {}).full_name : null;
    app.get('/api/scan/:code', wrap(async (req, res) => {
        const f = await resolve(req.params.code);
        if (!f) return E(res, 404, 'No record matches that code');
        const u = req.user;
        if (f.kind === 'asset') {
            const [[a]] = await db.query(`SELECT a.*, d.name AS department_name, (SELECT full_name FROM users WHERE id = a.manager_id) AS manager_name,
                (SELECT ROUND(AVG(stars),1) FROM feedback f WHERE f.asset_id = a.id) AS avg_rating, ${inUseSql} AS in_use, ${bookedNowSql} AS booked_now
                FROM assets a LEFT JOIN departments d ON d.id = a.department_id WHERE a.id = ?`, [f.row.id]);
            return res.json({ kind: 'asset', code: a.code, asset: (await withFreeAt([withUnits(a)]))[0], actions: [] });
        }
        const l = f.row, a = await getAsset(l.asset_id), mgr = isMgr(u, a);
        if (l.user_id !== u.id && !mgr) return E(res, 403, 'This proof belongs to someone else');
        const [[who]] = await db.query('SELECT full_name, id_number FROM users WHERE id = ?', [l.user_id]);
        const asset = { id: a.id, name: a.name, code: a.code, type: a.type, location: a.location };
        if (f.kind === 'loan') return res.json({ kind: 'loan', code: l.code, status: l.status, reject_reason: l.reject_reason, asset, person: who, due_date: l.due_date, overdue: l.status === 'checked_out' && l.due_date && new Date(l.due_date) < new Date(new Date().toDateString()),
            timeline: [{ label: 'Requested', at: l.created_at }, { label: 'Borrowed (issued)', at: l.issued_at, by: await nm(l.handler_id) }, { label: 'Returned', at: l.returned_at, by: await nm(l.returned_by) }],
            actions: mgr ? (l.status === 'requested' ? ['issue', 'reject'] : l.status === 'checked_out' ? ['return'] : []) : (l.status === 'requested' ? ['cancel'] : []) });
        res.json({ kind: 'booking', code: l.code, status: l.status, reject_reason: l.reject_reason, asset, person: who, start_time: l.start_time, end_time: l.end_time, purpose: l.purpose,
            timeline: [{ label: 'Requested', at: l.created_at }, { label: 'Approved', at: l.approved_at, by: await nm(l.approved_by) }, { label: 'Availed (checked in)', at: l.checked_in_at, by: await nm(l.checked_in_by) }],
            actions: mgr ? (l.status === 'pending' ? ['approve', 'reject'] : l.status === 'approved' ? ['checkin'] : []) : (['pending', 'approved'].includes(l.status) ? ['cancel'] : []) });
    }));
    app.post('/api/scan/:code/action', wrap(async (req, res) => {
        const f = await resolve(req.params.code);
        if (!f || f.kind === 'asset') return E(res, 404, 'No loan or booking matches that code');
        const r = f.kind === 'loan' ? await loanAction(req.user, f.row, req.body.action, req.body.reason) : await bookingAction(req.user, f.row, req.body.action, req.body.reason);
        r.error ? E(res, r.code, r.error) : res.json(r);
    }));

    // ---- Consumable supplies ----
    app.get('/api/supplies', wrap(async (req, res) => {
        const [rows] = await db.query('SELECT s.*, (s.qty <= s.min_qty) AS low FROM supplies s ORDER BY low DESC, name');
        res.json(rows);
    }));
    app.post('/api/supplies', requireRole('admin', 'custodian'), wrap(async (req, res) => {
        const b = req.body;
        if (!b.name) return E(res, 400, 'Name required');
        await db.query('INSERT INTO supplies (name, unit, qty, min_qty, location, manager_id) VALUES (?,?,?,?,?,?)', [b.name, b.unit || 'pcs', b.qty || 0, b.min_qty || 5, b.location || '', b.manager_id || null]);
        await audit(req.user, 'create', 'supply', null, b.name);
        res.status(201).json({ message: 'Added' });
    }));
    app.patch('/api/supplies/:id', requireRole(...STAFF), wrap(async (req, res) => {
        await db.query('UPDATE supplies SET qty = GREATEST(0, qty + ?) WHERE id = ?', [parseInt(req.body.delta) || 0, req.params.id]);
        const [[s]] = await db.query('SELECT * FROM supplies WHERE id = ?', [req.params.id]);
        if (!s) return E(res, 404, 'Not found');
        if (s.qty <= s.min_qty) await notify(s.manager_id, `Low stock: ${s.name} (${s.qty} ${s.unit} left)`, 'requests.html');
        res.json(s);
    }));

    // ---- Maintenance ----
    app.post('/api/assets/:id/maintenance', wrap(async (req, res) => {
        const a = await getAsset(req.params.id);
        if (!a || !isMgr(req.user, a)) return E(res, 403, 'Not allowed');
        if (req.body.action === 'start') {
            await db.query('INSERT INTO maintenance_logs (asset_id, user_id, note) VALUES (?,?,?)', [a.id, req.user.id, (req.body.note || '').slice(0, 255)]);
            await db.query("UPDATE assets SET status = 'Under Maintenance', updated_at = NOW() WHERE id = ?", [a.id]);
        } else if (req.body.action === 'complete') {
            await db.query("UPDATE maintenance_logs SET status = 'done', done_at = NOW() WHERE asset_id = ? AND status = 'open'", [a.id]);
            await db.query("UPDATE assets SET status = 'Available', updated_at = NOW(), next_maintenance = CASE WHEN maintenance_interval_days IS NULL THEN NULL ELSE CURRENT_DATE + maintenance_interval_days END WHERE id = ?", [a.id]);
            await syncStatus(a.id);
        } else return E(res, 400, 'Invalid action');
        await audit(req.user, 'maintenance-' + req.body.action, 'asset', a.id, a.name);
        res.json({ message: 'Maintenance log updated' });
    }));
    app.get('/api/maintenance', requireRole(...STAFF), wrap(async (req, res) => {
        const [rows] = await db.query('SELECT m.*, a.name AS asset_name, u.full_name FROM maintenance_logs m JOIN assets a ON a.id = m.asset_id JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 50');
        res.json(rows);
    }));

    // ---- Feedback (ratings + comments, shown by anonymous name, staff can reply) ----
    app.get('/api/feedback/overview', wrap(async (req, res) => {
        const [rows] = await db.query(`SELECT a.id, a.name, a.code, a.type, ROUND(AVG(f.stars),1) AS avg, COUNT(f.id) AS count
            FROM assets a LEFT JOIN feedback f ON f.asset_id = a.id GROUP BY a.id ORDER BY count DESC, a.name`);
        res.json(rows);
    }));
    app.get('/api/feedback', wrap(async (req, res) => {
        const id = req.query.asset_id;
        const [dist] = await db.query('SELECT stars, COUNT(*) AS n FROM feedback WHERE asset_id = ? GROUP BY stars', [id]);
        const [items] = await db.query(`SELECT f.id, f.stars, f.comment, f.reply, f.replied_at, f.created_at, (f.user_id = ?) AS mine, u.anon_name, u.avatar, rb.full_name AS replied_by_name
            FROM feedback f JOIN users u ON u.id = f.user_id LEFT JOIN users rb ON rb.id = f.replied_by WHERE f.asset_id = ? ORDER BY f.created_at DESC LIMIT 100`, [req.user.id, id]);
        const [[a]] = await db.query('SELECT id, name, code, type, manager_id FROM assets WHERE id = ?', [id]);
        const count = dist.reduce((s, d) => s + d.n, 0), avg = count ? dist.reduce((s, d) => s + d.stars * d.n, 0) / count : 0;
        res.json({ asset: a, avg: Math.round(avg * 10) / 10, count, dist: [5, 4, 3, 2, 1].map(s => ({ stars: s, n: (dist.find(d => d.stars === s) || { n: 0 }).n })),
            can_reply: !!a && isMgr(req.user, a), items });
    }));
    app.post('/api/feedback', wrap(async (req, res) => {
        const stars = parseInt(req.body.stars);
        if (!(stars >= 1 && stars <= 5)) return E(res, 400, 'Choose 1 to 5 stars');
        const a = await getAsset(req.body.asset_id);
        if (!a) return E(res, 404, 'Asset not found');
        const comment = await clean(req.user, 'feedback', (req.body.comment || '').slice(0, 500));
        await db.query('INSERT INTO feedback (asset_id, user_id, stars, comment) VALUES (?,?,?,?) ON CONFLICT (asset_id, user_id) DO UPDATE SET stars = EXCLUDED.stars, comment = EXCLUDED.comment, created_at = NOW()', [a.id, req.user.id, stars, comment]);
        await notify(a.manager_id, `New ${stars}-star feedback on ${a.name}`, `feedback.html?asset=${a.id}`);
        res.status(201).json({ message: 'Thank you for your feedback!' });
    }));
    app.post('/api/feedback/:id/reply', wrap(async (req, res) => {
        const [[f]] = await db.query('SELECT f.*, a.manager_id, a.name FROM feedback f JOIN assets a ON a.id = f.asset_id WHERE f.id = ?', [req.params.id]);
        if (!f) return E(res, 404, 'Not found');
        if (!isMgr(req.user, f)) return E(res, 403, 'Only the asset manager or an admin can reply');
        const reply = await clean(req.user, 'feedback reply', (req.body.reply || '').trim().slice(0, 500));
        if (!reply) return E(res, 400, 'Write a reply first');
        await db.query('UPDATE feedback SET reply = ?, replied_by = ?, replied_at = NOW() WHERE id = ?', [reply, req.user.id, f.id]);
        await notify(f.user_id, `Your feedback on ${f.name} got a reply`, `feedback.html?asset=${f.asset_id}`);
        res.json({ message: 'Reply posted' });
    }));
    app.delete('/api/feedback/:id', wrap(async (req, res) => {
        const [[f]] = await db.query('SELECT user_id FROM feedback WHERE id = ?', [req.params.id]);
        if (!f) return E(res, 404, 'Not found');
        if (f.user_id !== req.user.id && !isMod(req.user)) return E(res, 403, 'Not allowed');
        await db.query('DELETE FROM feedback WHERE id = ?', [req.params.id]);
        res.json({ message: 'Deleted' });
    }));

    // ---- Digital clearance ----
    const outstanding = async uid => (await db.query("SELECT l.id, a.name, l.due_date FROM loans l JOIN assets a ON a.id = l.asset_id WHERE l.user_id = ? AND l.status = 'checked_out'", [uid]))[0];
    app.get('/api/clearance', wrap(async (req, res) => {
        const [rows] = await db.query('SELECT * FROM clearances WHERE user_id = ? ORDER BY id DESC', [req.user.id]);
        res.json({ outstanding: await outstanding(req.user.id), requests: rows });
    }));
    app.post('/api/clearance', wrap(async (req, res) => {
        const o = await outstanding(req.user.id);
        if ((await db.query("SELECT id FROM clearances WHERE user_id = ? AND status = 'pending'", [req.user.id]))[0].length) return E(res, 400, 'You already have a pending clearance request');
        if (o.length) return E(res, 400, `Return ${o.length} unreturned item(s) first: ${o.map(x => x.name).join(', ')}`);
        await db.query('INSERT INTO clearances (user_id) VALUES (?)', [req.user.id]);
        const [admins] = await db.query("SELECT id FROM users WHERE role IN ('admin','custodian') AND status = 'approved'");
        await Promise.allSettled(admins.map(a => notify(a.id, `${req.user.full_name} requested clearance`, 'admin.html')));
        res.status(201).json({ message: 'Clearance requested' });
    }));
    app.get('/api/admin/clearances', requireRole('admin', 'custodian'), wrap(async (req, res) => {
        const [rows] = await db.query("SELECT c.*, u.full_name, u.id_number, u.role FROM clearances c JOIN users u ON u.id = c.user_id WHERE c.status = 'pending' ORDER BY c.id");
        res.json(rows);
    }));
    app.patch('/api/admin/clearances/:id', requireRole('admin', 'custodian'), wrap(async (req, res) => {
        const [[c]] = await db.query('SELECT * FROM clearances WHERE id = ?', [req.params.id]);
        if (!c) return E(res, 404, 'Not found');
        if (!['approve', 'reject'].includes(req.body.action)) return E(res, 400, 'Invalid action');
        if (c.status !== 'pending') return E(res, 400, 'This request was already handled');
        const ok = req.body.action === 'approve';
        if (ok && (await outstanding(c.user_id)).length) return E(res, 400, 'User still has unreturned equipment');
        await db.query('UPDATE clearances SET status = ? WHERE id = ?', [ok ? 'cleared' : 'rejected', c.id]);
        await notify(c.user_id, `Your clearance was ${ok ? 'approved' : 'rejected'}`, 'requests.html');
        await audit(req.user, ok ? 'clear' : 'reject-clearance', 'user', c.user_id, '');
        res.json({ message: 'Updated' });
    }));

    // ---- Alerts, staff list, charts ----
    app.get('/api/alerts', requireRole(...STAFF), wrap(async (req, res) => {
        const f = al => MGR.includes(req.user.role) ? '' : ` AND ${al}.manager_id = ${+req.user.id}`;
        const q = async s => (await db.query(s))[0];
        res.json({
            maintenance: await q(`SELECT a.id, a.name, a.next_maintenance FROM assets a WHERE a.next_maintenance <= (CURRENT_DATE + 7) AND a.status <> 'Decommissioned'${f('a')}`),
            lowStock: await q(`SELECT s.id, s.name, s.qty, s.min_qty, s.unit FROM supplies s WHERE s.qty <= s.min_qty${f('s')}`),
            overdue: await q(`SELECT l.id, a.name, l.due_date, u.full_name FROM loans l JOIN assets a ON a.id = l.asset_id JOIN users u ON u.id = l.user_id WHERE l.status = 'checked_out' AND l.due_date < CURRENT_DATE${f('a')}`)
        });
    }));
    app.get('/api/admin/staff', requireRole(...MGR), wrap(async (req, res) => {
        const [rows] = await db.query("SELECT id, full_name, role FROM users WHERE status = 'approved' AND role IN ('faculty','staff','custodian','moderator','admin') ORDER BY full_name");
        res.json(rows);
    }));
    app.get('/api/admin/charts', requireRole(...MGR), wrap(async (req, res) => {
        const q = async s => (await db.query(s))[0];
        res.json({
            assets: await q('SELECT status AS label, COUNT(*) AS n FROM assets GROUP BY status'),
            reports: await q('SELECT status AS label, COUNT(*) AS n FROM reports GROUP BY status'),
            categories: await q('SELECT category AS label, COUNT(*) AS n FROM reports GROUP BY category'),
            ratings: await q('SELECT a.name AS label, ROUND(AVG(f.stars),1) AS n FROM feedback f JOIN assets a ON a.id = f.asset_id GROUP BY a.id ORDER BY n DESC LIMIT 6')
        });
    }));
};