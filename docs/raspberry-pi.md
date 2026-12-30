# Plan: moving the app to a Raspberry Pi

**Goal:** the app runs all the time on a small box at home, your Mac and phone just
open it in a browser, and your data exists in **3 copies in 2 places**:

1. the live database on the Pi,
2. daily backups copied to your Mac automatically,
3. one copy outside your home (an external drive kept elsewhere, or encrypted cloud storage).

The AI stays on your PC, and the Pi uses it whenever the PC is on, the same as now.

```
Phone / Mac ──Tailscale (encrypted)──> Pi: app + database ──Tailscale──> PC: Ollama (when on)
                                         │
                                         └── nightly backups ──> Mac ──> external drive
```

## What you need

| Part | Why |
|---|---|
| Raspberry Pi 5, 4 GB | The app uses under 150 MB, so there's room for Caddy, ntfy, and UpSnap next to it |
| Official 27 W USB-C power supply | With a weaker one, the Pi 5 limits its USB ports to 600 mA instead of 1.6 A, and an SSD can drop out in the middle of a write |
| Case with active cooler | Keeps it from throttling |
| USB 3.0 SSD, in a blue port | **Don't run a database on an SD card.** They wear out and corrupt. |
| Ethernet cable to the router | More reliable than Wi-Fi |

## 1. Set up the Pi (about 30 minutes)

1. Use **Raspberry Pi Imager** to install **Raspberry Pi OS Lite (64-bit)**
   onto the SSD. In the Imager's settings, set:
   - hostname `finance-pi`
   - your username (the same one as on your Mac, so `ssh finance-pi` works as it is;
     otherwise write `name@finance-pi` in the commands below)
   - your time zone
   - **SSH with a public key only, no password**
2. Boot it with no SD card in the slot, and SSH in. Then update it and turn on
   automatic security updates:
   ```bash
   sudo apt update && sudo apt full-upgrade -y
   ```
   ```bash
   sudo apt install -y unattended-upgrades git python3-venv rsync
   ```
   ```bash
   sudo dpkg-reconfigure -plow unattended-upgrades
   ```
3. Check the **time zone**. The app's "today" is the Pi's, so with the wrong one an
   evening purchase lands on tomorrow.
   ```bash
   timedatectl
   ```
   To change it: `sudo timedatectl set-timezone America/Los_Angeles`
