# 🎮 E-Controller

**Turn your smartphone into a low-latency wireless Xbox 360 controller for Windows & Linux—no mobile app installation required.**

E-Controller streams mobile multi-touch and gyroscope inputs from any modern web browser to your PC over local Wi-Fi using an ultra-compact **16-byte binary WebSocket protocol** over a single unified port (`8765`). The lightweight Python daemon decodes packets in real time, injects native OS-level Xbox 360 controller events via **ViGEmBus** on Windows or **uinput** on Linux, and streams force-feedback rumble back to your phone.

> **[🎥 Insert 15-second split-screen demo GIF or screenshot here]**

---

## ✨ Engineering Highlights

- **Zero-Alloc 60Hz Binary Protocol:** Packs all 15 buttons, 2 triggers, and 4 thumbstick axes into a fixed **16-byte Little-Endian frame** (`0x01` input / `0x00` neutral) with **4-byte bidirectional rumble frames** (`0x02`), reusing pre-allocated buffers for zero per-frame GC pauses.
- **Unified Single-Port Server (`:8765`) + `--https` TLS:** Serves both the static PWA web client and the WebSocket endpoint on a single port via `websockets`, with optional auto-generated LAN SAN certificates (`--https`) to unlock mobile motion sensors on iOS Safari and Android Chrome.
- **Gyroscope Aiming & Tilt Steering:** Supports **Right Stick (Aim)** via angular velocity (`devicemotion`) and **Left Stick (Steer)** via device roll (`deviceorientation`), complete with `Hold LT (ADS)`, `Hold Clutch`, and `Always On` activation modes, anti-deadzone compensation, Y-axis invert, and one-tap recentering.
- **Haptic & Visual Rumble (iOS Safari Ready):** Pairs Android `navigator.vibrate` force feedback with an optional **Visual Rumble** perimeter glow vignette so iOS Safari players get immediate visual feedback on game impacts.
- **Quick-Settings Drawer & Screen Wake Lock:** Live, `localStorage`-persisted tuning for radial deadzone (`0%–25%`), stick sensitivity (`60%–140%`), response curves (`Linear` / `Precision`), haptics, visual rumble, and gyro settings, plus automatic Screen Wake Lock.
- **Anti-Stick Input Engine & Host Pre-Flight Checks:** Combines global `PointerEvent` tracking (`pointercancel`, `lostpointercapture`, `blur`, `visibilitychange`), a **250ms host watchdog**, deferred `P1`–`P4` slot allocation, smart LAN IP scoring, and OS driver/port pre-flight diagnostics.

---

## 🏗️ Architecture

```
┌────────────────────────────────────────────────────────┐
│              Smartphone Browser (Client)               │
│  • Multi-Touch (PointerEvents) + Gyro Engine           │
│  • Carbon & Volt UI · Quick-Settings · Visual Rumble   │
│  • Zero-alloc 60Hz 16-byte binary frame builder        │
└───────────────────────────┬────────────────────────────┘
                            │  HTTP(S) + Binary WS(S) on Single Port
                            │  16B Input ↑  /  4B Rumble (0x02) ↓
                            │  http(s)://<LAN_IP>:8765 · ws(s)://<LAN_IP>:8765
                            ▼
┌────────────────────────────────────────────────────────┐
│               Python Host Server (Daemon)              │
│  • Unified websockets HTTP(S) + WS(S) Server (:8765)   │
│  • Auto-generated LAN SAN TLS Certificates (--https)   │
│  • 250ms Watchdog & Neutral State Failsafe             │
│  • Auto-reconnecting P1–P4 slot allocation             │
└───────────────────────────┬────────────────────────────┘
                            │
                            │  Kernel-level Virtual Input Injection
                            ▼
        ┌───────────────────┴───────────────────┐
        │                                       │
     [Windows]                               [Linux]
  ViGEmBus (vgamepad)                  /dev/uinput (evdev)
        │                                       │
        └───────────────────┬───────────────────┘
                            │
                            ▼
┌────────────────────────────────────────────────────────┐
│                    PC Game / Steam                     │
│       Native Microsoft Xbox 360 Controller Event       │
└────────────────────────────────────────────────────────┘
```

---

## 🚀 3-Minute Quickstart

### Step 1: Install OS Virtual Gamepad Driver

