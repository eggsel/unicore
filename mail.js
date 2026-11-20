// Email sender (SMTP via nodemailer). Without SMTP settings, important links are printed in the server console.
const nodemailer = require('nodemailer');
const host = process.env.SMTP_HOST, port = +(process.env.SMTP_PORT || 587);
const transport = host ? nodemailer.createTransport({ host, port, secure: port === 465,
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
module.exports = { send, configured: !!transport };