4. Install **Tailscale** and sign in with the same account as your other devices:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   ```
   ```bash
   sudo tailscale up
   ```
   - Leave out `--ssh`. Tailscale's own SSH asks you to sign in again in a browser
     every 12 hours by default, which would stop the nightly backup copy. Your SSH
     key already works over Tailscale.
   - In the Tailscale admin console, open the Pi's menu and choose **Disable key
     expiry**. Otherwise the Pi drops off your network after some months, until you
     sign it in again.
5. **Don't forward any ports on your router.** Everything goes through Tailscale.

### Turn on memory limits

The service files cap how much memory the app may use, so it can't hurt whatever
else runs on the Pi. Raspberry Pi OS usually has that Linux feature switched off, and
then the caps silently do nothing. Check:

```bash
cat /sys/fs/cgroup/cgroup.controllers
```

If `memory` isn't in the list, add it to the kernel's options (all one line in that
file) and reboot, then check again:

```bash
sudo sed -i '1 s/$/ cgroup_enable=memory cgroup_memory=1/' /boot/firmware/cmdline.txt
```
```bash
sudo reboot
```

## 2. Install the app

```bash
git clone https://github.com/Feimma-111/Finance-Tracker.git
```
```bash
cd Finance-Tracker
```
```bash
python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt
```

**Python:** the 3.13 that comes with Raspberry Pi OS (Debian 13, "Trixie") is fine.
There's no need to install 3.15 with `uv`: the code uses nothing newer, and every
pinned package supports 3.13. Using the system's Python also means its security
fixes arrive with the automatic updates.

**Hash-pinned install (optional):** `requirements.txt` pins exact versions, and PyPI
doesn't let a published file be replaced, so that's enough here, `certifi` included.
`pip install --require-hashes` would add protection against a tampered package
index, but it's all or nothing: every package needs its hashes, for both the Mac and
the Pi, redone at each upgrade. If you ever do it, look at `/etc/pip.conf` first: if
it lists piwheels.org, pip may pick files from there that PyPI's hashes don't match.

Build the website on your **Mac**, then copy it over (it's faster than
installing Node on the Pi):

```bash
cd frontend && npm run build && cd ..
```
```bash
scp -r frontend/dist finance-pi:Finance-Tracker/frontend/
```

## 3. Move your data (about 5 minutes)

Do this **before** starting the app on the Pi. If it's already running there, stop it
first (`sudo systemctl stop finance-tracker`): copying over a database that's in use
can damage it.

1. **Quit the app on the Mac** (Finance Tracker.app, or its Terminal window), so
   nothing else writes to the database during the copy. Then look in its folder:
   ```bash
   ls "$HOME/Library/Application Support/Finance Tracker/"
   ```
   If there's a `finance.db-wal`, the newest changes are still in there and not in
   `finance.db`. Start the app, open it in the browser, and quit it again; that
   folds them in and the file goes away.
2. On the **Pi**, create the data folder and make it private:
   ```bash
   mkdir -p ~/.local/share/finance-tracker && chmod 700 ~/.local/share/finance-tracker
   ```
   Check that it's on the SSD. This should say `/dev/sda` and a number, not
   `/dev/mmcblk0` (an SD card):
   ```bash
   findmnt -no SOURCE,FSTYPE -T ~/.local/share/finance-tracker
   ```
   If the Pi boots from an SD card and the SSD is a separate drive, use a folder on
   the SSD instead, such as `/mnt/ssd/finance-tracker`, here and in the steps below.
   The drive has to be formatted as ext4, since exFAT can't keep files private.
3. On the **Mac**, copy the database over:
   ```bash
   scp "$HOME/Library/Application Support/Finance Tracker/finance.db" finance-pi:.local/share/finance-tracker/
   ```
   Your passcode, settings, and AI address move with it.
4. Keep the Mac's copy until you've checked that everything shows up on the Pi, but
   don't add anything to it: the two copies can't be merged.

## 4. Run it all the time

Three files in `deploy/` do this:

| File | What it does |
|---|---|
| `finance-tracker.service` | Starts the app at boot as your user (not root), restarts it if it crashes, and limits what it can touch. It listens on `127.0.0.1` only. |
| `finance-tracker-snapshot.service` | One run of `main.py --snapshot`: adds recurring charges that are due, makes the day's backup, and records net worth if everything could be priced. |
| `finance-tracker-snapshot.timer` | Does that every evening at 22:30, or when the Pi is next on. |

Copy them, then fill in your username and the data folder (change the folder in the
second command if yours is somewhere else):

```bash
sudo cp deploy/finance-tracker.service deploy/finance-tracker-snapshot.service deploy/finance-tracker-snapshot.timer /etc/systemd/system/
```
```bash
sudo sed -i "s|YOUR_DATA_DIR|$HOME/.local/share/finance-tracker|g; s|YOUR_USER|$USER|g" /etc/systemd/system/finance-tracker.service /etc/systemd/system/finance-tracker-snapshot.service
```

Check them (no output about these files means they're fine), then turn them on:

```bash
systemd-analyze verify /etc/systemd/system/finance-tracker.service /etc/systemd/system/finance-tracker-snapshot.service /etc/systemd/system/finance-tracker-snapshot.timer
```
```bash
sudo systemctl daemon-reload && sudo systemctl enable --now finance-tracker finance-tracker-snapshot.timer
```
```bash
sudo tailscale serve --bg 8000
```

Your app's new address is **https://finance-pi.<your-tailnet>.ts.net**. On your
phone, remove the old home-screen icon and install it again from the new
address. Each device signs in once more, with the same passcode.

Then retire the Mac's server: turn off its serve with
`tailscale serve --https=443 off`, and stop using Finance Tracker.app and
Finance Tracker.command. The Mac becomes just a browser.

**The AI's addresses.** In **Settings → AI analyst**, the PC's address keeps working.
The **backup** is probably still `http://localhost:11434`, which now means the Pi,
where there's no Ollama. Enter the laptop's Tailscale address instead (and set
`OLLAMA_HOST` on the laptop, as in the README), or clear it to have no backup.

### Next to Caddy, ntfy, and UpSnap

- **Port 8000** may be taken by something in Docker. `sudo ss -ltnp` lists what's in
  use. For another port, change `--port` in `finance-tracker.service` and in the
  `tailscale serve` command.
