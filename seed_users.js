// UniCore demo data: 30 approved accounts, so you can try the app with a realistic campus.
//
//   node --env-file=.env seed_users.js              30 users + department heads + asset managers
//   node --env-file=.env seed_users.js --activity   also adds feedback, reports, loans, bookings, announcements
//   node --env-file=.env seed_users.js --remove     deletes every demo account and everything they created
//
// All demo accounts use the email domain @demo.unicore.test and ONE shared password (SEED_PASSWORD in .env,
// or a random one printed at the end). They include custodian and moderator accounts, so do not leave them
// in a database real people use: run --remove first.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('./db');

const DOMAIN = 'demo.unicore.test';
const args = new Set(process.argv.slice(2));

// ---------- the 30 people ----------
const P = [];
const add = (role, idPrefix, rows) => rows.forEach(([name, dept], i) => P.push({ role, name, dept, id: `${idPrefix}${String(i + 1).padStart(4, '0')}` }));
add('student', '2025-', [
    ['Maria Santos', 'BSIT'], ['Juan Dela Cruz', 'BS Biology'], ['Angelica Reyes', 'BS Chemistry'], ['Mark Anthony Garcia', 'BSIT'],
    ['Kristine Mendoza', 'BSED'], ['John Paul Ramos', 'BSBA'], ['Sofia Bautista', 'BS Biology'], ['Carlo Villanueva', 'BSIT'],
    ['Jasmine Aquino', 'BS Chemistry'], ['Rafael Navarro', 'BS Civil Engineering'], ['Patricia Domingo', 'BSED'], ['Gabriel Castillo', 'BSIT'],
    ['Nicole Fernandez', 'BS Nursing'], ['Daniel Torres', 'BSBA'], ['Bianca Salazar', 'BS Biology'], ['Miguel Rivera', 'BSIT'],
    ['Trisha Valdez', 'BS Chemistry'], ['Joshua Pascual', 'BS Civil Engineering']]);
add('faculty', 'FAC-', [['Dr. Elena Cruz', 'Science Department'], ['Prof. Ramon Lopez', 'IT Department'], ['Prof. Lourdes Aguilar', 'Science Department'],
    ['Prof. Victor Manalo', 'IT Department'], ['Prof. Grace Tan', 'Registrar']]);
add('staff', 'STF-', [['Ana Beltran', 'Library'], ['Roberto Diaz', 'Registrar'], ['Liza Padilla', 'Facilities and Maintenance Office']]);
add('custodian', 'CUS-', [['Pedro Ocampo', 'Science Department'], ['Marites Soriano', 'IT Department'], ['Eduardo Lim', 'Facilities and Maintenance Office']]);
add('moderator', 'MOD-', [['Cecilia Gomez', 'Student Affairs']]);
P.forEach(p => { p.email = p.name.replace(/^(Dr|Prof)\.\s+/, '').toLowerCase().replace(/[^a-z ]/g, '').trim().replace(/\s+/g, '.') + '@' + DOMAIN; });

