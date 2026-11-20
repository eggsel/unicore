# UniCore on Linux Mint: transfer and setup guide

This guide moves UniCore from your Windows PC to a Linux Mint computer and gets it running.
Open a terminal on Mint (Ctrl+Alt+T) and follow the steps in order.

## 1. Install Node.js 22 and Git

Mint's own `nodejs` package is too old, so use NodeSource:

```bash
sudo apt update
sudo apt install -y git curl ca-certificates unzip
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v      # should print v22.x
npm -v
```

## 2. Get the code onto the Mint computer

**Option A: GitHub (best, because updates are easy).**
On Windows, in your project folder, save everything including deleted files, then push:

```powershell
git add -A
git commit -m "UniCore v3: assets, QR proof, anonymous reports CRM"
git push
```

On Mint:

```bash
cd ~
git clone https://github.com/eggsel/unicore.git
cd unicore
```

If the repository is private, Git asks for your GitHub username and a Personal Access Token as the password
(GitHub > Settings > Developer settings > Personal access tokens).

**Option B: the zip file.** Copy `unicore.zip` to Mint with a USB stick (or `scp`), then:

```bash
mkdir -p ~/unicore && unzip ~/Downloads/unicore.zip -d ~/unicore
cd ~/unicore
```

Check the files: `ls -a` should show `server.js`, `campus.js`, `db.js`, `mail.js`, `package.json`,
`schema.sql`, `.env.example`, `.gitignore` and a `public` folder (with an `img` folder inside).
Never commit your real `.env`: the included `.gitignore` already excludes it.

## 3. Set up the database (Supabase)

Open your project at supabase.com > **SQL Editor** > **New query**.

* Upgrading from the old Reddit-style version: paste and run **`reset.sql`** first. It deletes the old UniCore tables.
* Then paste and run **`schema.sql`** (all of it). It creates the tables, sample departments and assets,
  the security rules and the `evidence` storage bucket.

Old data does not carry over because the structure changed.

If you already ran an earlier `schema.sql` (before asset photos or unit counts were added), run **`migrate_quantity.sql`** once instead. It adds the `quantity` column (how many identical units an asset has), the photo column, some indexes and the stricter upload types. It is safe to run again. On a fresh database, `schema.sql` already includes all of it.

## 4. Fill in your settings

```bash
cp .env.example .env
nano .env          # Ctrl+O then Enter to save, Ctrl+X to exit
```

| Setting | What to put |
|---|---|
| `DATABASE_URL` | Supabase > Connect > **Transaction pooler** string (port 6543), with your real database password |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase > Project Settings > API (the service role key is long, about 200 characters, and secret) |
| `JWT_SECRET` | Any long random text. Generate one: `openssl rand -hex 32` |
| `ADMIN_USER`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first admin account. It is created once, on first start |
| `BASE_URL` | The address people type to open the site (see step 6). For now `http://localhost:3000` |
| `SMTP_*`, `MAIL_FROM` | Your email sender (below) |

**Gmail as the sender:** turn on 2-Step Verification for the Gmail account, then create an **App password**
(Google Account > Security > App passwords). Use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`,
`SMTP_USER=your gmail address` and the 16-character app password as `SMTP_PASS`.

No email settings yet? The app still works. The verification and password reset links are printed in the
terminal where the server runs, so you can copy them by hand while testing.

## 5. Install and start

```bash
cd ~/unicore
npm install
npm run dev
```

You should see `Connected to the database.` and `Default admin created: admin`.
Open **http://localhost:3000** in Firefox. You land on the login page. Log in with `ADMIN_USER` and `ADMIN_PASSWORD`.

First steps as admin:
1. Admin > **Departments**: set a head for each department.
2. Assets page > **Add asset** (use **Generate ID**, then print the QR from the popup or from **QR labels**).
3. Ask people to register. Each one verifies their email, then you approve them in Admin > **Approvals**.

## 6. Use it from phones and other computers on the same Wi-Fi

```bash
hostname -I                     # shows your Mint PC's address, for example 192.168.1.20
sudo ufw allow 3000/tcp         # only needed if the firewall is on (sudo ufw status)
```

Edit `.env` and set `BASE_URL=http://192.168.1.20:3000`, then restart the server (Ctrl+C, `npm run dev`).
QR codes and email links are built from `BASE_URL`, so **generate or reprint QR labels after changing it**.
Ask your router to always give the Mint PC the same address, otherwise old QR codes break when it changes.

