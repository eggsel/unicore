// Email sender (SMTP via nodemailer). Without SMTP settings, important links are printed in the server console.
const nodemailer = require('nodemailer');
const host = process.env.SMTP_HOST, port = +(process.env.SMTP_PORT || 587);
const transport = host ? nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port === 587, // 587 = STARTTLS (Gmail, Brevo, Resend...), 465 = SSL
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000, // never hang a serverless request
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined }) : null;
const from = process.env.MAIL_FROM || process.env.SMTP_USER || 'UniCore <no-reply@unicore.local>';

async function send(to, subject, text, html, important) {
    if (!transport) {
        if (important) console.log(`\n[MAIL not configured - copy the link below]\nTo: ${to}\nSubject: ${subject}\n${text}\n`);
        return false;
    }
    await transport.sendMail({ from, to, subject, text, html: html || `<p>${String(text).replace(/\n/g, '<br>')}</p>` });
    return true;
}

// Plain-English reason for the usual SMTP failures (the raw message is kept in brackets)
function explain(e) {
    const raw = `${e.code || ''} ${e.responseCode || ''} ${e.response || e.message || ''}`.trim(), m = raw.toLowerCase();
    let why = 'The mail server refused the message.';
    if (/missing credentials|530|authentication required/.test(m)) why = 'SMTP_USER or SMTP_PASS is empty, but the mail server needs a login.';
    else if (/535|badcredentials|invalid login|username and password not accepted/.test(m)) why = 'The username or password was rejected. For Gmail use a 16-character App password (no spaces) with 2-Step Verification turned on, not the normal password.';
    else if (/534|web browser|application-specific/.test(m)) why = 'Google blocked this sign-in. Open the Gmail security alert and approve it, create an App password, or use another mail service (Brevo, Resend, Mailgun).';
    else if (/etimedout|econnrefused|esocket|enotfound|eai_again|timeout/.test(m)) why = 'Could not reach the mail server. Check SMTP_HOST and SMTP_PORT (smtp.gmail.com and 587 for Gmail).';
    else if (/self.signed|certificate|ssl|tls/.test(m)) why = 'A secure connection (TLS) could not be set up. Check that SMTP_PORT matches the server (587 or 465).';
    else if (/550|553|554|sender|from/.test(m)) why = 'The sender address was refused. MAIL_FROM should use the same address as SMTP_USER.';
    return `${why} [${raw.slice(0, 200)}]`;
}

// Used by Admin > Overview > "Send a test email": shows the exact problem instead of failing silently
async function test(to) {
    if (!transport) return { ok: false, error: 'Email is not set up here: SMTP_HOST is empty. Add the SMTP_* and MAIL_FROM settings (Vercel: Settings > Environment Variables) and redeploy.' };
    try { await transport.verify(); } catch (e) { return { ok: false, step: 'login', error: explain(e) }; }
    try {
        await transport.sendMail({ from, to, subject: 'UniCore test email', text: 'This is a test email from UniCore. If you can read it, verification and password-reset emails will work.' });
        return { ok: true };
    } catch (e) { return { ok: false, step: 'send', error: explain(e) }; }
}
module.exports = { send, test, explain, configured: !!transport };