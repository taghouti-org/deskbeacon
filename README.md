<p align="center"><img src="assets/logo.png" width="120" alt="Deskbeacon logo"></p>

# Deskbeacon

A team status board for a spare monitor. Start with just your logo and screen mirroring, then switch on what you need: a request queue, a ticket system with waiting times, and a phone page people reach by scanning a QR code.

![The board with the queue on: availability on the left, the queue on the right](docs/screenshots/board.png)

## Contents

- [What it does](#what-it-does)
- [Step 1 — Install: a logo board with screen mirroring](#step-1--install-a-logo-board-with-screen-mirroring)
- [Step 2 — Add the queue](#step-2--add-the-queue)
- [Step 3 — Tickets, request types and waiting times](#step-3--tickets-request-types-and-waiting-times)
- [Step 4 — Phone access with a QR code](#step-4--phone-access-with-a-qr-code)
- [Step 5 — Make it yours: name, logo, colours](#step-5--make-it-yours-name-logo-colours)
- [Everyday use](#everyday-use)
- [Chart values](#chart-values)
- [How the phone page works](#how-the-phone-page-works)
- [Security model](#security-model)
- [Files and settings](#files-and-settings)
- [Project layout](#project-layout)
- [Requirements and limits](#requirements-and-limits)
- [Troubleshooting](#troubleshooting)

## What it does

| Area | What you get |
| --- | --- |
| Board | Full screen on the monitor you pick. Shows your logo, or the queue with the team's availability. |
| Screen mirroring | Show another monitor live on the board. Hold Shift and move the mouse to draw on it; lines vanish after 5 seconds. |
| Console | The back office. Also drops down from the top of the screen on a global shortcut (default Ctrl + Alt + Shift + Enter). |
| Queue: tasks | Requests with a description, a requester and a status (Waiting, In progress, Blocked, Done). Reorder by drag and drop. |
| Queue: tickets | Numbers only. People take a ticket, optionally choosing a type of request; the team presses **Next**. |
| Waiting times | Set minutes per request type; the board and phones show how long each request should wait and how long is left for the current one. |
| Phone access | A QR code and access code on the board, changed at the interval you choose. Phones can view the queue, add a request or take a ticket, and buzz. |
| Notifications | Desktop notification, chime and tray badge for the team; push notifications to the requester's phone. |
| Your look | Your name, logo and colours on the board, in the tray and on the phone page. |
| Tray and service | Lives in the tray, starts at login, restarts on a crash. |

Every screenshot below comes from a demo run with made-up data.

## Step 1 — Install: a logo board with screen mirroring

This is all you need for a board that shows your logo and can mirror a screen. No server, no queue.

Needs a recent Node.js (developed with v25) and a Linux desktop session.

```sh
git clone https://github.com/taghouti-org/deskbeacon.git
cd deskbeacon
npm install
npm start
```

On Ubuntu, Electron refuses to start until its sandbox helper is owned by root. Either fix that once (and again after any `npm install` that reinstalls Electron):

```sh
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

or start it without the sandbox, which is acceptable here because the app only loads its own local files:

```sh
./node_modules/.bin/electron --no-sandbox .
```

The console opens, and the board appears full screen on a second monitor with the logo in the middle.

| Board | Console |
| :---: | :---: |
| ![Board showing only the logo](docs/screenshots/board-logo.png) | ![Console with the queue off](docs/screenshots/console-queue-off.png) |

1. **Pick the monitor** for the board under **Board monitor**.
2. **Mirror a screen:** under **Mirror a screen on the board**, click the preview of the monitor to show. Click it again, or **Stop mirroring**, to return to the logo.
3. **Draw on it:** hold Shift (either one) and move the mouse on the mirrored monitor. Lines appear on the board only and fade after 5 seconds.

To start it automatically at login, hidden in the tray:

```sh
./packaging/install-service.sh            # install or update the user service, and start it
./packaging/install-service.sh --remove   # stop and remove it
```

Everything on a mirrored monitor is visible to anyone who can see the board. The picture stays on this machine, and mirroring is never restored by itself when the app starts.

## Step 2 — Add the queue

Click **Queue: off** at the top of the console to turn the queue on. The board switches from the logo to two halves: availability on the left, the queue on the right.

![Console with the queue on: settings on the left, tasks on the right](docs/screenshots/console.png)

- **Add a task:** type what needs doing, optionally who asked, pick a status and press **Add**.
- **Work through it:** change a task's status, or press **Next** to finish the current one and start the next waiting one. Only one task is In progress at a time.
- **Reorder:** drag the ⠿ handle, or use the arrows.
- **Availability:** switch between **Available** and **Do not disturb**, with an optional message such as "Back at 14:00".

Turning the queue off again brings back the logo board; your tasks are kept.

## Step 3 — Tickets, request types and waiting times

For a counter-style queue where nobody types anything, open **Settings** and choose **Tickets** under **Kind of queue**.

![Settings: kind of queue, request types with minutes, and waiting time](docs/screenshots/settings-tickets.png)

- **Request types** (optional): add the kinds of request you handle, for example "Accounts" and "Hardware". People pick one when they take a ticket. With no type, they simply take a ticket.
- **Waiting time** (optional): turn **Estimates** on and give each type its usual duration in minutes. Types left empty use the default.

Back on the **Queue** tab, the console becomes a single big **Next** button:

![Console in ticket mode: the number being served, a Next button, and the waiting tickets](docs/screenshots/console-tickets.png)

- **Next** finishes the current ticket and calls the following one.
- **Issue a ticket** hands out a number for someone at the desk, one button per type.
- **✕** removes a no-show.
- **Reset numbering** starts again from #001 once nobody is waiting.

The board shows the number being served, how long is left, and each waiting ticket with its estimated wait:

![Board in ticket mode with waiting times](docs/screenshots/board-tickets.png)

Waiting times also work for tasks: every task then counts for the default number of minutes.

## Step 4 — Phone access with a QR code

To let people join from their phone, the queue needs a small public server. It is a single nginx that serves the page and runs its API; the Helm chart is in [`chart/deskbeacon`](chart/deskbeacon).

1. In the console, open **Settings → Phone access** and copy the **Server key**. It is the public half of a key pair created on first run; it is not a secret.
2. Install the chart on your Kubernetes cluster with that key and your host name:

   ```sh
   helm install deskbeacon ./chart/deskbeacon \
     --set publicKey="<paste the server key>" \
     --set ingress.enabled=true \
     --set ingress.host=queue.example.com \
     --set ingress.tls.clusterIssuer=letsencrypt
   ```

3. Back in **Settings → Phone access**, enter the address (`https://queue.example.com`).
4. Choose how often the access code changes (**New access code every … minutes**, 5 by default).
5. In the left column, click **Turn on phone access**. The status turns to **Online** and the board shows the QR code, the access code and a countdown.

What people see on their phone:

| Access code | Tasks: queue and your request | Tickets: take a ticket | Phone access off |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/phone-login.png" width="200" alt="Access code screen"> | <img src="docs/screenshots/phone-queue.png" width="200" alt="Queue with the visitor's own request"> | <img src="docs/screenshots/phone-ticket.png" width="200" alt="A ticket with its estimated wait"> | <img src="docs/screenshots/phone-denied.png" width="200" alt="Remote requests are denied"> |

- Scanning opens the page with the code prefilled; it can also be typed by hand.
- When the code changes, every phone is signed out and has to scan again. Their request or ticket is remembered on the phone and reappears.
- In ticket mode a phone holds one ticket at a time.
- Turning phone access off (or the queue off) hides the QR code and shows phones "Remote requests are denied — please visit the office or use the official channels", within a few seconds and without reloading.
- If the app is not running, no code is valid.

## Step 5 — Make it yours: name, logo, colours

Open **Settings → Appearance**.

![Settings: name, logo and colours](docs/screenshots/settings.png)

- **Name:** shown in the board's header and on the phone page.
- **Logo:** **Choose a logo…** accepts PNG, JPEG, WebP, SVG or GIF. It replaces the logo on the board, in notifications, in the tray (with its unread count) and on the phone page. **Use the default** goes back.
- **Colours:** accent, available, do not disturb, highlights and background. Changes apply at once on the board, the console and phones. **Reset colours** restores the defaults.

Nothing here needs a rebuild or a redeploy: the app sends the name, colours and logo to the phone page by itself.

## Everyday use

### Mirroring with the queue on

![Mirroring with the queue on: a slim strip with status, current number, waiting count and QR code; the mirrored screen takes the rest](docs/screenshots/board-mirror.png)

A slim strip keeps the status, the current number, the waiting count and the QR code next to the mirrored screen. **Hide left panel** gives the mirrored screen the whole board. With the queue off, it always takes the whole board. (In this demo the "mirrored screen" is a still picture of the console.)

A red **MIRRORING LIVE** pill in the console, a red dot on the tray icon and a **Stop mirroring** tray item make it hard to leave on by accident.

### Drop-down console

![The drop-down panel: the same console without a title bar, across the top of the screen](docs/screenshots/dropdown.png)

Press the shortcut anywhere to drop the console from the top of the screen the mouse is on; press it again, press Esc, or click **Hide** to dismiss it. Change or disable the shortcut under **Drop-down shortcut**. If another application already uses a combination, the console says so and keeps the previous one.

### Notifications and buzz

- **To the team:** a system notification, a chime, a flashing row and a count on the tray icon when a phone adds a request or buzzes. Turn them off with **Notifications: on/off**.
- **To the requester:** the page shows an alert while it is open. If they allow notifications, their phone also gets push notifications with the page closed: number assigned, next, your turn, done, on hold, removed.
- **Buzz:** the bell on a phone request buzzes that person ("please come to the desk"). On the phone, **Buzz the team** nudges the team, once a minute at most and never on Do not disturb.

### Tray and full screen

Closing the console hides it; the app keeps running. The tray menu switches the queue, availability, board, phone access, notifications and mirroring, and quits the app. **⛶ Full screen** makes the console full screen, where the button becomes **Hide**; the tray's first item brings it back as a normal window.

| Idle | 3 new from phones | Mirroring a screen |
| :---: | :---: | :---: |
| <img src="assets/tray/tray.png" width="48" alt=""> | <img src="assets/tray/tray-3.png" width="48" alt=""> | <img src="assets/tray/tray-live.png" width="48" alt=""> |

### Running as a service

`./packaging/install-service.sh` installs a systemd user service (`deskbeacon.service`) tied to the graphical session. It adds `--no-sandbox` by itself when the sandbox helper has not been fixed. After changing the code: `systemctl --user restart deskbeacon.service`. Logs: `journalctl --user -u deskbeacon.service`.

## Chart values

| Value | Default | Meaning |
| --- | --- | --- |
| `publicKey` | `""` | **Required.** The desktop app's server key, `"<x>.<y>"`. While empty the server refuses every sync. |
| `replicaCount` | `1` | Keep at 1: the queue state is held in memory by a single nginx. |
| `image.repository`, `image.tag` | `nginxinc/nginx-unprivileged`, `stable` | Any unprivileged nginx image that ships the njs module. |
| `service.type`, `service.port` | `ClusterIP`, `80` | Service in front of nginx. |
| `ingress.enabled` | `false` | Create an Ingress. |
| `ingress.className` | `""` | IngressClass; empty means the cluster default. |
| `ingress.host` | `queue.example.com` | Public host name of the page. |
| `ingress.annotations` | `{}` | Extra annotations, for example an IP allowlist. |
| `ingress.tls.enabled` | `true` | Serve HTTPS. Phones need it for notifications. |
| `ingress.tls.secretName` | `""` | Certificate secret; defaults to the host name. |
| `ingress.tls.clusterIssuer` | `""` | cert-manager ClusterIssuer to issue the certificate; empty if you provide the secret. |
| `clientIpHeader` | `X-Real-IP` | Header carrying the real client address, used for rate limiting. |
| `rateLimit.login`, `rateLimit.submit` | `30r/m` | Sign-in attempts, and submissions plus buzzes, per client address. |
| `resources`, `podAnnotations`, `nodeSelector`, `tolerations`, `affinity` | see `values.yaml` | The usual pod settings. |

The chart contains no secret. The private key stays on the desktop, in `~/.config/deskbeacon/`. Name, logo, colours, queue type, request types and the code interval are all set in the desktop app, not in the chart.

## How the phone page works

```mermaid
flowchart LR
    subgraph desk["Team machine"]
        app["Deskbeacon app<br/>(source of truth)"]
        board["Board<br/>(full screen)"]
    end
    subgraph cluster["Your cluster"]
        nginx["nginx + njs<br/>(chart/deskbeacon)"]
    end
    phone["Phones"]
    pushsvc["Browser push services"]

    app -- "signed sync every 3 s:<br/>queue, valid code, look" --> nginx
    nginx -- "new requests, buzzes" --> app
    app --> board
    phone -- "scan QR, view, add, buzz" --> nginx
    app -- "push notifications" --> pushsvc --> phone
```

- The app is the source of truth. Every 3 seconds it sends the public view of the queue, the currently valid access code and its look to the server, and collects what phones submitted.
- The server keeps everything in memory. If its pod restarts, the app sends everything again within seconds and phones have to scan again.
- Push notifications are sent by the app directly to the phone's push service. The server sends nothing.

## Security model

- **Access code:** 6 characters from a 31-character alphabet, rotated at the interval you set. A phone's session is derived from the code it used, so it stops working the moment the code rotates or expires.
- **Signed sync:** the app signs each sync with an ECDSA P-256 private key that never leaves the desktop. The server only holds the public half, so no secret has to be stored in a chart or a repository.
- **What phones can do:** view the queue, add a request or take a ticket, buzz. They cannot change statuses or order. Sign-in, submitting and buzzing are rate-limited.
- **Without a valid code** the server only says whether phone access is open, and gives the name, colours and logo to draw the page.
- **Draw mode** reads the X server's raw input stream to see the Shift key in other applications. It runs only while mirroring with draw mode on, and looks only at the two Shift keys.
- **Mirroring** is local: the picture goes from one monitor to another on the same machine.

## Files and settings

Everything is under `~/.config/deskbeacon/`:

| File | Content |
| --- | --- |
| `state.json` | Tasks or tickets, availability, chosen monitor, queue settings, colours, phone access, shortcut |
| `logo.json` | Your logo and the tray icons made from it (only when you chose one) |
| `remote-key.json` | Private key that signs the sync with the server (created on first run) |
| `push-key.json` | Key pair used to send push notifications (created on first run) |

None of these belong in a repository. Running the console from another machine creates a new `remote-key.json`; put its server key in the chart's `publicKey`. Losing `push-key.json` only means phones subscribe again with their next request.

## Project layout

| Path | What |
| --- | --- |
| `src/main.js` | Main process: state, windows, tray, monitors, actions, notifications |
| `src/remote.js` | Sync with the phone page, access-code rotation, QR code |
| `src/push.js` | Push notifications to phones (Web Push) |
| `src/pen.js` | Shift-to-draw on the mirrored screen |
| `src/eta.js` | Waiting-time estimates, shared by the app, the console and the board |
| `src/brand.js` | Applies the chosen logo and colours to a window |
| `src/admin.html`, `src/admin.js` | Console (also used by the drop-down panel) |
| `src/display.html`, `src/display.js` | Board |
| `src/preload.js` | Bridge between the windows and the main process |
| `src/theme.css` | Default colours and fonts |
| `assets/` | Default logo (SVG and PNG) and tray icons |
| `packaging/install-service.sh` | Installs the auto-start user service |
| `chart/deskbeacon/` | Helm chart for the phone page: nginx configuration, the page (`files/web`) and its API (`files/njs`) |
| `docs/screenshots/` | Images used in this README |

## Requirements and limits

- **Linux with X11.** Screen mirroring, monitor matching and draw mode were built for X11 and use `xrandr` and `xinput`. On Wayland, screen capture asks for permission each time and draw mode does not work.
- **Tray icon on GNOME** needs the AppIndicator extension (enabled by default on Ubuntu).
- **Waiting times are estimates**: they add up the minutes you set, and assume one request is handled at a time.
- **iPhone push** only works once the page has been added to the Home Screen; this path has not been tested on a real device.
- **Push and buzz need the app running**: it is the sender.
- **Mirroring** carries no sound, and a 16:9 screen gets thin black bars next to the status strip.
- **One team per server**: the chart serves a single board.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `The SUID sandbox helper binary was found, but is not configured correctly` | See [Step 1](#step-1--install-a-logo-board-with-screen-mirroring): fix the helper's owner or start with `--no-sandbox`. |
| Phone access shows "Not set up" | Enter the address of your server in **Settings → Phone access**. |
| Phone access shows "The server rejected this app's key" | The chart's `publicKey` does not match this machine's server key. |
| Phone access shows "Server did not answer" | No route to the server, or its pod is down. |
| The logo does not change on phones | Very large logos are not sent to the phone page; use a simpler image. |
| The shortcut does nothing | Another application owns it: the console's **Drop-down shortcut** section shows the error. Pick another combination. |
| No tray icon | The AppIndicator extension is disabled, or the service started before the desktop was ready: `systemctl --user restart deskbeacon.service`. |
| Drawing does nothing | `xinput` or `stdbuf` is missing, draw mode is off, or the mirrored screen could not be matched to a monitor (the console says so). |