// ---------- helpers ----------
const ADJ = ['Swift', 'Quiet', 'Brave', 'Clever', 'Sunny', 'Mellow', 'Bright', 'Calm', 'Witty', 'Gentle', 'Bold', 'Lucky'];
const NOUN = ['Falcon', 'Panda', 'Maple', 'Comet', 'Otter', 'Lotus', 'Tiger', 'River', 'Koala', 'Cedar', 'Heron', 'Pixel'];
const pick = a => a[crypto.randomInt(a.length)];
const ago = h => new Date(Date.now() - h * 36e5);
const inDays = (d, hour = 9) => { const t = new Date(); t.setUTCDate(t.getUTCDate() + d); t.setUTCHours(hour, 0, 0, 0); return t; };
const ymd = d => d.toISOString().slice(0, 10);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code = prefix => prefix + '-' + Array.from({ length: 8 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const LIKE = '%@' + DOMAIN;

// keep assets.status in step with the loans (same rule the server uses)
const SYNC_STATUS = `UPDATE assets a SET status = s.st, updated_at = NOW() FROM (
    SELECT a2.id, CASE WHEN a2.quantity - COALESCE(c.r, 0) - COALESCE(c.o, 0) > 0 THEN 'Available' WHEN COALESCE(c.o, 0) > 0 THEN 'Checked-Out' ELSE 'Reserved' END AS st
    FROM assets a2 LEFT JOIN (SELECT asset_id, COUNT(*) FILTER (WHERE status = 'requested') AS r, COUNT(*) FILTER (WHERE status = 'checked_out') AS o FROM loans GROUP BY asset_id) c ON c.asset_id = a2.id
    WHERE a2.type = 'equipment' AND a2.status IN ('Available', 'Reserved', 'Checked-Out')) s
    WHERE a.id = s.id AND a.status <> s.st`;

async function seedUsers() {
    const pw = process.env.SEED_PASSWORD || crypto.randomBytes(9).toString('base64url');
    if (pw.length < 8) throw new Error('SEED_PASSWORD must be at least 8 characters');
    const hash = bcrypt.hashSync(pw, 10);
    const [used] = await db.query('SELECT anon_name FROM users WHERE anon_name IS NOT NULL');
    const taken = new Set(used.map(r => r.anon_name));
    const anon = () => { for (;;) { const n = pick(ADJ) + pick(NOUN) + (100 + crypto.randomInt(900)); if (!taken.has(n)) { taken.add(n); return n; } } };

    let made = 0;
    for (let i = 0; i < P.length; i++) {
        const p = P[i];
        const [r] = await db.query(`INSERT INTO users (id_number, email, email_verified, full_name, anon_name, password_hash, role, status, department, avatar)
            VALUES (?, ?, true, ?, ?, ?, ?, 'approved', ?, ?) ON CONFLICT DO NOTHING RETURNING id`,
            [p.id, p.email, p.name, anon(), hash, p.role, p.dept, 'c' + (i % 8)]);
        if (r.insertId) made++;
    }
    console.log(`Users: ${made} created, ${P.length - made} already existed (their passwords were not changed).`);

    // heads for departments and managers for assets that have none, so reports and loans reach a real person
    const [rows] = await db.query('SELECT id, full_name FROM users WHERE email LIKE ?', [LIKE]);
    const idOf = n => (rows.find(r => r.full_name === n) || {}).id;
    const HEADS = { 'Science Department': 'Dr. Elena Cruz', 'IT Department': 'Prof. Ramon Lopez', 'Library': 'Ana Beltran', 'Registrar': 'Roberto Diaz', 'Facilities and Maintenance Office': 'Eduardo Lim' };
    for (const [dept, who] of Object.entries(HEADS)) if (idOf(who)) await db.query('UPDATE departments SET head_id = ? WHERE name = ? AND head_id IS NULL', [idOf(who), dept]);
    const MANAGERS = { 'Science Department': 'Pedro Ocampo', 'IT Department': 'Marites Soriano', 'Library': 'Ana Beltran', 'Facilities and Maintenance Office': 'Eduardo Lim' };
    for (const [dept, who] of Object.entries(MANAGERS)) if (idOf(who)) await db.query('UPDATE assets SET manager_id = ? WHERE department_id = (SELECT id FROM departments WHERE name = ?) AND manager_id IS NULL', [idOf(who), dept]);

    console.log('\nDemo accounts (log in with the ID number or the email):');
    for (const p of P) console.log(`  ${p.role.padEnd(10)} ${p.id.padEnd(10)} ${p.email.padEnd(42)} ${p.name}`);
    console.log(`\nPassword for all demo accounts: ${pw}${made ? '' : '  (only applies to accounts created now)'}`);
    console.log('Remove them later with:  node --env-file=.env seed_users.js --remove');
    return rows;
}

async function seedActivity(users) {
    const [[done]] = await db.query('SELECT COUNT(*) AS n FROM reports r JOIN users u ON u.id = r.user_id WHERE u.email LIKE ?', [LIKE]);
    if (done.n > 0) { console.log('\nSample activity already exists. Run --remove first to start over.'); return; }
    const [accounts] = await db.query('SELECT id, role, full_name FROM users WHERE email LIKE ?', [LIKE]);
    const [assets] = await db.query('SELECT id, code, type, department_id, manager_id, quantity FROM assets');
    const students = accounts.filter(a => a.role === 'student'), customs = accounts.filter(a => a.role === 'custodian'), mod = accounts.find(a => a.role === 'moderator');
    if (!assets.length || !students.length) { console.log('\nNo assets or students found, skipping sample activity.'); return; }
    const handler = () => (customs.length ? pick(customs) : mod || accounts[0]).id;

    // ---- feedback: one review per person per asset ----
    const COMMENTS = ['Very helpful and easy to use.', 'Clean and well maintained.', 'Always available when I needed it.', 'Works fine, but the queue was long.',
        'Needs better lighting.', 'Staff were friendly and quick.', 'Equipment was a bit old but functional.', 'Great for group work.', 'Booking was simple.', 'Could use more units.'];
    let fb = 0;
    for (const s of students.slice(0, 14)) for (const a of [pick(assets), pick(assets)]) {
        const [r] = await db.query('INSERT INTO feedback (asset_id, user_id, stars, comment, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', [a.id, s.id, 3 + crypto.randomInt(3), pick(COMMENTS), ago(crypto.randomInt(240))]);
        if (r.insertId) fb++;
    }
    console.log(`\nFeedback: ${fb} reviews`);

    // ---- anonymous reports (reporter is stored but never shown) ----
    const REPORTS = [
        ['Projector lamp keeps flickering', 'equipment_fault', 'medium', 'in_progress'], ['Leaking faucet near the sink', 'damage', 'high', 'in_review'],
        ['Broken chair in the back row', 'damage', 'low', 'submitted'], ['Exit sign light is out', 'safety', 'urgent', 'in_progress'],
        ['Floor not mopped after lab session', 'cleanliness', 'low', 'resolved'], ['Aircon too loud during class', 'equipment_fault', 'medium', 'submitted'],
        ['Slow service at the counter', 'service', 'low', 'resolved'], ['Loose wires behind the cabinet', 'safety', 'urgent', 'in_review'],
        ['Microscope focus knob is stuck', 'equipment_fault', 'high', 'in_progress'], ['Trash bins overflowing', 'cleanliness', 'medium', 'submitted']];
    let rp = 0;
    for (const [title, category, priority, status] of REPORTS) {
        const a = pick(assets), made = ago(24 + crypto.randomInt(240)), closed = ['resolved', 'dismissed'].includes(status);
        const [r] = await db.query(`INSERT INTO reports (user_id, title, description, category, priority, status, asset_id, department_id, assigned_to, created_at, updated_at, resolved_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [pick(students).id, title, 'Noticed this during class. Please check when you can.', category, priority, status, a.id, a.department_id, a.manager_id, made, closed ? ago(6) : made, closed ? ago(6) : null]);
        await db.query("INSERT INTO report_updates (report_id, user_id, kind, message, status_to, created_at) VALUES (?, NULL, 'system', 'Report submitted', 'submitted', ?)", [r.insertId, made]);
        if (status !== 'submitted') await db.query("INSERT INTO report_updates (report_id, user_id, kind, message, status_to, created_at) VALUES (?, ?, 'staff', ?, ?, ?)",
            [r.insertId, a.manager_id || handler(), closed ? 'Fixed. Thank you for reporting this.' : 'Thanks, we are looking into it.', status, ago(12)]);
        rp++;
    }
    console.log(`Reports: ${rp}`);

    // ---- loans on equipment: 2 borrowed (1 overdue), 2 returned, 2 waiting for the custodian ----
    const gear = assets.filter(a => a.type === 'equipment'), open = {};
    const LOANS = [['checked_out', 2, 5], ['checked_out', 12, -3], ['returned', 9, 3], ['returned', 7, 2], ['requested', 0, 7], ['requested', 0, 6]];
    let ln = 0;
    for (const [status, daysOut, dueIn] of LOANS) {
        const a = gear.length ? gear[ln % gear.length] : null;
        if (!a) break;
        if (status !== 'returned') { open[a.id] = (open[a.id] || 0) + 1; if (open[a.id] > a.quantity) continue; }
        const issued = status === 'requested' ? null : ago(daysOut * 24), ret = status === 'returned' ? ago((daysOut - 3) * 24) : null, h = handler();
        await db.query('INSERT INTO loans (code, asset_id, user_id, handler_id, returned_by, status, due_date, issued_at, returned_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [code('LN'), a.id, students[(ln + 3) % students.length].id, status === 'requested' ? null : h, status === 'returned' ? h : null, status, ymd(inDays(dueIn)), issued, ret, ago(daysOut * 24 + 2)]);
        ln++;
    }
    await db.query(SYNC_STATUS);
    console.log(`Loans: ${ln} (borrowed, overdue, returned and waiting)`);

    // ---- bookings on labs / rooms / facilities: one per day so nothing overlaps ----
    const rooms = assets.filter(a => ['lab', 'room', 'facility', 'service'].includes(a.type));
    let bk = 0;
    if (rooms.length) for (let i = 0; i < 6; i++) {
        const a = rooms[i % rooms.length], status = i === 0 ? 'checked_in' : i % 3 === 0 ? 'pending' : 'approved', day = i === 0 ? -1 : i, h = handler();
        const start = inDays(day, 9), end = inDays(day, 11), ok = status !== 'pending';
        await db.query('INSERT INTO bookings (code, asset_id, user_id, start_time, end_time, purpose, status, approved_by, approved_at, checked_in_by, checked_in_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [code('BK'), a.id, students[(i + 5) % students.length].id, start, end, pick(['Group study', 'Thesis consultation', 'Class activity', 'Org meeting']), status,
             ok ? h : null, ok ? ago(30) : null, status === 'checked_in' ? h : null, status === 'checked_in' ? start : null, ago(48 + i)]);
        bk++;
    }
    console.log(`Bookings: ${bk}`);

    // ---- announcements ----
    if (mod) {
        for (const [title, body, pinned] of [['Welcome to UniCore', 'Scan the QR label on any item to borrow it, book it, report a problem or leave feedback.', true],
            ['Lab safety reminder', 'Wear gloves and goggles in all laboratories. Return borrowed equipment on time.', false]])
            await db.query('INSERT INTO announcements (user_id, author, title, body, pinned) VALUES (?, ?, ?, ?, ?)', [mod.id, mod.full_name, title, body, pinned]);
        console.log('Announcements: 2');
    }
}

async function removeAll() {
    await db.query('DELETE FROM announcements WHERE user_id IN (SELECT id FROM users WHERE email LIKE ?)', [LIKE]);
    const [r] = await db.query('DELETE FROM users WHERE email LIKE ?', [LIKE]); // loans, reports, bookings, feedback... cascade
    await db.query(SYNC_STATUS);
    console.log(`Removed ${r.affectedRows} demo accounts and everything they created.`);
}

(async () => {
    try {
        if (args.has('--remove')) await removeAll();
        else { const users = await seedUsers(); if (args.has('--activity')) await seedActivity(users); }
    } catch (e) { console.error('Seed failed:', e.message); process.exitCode = 1; }
    finally { await db.pool.end(); }
})();