#### Windows
Download and run the installer for **ViGEmBus**:
- 📥 **[Download ViGEmBus Setup (v1.22.0+)](https://github.com/nefarius/ViGEmBus/releases)**

#### Linux
Load the `uinput` kernel module and ensure user permissions:
```bash
sudo modprobe uinput
echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/99-uinput.rules
sudo udevadm control --reload-rules && sudo udevadm trigger
sudo usermod -aG input $USER
# Log out and back in for group permissions to apply
```

---

### Step 2: Clone & Set Up the Python Host

Clone the repository:
```bash
git clone https://github.com/AyushO5/E-Controller.git
cd E-Controller
```

#### Windows (PowerShell)
> **Note:** If script execution is restricted on your machine, run `Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser` before activating the virtual environment.

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r host/requirements.txt
```

#### Linux (Bash / Zsh)
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r host/requirements.txt
```

---

### Step 3: Launch & Connect Your Phone

Run the host daemon:

```bash
# Standard HTTP + WS mode (port 8765)
python host/main.py

# HTTPS + WSS mode (recommended to unlock Gyroscope on mobile browsers)
python host/main.py --https
```

1. **Firewall Notice:** When prompted by Windows Defender Firewall, check **both Private and Public networks** so your phone can reach port `8765` over Wi-Fi.
2. **Scan QR Code:** Scan the terminal QR code with your phone's camera (e.g. `http://192.168.1.X:8765`, or `https://192.168.1.X:8765` with `--https`).
   - *Using `--https`?* Accept the browser's self-signed certificate warning once (**Safari:** *Show Details → visit this website*; **Chrome:** *Advanced → Proceed*) to unlock the UI, secure WebSocket, and motion sensors on the same port.
3. **Start Playing:** Once connected, the host initializes your virtual controller, the HUD pill switches to **Connected [P1]**, and inputs register immediately in Steam and PC games!

---

## ⚙️ CLI Options

| Flag | Default | Description |
|---|---|---|
| `-p`, `--port` | `8765` | Unified HTTP(S) + WS(S) listening port |
| `--https` | Off | Enable HTTPS + WSS using an auto-generated self-signed LAN certificate (`host/certs/`) |
| `--ip <IP>` | Auto-detected | Override the LAN IPv4 address printed in the banner and QR code |
| `--host <IP>` | `0.0.0.0` | Network interface address to bind |
| `--mock` | Off | Force Mock Gamepad mode (logs controller events to console without OS driver) |

---

## 💡 Pro Tips

- **Add to Home Screen (PWA Mode):**
  - **iOS Safari:** Tap **Share** (`⎋`) → **Add to Home Screen**.
  - **Android Chrome:** Tap the menu (`⋮`) → **Install app** or **Add to Home screen**.
  - *Why?* Running as a standalone fullscreen PWA removes browser toolbars, prevents edge-swipe navigation, and maximizes thumbstick travel.
- **Tune Controls On the Fly:** Tap the gear icon (`⚙`) on the center HUD to adjust **Deadzone**, **Stick Sensitivity**, **Response Curve** (`Linear` vs. `Precision`), **Haptic Feedback**, **Visual Rumble**, and **Gyro Mode** without restarting.
- **Connect Before Starting Games:** While hotplugging works in most modern titles, some games and emulators (e.g. RPCS3, Dolphin) only enumerate controllers at startup. Connect your phone first, then launch the game.
- **Verify Input in Windows (`joy.cpl`):** Press `Win + R`, type `joy.cpl`, and press Enter. Select **Controller (XBOX 360 For Windows)** → **Properties** to inspect live axis and button telemetry.

---

## 🛠️ Troubleshooting

| Issue / Symptom | Probable Cause | Recommended Fix |
|---|---|---|
| **Phone browser times out or cannot reach URL** | Wi-Fi AP Isolation or Firewall blocking traffic | 1. Ensure your phone and PC are on the same Wi-Fi network (not Guest Wi-Fi).<br>2. Disable **AP / Client Isolation** on your router.<br>3. Allow inbound TCP port **8765** (or your custom `--port`) through Windows Firewall on Private & Public profiles. |
| **Gyroscope shows "Motion sensors blocked" or doesn't move** | Mobile browser requires a Secure Context (HTTPS) for LAN sensor access | 1. Restart the host with `python host/main.py --https`.<br>2. Open the `https://<LAN_IP>:8765` URL and accept the self-signed certificate warning once.<br>3. Tap a Gyro Mode in Quick Settings (`⚙`) and allow Motion & Orientation access when prompted. |
| **Controller missing in `joy.cpl` or games don't detect it** | ViGEmBus driver missing or phone not yet connected | 1. Verify [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) is installed on Windows.<br>2. Connect your phone first (the virtual controller attaches on first client connection so slot `P1` stays free when idle). |
| **Left stick moves Windows mouse cursor or clicks Desktop** | Steam "Desktop Configuration" intercepting XInput | Open Steam → **Settings** → **Controller** → **Desktop Layout** → **Edit** and disable or unbind desktop joystick mouse mappings. |
| **Controls feel delayed or jittery** | 2.4 GHz Wi-Fi congestion | Connect your PC via Ethernet and connect your phone to a **5 GHz** or **6 GHz** Wi-Fi band. |

---

## 🗺️ Roadmap

- [x] **Unified Single-Port Server & Self-Signed LAN HTTPS:** Single-port HTTP(S) + WS(S) daemon with automatic SAN certificate generation.
- [x] **Gyroscope Aiming & Tilt Steering:** Motion-controlled right-stick aiming and left-stick steering with clutch/ADS activation and anti-deadzone tuning.
- [x] **Visual Rumble for iOS Safari:** Edge-vignette screen pulse driven by host force-feedback packets.
- [ ] **Genre Layout Presets:** Instant switching between layout profiles (FPS, Arcade Fighter, Racing with analog slider triggers, and Sim Button Box).
- [ ] **Standalone Windows Executable (`.exe`):** Single-click pre-compiled bundle with a system-tray icon and automatic QR popup for zero-command setup.

---

## 📄 License

Distributed under the MIT License. See `LICENSE` for more information.