- **Port 443** on the Pi's Tailscale name can only belong to one of them.
  `tailscale serve` takes it before Caddy sees anything. To keep 443 for Caddy, use
  `sudo tailscale serve --bg --https=8443 8000` and open the app at `:8443`.
- **Through Caddy instead:** `reverse_proxy 127.0.0.1:8000` is all it needs. If Caddy
  is in Docker, it needs `network_mode: host`, because the app only listens on the
  Pi itself. Don't make the app listen on `0.0.0.0` to get around that.

## 5. Backups to the Mac, plus one copy elsewhere

The Pi makes a backup every day. `deploy/pull-backups.sh` copies the new ones to
`~/Library/Application Support/Finance Tracker/pi-backups` on your Mac, readable only
by you. It checks that each one is intact, and fails if the newest is more than
2 days old.

```bash
./deploy/pull-backups.sh
```

If the Pi's name or data folder is different, put them in front:
`PI_HOST=name@finance-pi PI_DATA_DIR=/mnt/ssd/finance-tracker ./deploy/pull-backups.sh`

To run it every day, follow the instructions at the top of the script. Two things to
know:

- The daily job can't type a passphrase, so it needs an SSH key without one.
- If the Mac is asleep at that time, that day is skipped. The next run copies
  everything it missed, and the Pi keeps 30 days.

After that, back up the Mac (Time Machine to an external drive) or copy the folder to
encrypted cloud storage now and then. That's the third copy.

## 6. Check that it all works

| Check | How | What you should see |
|---|---|---|
| Power and heat | `vcgencmd get_throttled` | `throttled=0x0`. Anything else means low voltage or too hot, now or since it booted. |
| The SSD | `sudo dmesg \| grep -iE "usb.*reset\|I/O error"` | Nothing |
| The app | `systemctl status finance-tracker` | `active (running)`, and a `Memory:` line with a max of 400M |
| Private files | `ls -l ~/.local/share/finance-tracker` | `-rw-------` on every `finance.db` file |
| Saving through Tailscale | On the phone, with Wi-Fi off: add a transaction, edit it, delete it, tap **Undo** | Each one works |
| The daily run | `sudo systemctl start finance-tracker-snapshot`, then `journalctl -u finance-tracker-snapshot -n 5` | It says net worth was recorded |
| The timer | `systemctl list-timers finance-tracker-snapshot.timer` | Next run: today or tomorrow at 22:30, your time |
| Backups | `./deploy/pull-backups.sh` on the Mac | "1 new backup(s)" or more, and today's date |
| Offline | `sudo systemctl stop finance-tracker`, open the app on the phone, then `start` it again | What you last saw, with a note; then fresh data |
| After a power cut | `sudo reboot`, wait 2 minutes, open the app on the phone | It's back without you doing anything |

## Updating the app later

```bash
cd ~/Finance-Tracker && git pull && .venv/bin/python -m pip install -r requirements.txt
```
```bash
sudo systemctl restart finance-tracker
```

If the update changed the website, build `frontend/dist` on the Mac and `scp` it
over again before restarting. If it changed a file in `deploy/`, repeat the copy and
`sed` commands from step 4, then `sudo systemctl daemon-reload`.

Commands you run by hand on the Pi (`main.py --list-backups`, `--reset-passcode`) use
`~/.local/share/finance-tracker` by themselves. If your data is somewhere else, add
`--db /mnt/ssd/finance-tracker/finance.db`.

## Security notes

- Nothing is exposed to the internet: `tailscale serve`, never `funnel`. Automatic
  updates keep the OS patched, but not Docker images. Update those yourself.
- **Other apps on the same address can see your sign-in.** Browsers don't separate
  cookies by port, so ntfy or UpSnap on another HTTPS port of
  `finance-pi.<your-tailnet>.ts.net` is sent the app's session cookie too, and
  whoever has that cookie is signed in. Only put software there that you trust.
- The SSD isn't encrypted by default, and the 6-digit passcode doesn't protect the
  file itself: whoever takes the drive can read it. It stays at home, but if you want
  encryption at rest like FileVault, set up LUKS on the SSD. That's an extra step and
  it means typing a password at each boot, so it's optional. The Mac's copies are
  covered by FileVault if that's on.
