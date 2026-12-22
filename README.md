# Wire bender

A 3D wire bending machine built from a recycled Ender 3 printer and an ESP32, with a browser control page and a full 3D
simulator. You can try the simulator without building anything.

![The simulator after bending a phone stand](docs/simulator.png)

> **Status:** the firmware compiles and the simulator is tested, but this version has not been run on a real machine yet.

## Try the simulator

**[Open it in your browser](https://jacob-kydd.github.io/wire-bender/)**. Nothing to install.

To run it on your own computer, which you need for a real bender or for making shapes with Claude, you need [Node.js](https://nodejs.org) 26 or newer.

    cd web
    npm install
    npm start

Open http://localhost:8080. Pick a preset and press **Run in the simulator**, or drive the machine by hand from the
**Manual** tab with the keyboard or a PS5 controller. Programs can be short words (`F40 B90 Z-90`) or G-code (`G1 X40`).
See [web/README.md](web/README.md) for all the controls.

Making shapes from a description or photo needs a Claude API key, which goes in `web/.env`. Everything else works without one.

## Build the machine

Download [docs/build-guide.html](docs/build-guide.html) and open it in a browser. It covers stripping the printer, what to
buy, assembly, wiring, calibration and going up to thicker wire.

**The power supply uses mains voltage, and the head can pinch.** Read the safety notes in the guide, and fit the physical
emergency stop. The stop buttons on the web page depend on Wi-Fi.

## Load the firmware

Open `esp32_wire_bender/esp32_wire_bender.ino` in the Arduino IDE, with:

- the **esp32** boards package by Espressif, board **ESP32 Dev Module**
- the **AccelStepper** and **ESP32Servo** libraries

Set your own Wi-Fi password before you upload: copy `secrets.example.h` to `secrets.h` in the same folder and edit it. Git
ignores `secrets.h`. Without it the firmware still compiles, but with the default password from this repo, which is public.

## What is where

| Folder | Contents |
|---|---|
| `docs/` | The build guide |
| `esp32_wire_bender/` | ESP32 firmware |
| `web/` | Control page, simulator and tests, in TypeScript (`npm test`) |

The build guide contains a copy of the firmware, and `web/public/bend.ts` and `sim.ts` repeat its limits and moves. If
you change the firmware, update those too.

## Credits

The mechanical design and the bending sequence come from the
[Arduino 3D Wire Bending Machine](https://howtomechatronics.com/projects/arduino-3d-wire-bending-machine/) by
How To Mechatronics. Get the 3D-printed parts from that page; they are not included here. The firmware, web page and
simulator were written for this project.

[MIT license](LICENSE)
