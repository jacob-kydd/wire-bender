# Wire bender web page

Written in TypeScript. Needs Node.js 26 or newer.

Runs on your computer and talks to the ESP32 over Wi-Fi. The firmware is unchanged.

    npm install
    npm start          # then open http://localhost:8080

Node runs the server's TypeScript as it is. Browsers can't, so `npm start` first compiles the page into `build/`, which git
ignores. After changing the page, run `npm run build` and refresh. `npm test` checks the types and then runs the tests.

It opens on the simulator, so no machine is needed to try it.

Pushing to `main` publishes the simulator to [GitHub Pages](https://jacob-kydd.github.io/wire-bender/). There is no server
there, so that copy hides the real bender and the Claude shapes. `npm run site` builds the same files into `site/`. If the
page needs a new file from three.js, add it to `FILES` in `server.ts` and to the `site` script.

## The 3D simulator

The model moves the way the firmware moves the real machine. Drag to turn it, scroll to zoom, or use **Head** for a
close-up of the pin. **Speed** and **Pause** let you study a bend. Drive it from the **Manual** tab, the command line or
the program box. It warns when the bent wire would run into part of the machine.

Gear sizes and centre distances match the build guide. The other parts are placed to look right, so don't measure from it.

Programs can be F/B/Z words or G-code. Moves are always relative:

    G1 X40     feed 40 mm             F40
    G1 Y90     bend 90 degrees        B90
    G1 Z-90    rotate the head        Z-90
    G4 P500    wait 500 ms            P500
    G28        home the bender        H
    G28 Z      head back to zero      R

The page turns G-code into F/B/Z words before sending it, because that is what the bender's firmware reads.

## Keyboard and PS5 controller

Open the **Manual** tab. The keyboard is the default, and a switch there changes to a controller. The key for each move is
shown on its button. Moves only work on that tab.

| Move | Keyboard | PS5 |
|---|---|---|
| Feed, hold to repeat | W | D-pad up |
| Bend − / + | A / D | D-pad left / right |
| Turn head − / + | Q / E | L1 / R1 |
| Head back to zero | R | Square |
| Home | H | Triangle |
| Step size | S | Cross |
| Pause (simulator) | P | Options |
| **Stop** | Space, or Esc on any tab | Circle |
| Turn the 3D view | drag | Right stick |

The browser only reads the controller while the page is showing, so its stop button does nothing when the page is hidden.

## Shapes from a description or photo

These use the Claude API, which is paid for separately from a claude.ai chat. The server needs an API
key from the [Claude Console](https://platform.claude.com/settings/keys). Copy `.env.example` to `.env` and put the key in it:

    ANTHROPIC_API_KEY=your-key

Git ignores `.env`, and the server never sends the key to the browser. A new key works straight away; restart the server
after changing one. If the same setting exists in your system's environment, that one is used instead.

The description and photo are sent to Anthropic. The model used, Claude Opus 5.6, requires 30-day data retention.
Claude returns points in millimetres. `public/bend.ts` turns them into F, B and Z words, so a resize costs nothing.

## Using the real bender

The bender makes its own Wi-Fi network, which has no internet. Make shapes on your normal Wi-Fi, then join
**WireBender**, choose **Real bender** at the top and run. The page and program stay as they are when you switch.
A computer with a network cable can do both at once.

If the bender has another address: set `BENDER_URL` in `.env`, for example `http://192.168.1.50`. `PORT` changes the page's port.

Web STOP depends on Wi-Fi. Use the physical emergency stop in an emergency.

## 3D shapes that come out mirrored

Which way Z turns depends on the motor wiring. In Setup, load the test piece, bend it, and compare it with the
preview. If it is the mirror image, tick **Mirror 3D shapes**.

## Files

- `server.ts`: page, bender proxy and the Claude request. It only accepts requests from this computer.
- `public/sim.ts`: the simulated bender. It makes the firmware's moves in the same order. Change both together.
- `public/presets.ts`: the example shapes.
- `public/machine.ts`: the 3D machine, drawn with three.js from the simulator's positions.
- `public/app.ts`: the page's controls.
- `public/bend.ts`: geometry and the firmware's limits. If you change limits in the `.ino`, change them here.
- `bend.test.ts`, `sim.test.ts`: run with `npm test`.