The in-app camera scanner only works on `https://` pages or on `localhost`, because browsers block cameras
on plain `http`. On phones, scan the QR with the phone's normal camera app: it opens the scan page and
shows the actions. For a proper https address, use Vercel (the project already includes `vercel.json`) or a
tunnel such as Cloudflare Tunnel.

## 7. Keep it running after you close the terminal (optional)

Find your username with `whoami`, then create the service:

```bash
sudo nano /etc/systemd/system/unicore.service
```

```ini
[Unit]
Description=UniCore
After=network-online.target
Wants=network-online.target

[Service]
User=YOURUSER
WorkingDirectory=/home/YOURUSER/unicore
ExecStart=/usr/bin/node --env-file=.env server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now unicore
sudo systemctl status unicore        # should say active (running)
journalctl -u unicore -f             # live log (also shows email links if SMTP is not set)
```

After editing `.env` or updating the code: `sudo systemctl restart unicore`.

## 8. Updating later

```bash
cd ~/unicore
git pull
npm install
sudo systemctl restart unicore       # or Ctrl+C and npm run dev
```

## Optional: run the database on the Mint PC instead of Supabase

```bash
sudo apt install -y postgresql
sudo -u postgres psql -c "CREATE USER unicore WITH PASSWORD 'pick-a-password';"
sudo -u postgres psql -c "CREATE DATABASE unicore OWNER unicore;"
sed '/INSERT INTO storage.buckets/,/ON CONFLICT (id) DO NOTHING;/d' schema.sql > schema_local.sql
psql postgresql://unicore:pick-a-password@localhost/unicore -f schema_local.sql
```

Then set `DATABASE_URL=postgresql://unicore:pick-a-password@localhost:5432/unicore` in `.env`.
Photo and video attachments on reports need Supabase Storage, so without Supabase the report form works but
attachments are unavailable.

## Troubleshooting

| You see | Fix |
|---|---|
| `node: bad option: --env-file` | Node is too old. Redo step 1 and check `node -v` |
| `Cannot find module 'express'` | Run `npm install` inside the `unicore` folder |
| `connect ECONNREFUSED 127.0.0.1:5432` | `DATABASE_URL` was not loaded. Start with `npm run dev` and check `.env` is in the same folder |
| `Tenant or user not found` | Wrong Supabase connection string or username. Copy it again from Connect > Transaction pooler |
| `EADDRINUSE: address already in use` | Another copy is running. Stop it, or change `PORT` in `.env` |
| Emails never arrive | Check `SMTP_*` and the spam folder. Without SMTP the links appear in the server terminal |
| QR code opens the wrong address | Fix `BASE_URL`, restart, reprint the labels |
| Camera will not start in the scanner | Use https or localhost, or scan with the phone's camera app |
| Photo upload fails | `SUPABASE_SERVICE_ROLE_KEY` is missing or wrong, or the `evidence` bucket does not exist |
| Login says "waiting for admin approval" | Normal. Approve the person in Admin > Approvals |

## Pictures and backgrounds

Built-in illustrations live in `public/img/`: `hero.svg` (page banners), `auth.svg` (login side panel), `pattern.svg`
(page background) and `type-equipment|lab|room|facility|service.svg` (shown on an asset that has no photo).

To use real photos, drop files in `public/img/` named `hero.jpg` and `auth.jpg`. They are picked up automatically on top of
the built-in art, and the SVGs remain as fallback. For one asset, admins can upload a photo or paste an https link to any
web image in Edit. Links must end in .jpg, .png, .webp, .gif or .avif, or come from Unsplash, Pexels, Wikimedia or Pixabay.

## Production checklist (Vercel)

* Set `JWT_SECRET` (long random text) and `ADMIN_PASSWORD`. The server refuses to start in production without a JWT secret.
* After deploying this version everyone is signed out once (login tokens are now tied to the password).
* The QR scanner uses the browser's built-in detector when available; otherwise it loads `public/vendor/jsQR.js`
  (copy the file from the `jsqr` npm package, `dist/jsQR.js`) or falls back to a CDN.
