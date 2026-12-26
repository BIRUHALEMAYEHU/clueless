# Clueless

A demo for one authorised mock interview: can a candidate get live help while sharing their entire screen?
Only use it where the interviewer has agreed to the test.

## Install

Needs Windows 10 (version 2004 or later) or Windows 11.

1. Sign in to GitHub and download `Clueless-Setup.exe` from this repo's **Releases** page.
2. Double-click it. It installs by itself and opens the app. The installer is not code-signed, so Windows may warn you first: choose **More info > Run anyway**.
3. For AI features, paste a free [Groq key](https://console.groq.com/keys) in the app. Without one the friend link still works.

Your key (encrypted), project notes, saved answers and reports stay in `%APPDATA%\Clueless`. **Uninstalling deletes them**, so copy anything you want to keep first.

The AI receives the parts of your project notes that match each question (up to 9,000 characters), so only include what the company allows.

## Use

1. Open Clueless and copy the friend link. It changes every time.
2. The friend opens it in any browser and clicks **Join with sound**.
3. Whatever they type appears on the overlay immediately. Long messages make the overlay taller, up to 60% of the screen, and it follows the newest line unless you scroll up (Ctrl+Alt+U and O).

The friend can also click **Talk to them** to speak in your headphones. This needs the live connection, not slow mode.
Wear headphones, and never share computer sound in the call: both would let the interviewer hear your friend.

With **Draft automatically** on, each question gets an AI draft. It goes to your friend for checking, or straight to the overlay if no friend is connected.

When you quit, a timeline of questions and help is saved in the reports folder. It contains what the interviewer said, so keep it private or delete it afterwards.

To save CPU, turn AI off and set **Video** to **Light** on the friend's page. Saved answers are kept on this PC, so they are still there next time.

Anyone with the link can see and hear the shared screen, so send it privately. Quit the app to end it.

| Ctrl+Alt+ | Action |
|---|---|
| H | Hide or show |
| A | AI answer to the latest question |
| S | AI reads the screen and answers (sends a picture of the whole screen to the AI service) |
| E | AI completely on or off (off also stops recording and transcripts) |
| 1 / 2 / 3 | Tell your friend: Need help / Got it / Shorter please |
| G | Automatic answers on or off |
| T | Switch between short hints and full answers |
| I J K L | Move |
| U / O | Scroll up / down |
| - / = | More / less transparent |
| V | Mute or unmute your friend's voice |
| M | Let the mouse use the overlay |
| P | Open the start window |
| Q | Quit |

## Tests

- `npm test`: relay, access control and AI flow
- `npm run test:capture`: the overlay is missing from a screen capture
- `npm run test:e2e`: overlay and friend page together
- `npm run test:settings`: the start window and key storage

## Build from source

Run `npm install`, put [cloudflared](https://github.com/cloudflare/cloudflared/releases) in `bin/cloudflared.exe`, then `npm start` or `npm run build`. Pushing a tag such as `v1.0.1` makes GitHub build the installer and publish it under Releases.
